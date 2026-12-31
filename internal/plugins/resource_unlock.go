package plugins

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"sync"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

type limits struct{ single, daily int }

func resourceLimits(config map[string]any) (limits, error) {
	result := limits{10, 50}
	for key, target := range map[string]*int{"singleLimit": &result.single, "dailyLimit": &result.daily} {
		if raw, ok := config[key]; ok {
			n, err := strconv.ParseUint(fmt.Sprint(raw), 10, 31)
			if err != nil {
				return limits{}, domain.NewError("PLUGIN_CONFIG_INVALID", "积分上限必须为非负整数。")
			}
			*target = int(n)
		}
	}
	if config["autoUnlock"] != true {
		return limits{}, nil
	}
	return result, nil
}

func (m *Manager) lockResource(id string) func() {
	value, _ := m.resourceLocks.LoadOrStore(id, &sync.Mutex{})
	lock := value.(*sync.Mutex)
	lock.Lock()
	return lock.Unlock
}

const ledgerCollection = "unlock-history"

type unlockEntry struct {
	Time     time.Time
	Title    string
	Season   int
	Episodes string
	Points   int
	State    string
	Transfer string
}

func (m *Manager) reserveResource(ctx context.Context, ref *domain.DeferredResource, budget limits) (unlockEntry, error) {
	var entry unlockEntry
	err := m.store.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Serialize competing reservations on the same installation, including other processes.
		lock := tx.Exec("UPDATE plugin_installation SET enabled = enabled WHERE plugin_id = ? AND enabled = ?", ref.PluginID, true)
		if lock.Error != nil || lock.RowsAffected != 1 {
			return errors.New("资源来源不可用")
		}
		now := time.Now()
		query := func() *gorm.DB { return tx.Where("plugin_id = ? AND collection = ?", ref.PluginID, ledgerCollection) }
		var rows []store.PluginKV
		if err := query().Find(&rows).Error; err != nil {
			return err
		}
		spent := 0
		for _, row := range rows {
			var record unlockEntry
			if json.Unmarshal([]byte(row.Value), &record) != nil {
				return errors.New("积分记录损坏")
			}
			if record.State != "待确认" && record.Time.Before(now.AddDate(0, 0, -90)) {
				if err := query().Where("key = ?", row.Key).Delete(&store.PluginKV{}).Error; err != nil {
					return err
				}
				continue
			}
			if row.Key == ref.Key() && record.State != "未扣费" {
				entry = record
				continue
			}
			if record.State != "未扣费" && record.Time.In(time.Local).Format(time.DateOnly) == now.Format(time.DateOnly) {
				spent += record.Points
			}
		}
		if entry.State != "" {
			return nil
		}
		if ref.Points > 0 && (ref.Points > budget.single || ref.Points > budget.daily-spent) {
			return errors.New("积分额度不足或自动解锁已关闭")
		}
		entry = unlockEntry{Time: now, Title: ref.Title, Season: ref.Season, Episodes: ref.Episodes, Points: ref.Points, State: "待确认"}
		raw, err := json.Marshal(entry)
		if err != nil {
			return err
		}
		if err := query().Where("key = ?", ref.Key()).Delete(&store.PluginKV{}).Error; err != nil {
			return err
		}
		row := store.PluginKV{PluginID: ref.PluginID, Collection: ledgerCollection, Key: ref.Key(), Value: string(raw), ValueBytes: len(raw), CreatedAt: now.UTC(), UpdatedAt: now.UTC()}
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		entry.State = "首次请求"
		return nil
	})
	return entry, err
}

func (m *Manager) resolveResource(ctx context.Context, ref *domain.DeferredResource) ([]string, error) {
	if ref == nil || ref.Resolve == nil || ref.Report == nil {
		return nil, errors.New("资源来源不可用")
	}
	defer m.lockResource(ref.PluginID)()
	row, err := m.store.GetPluginInstallation(ctx, ref.PluginID)
	if err != nil || !row.Enabled {
		return nil, errors.New("来源已停用")
	}
	var config map[string]any
	if json.Unmarshal([]byte(row.Config), &config) != nil {
		return nil, errors.New("配置无效")
	}
	budget, err := resourceLimits(config)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	entry, err := m.reserveResource(ctx, ref, budget)
	if err != nil {
		return nil, err
	}
	fresh := entry.State == "首次请求"
	raw, err := m.Invoke(ctx, ref.PluginID, "resource.resolve", map[string]any{"resource": ref, "ownedOnly": !fresh})
	if err != nil {
		return nil, errors.New("解锁结果待确认")
	}
	var out struct {
		OK               bool
		Links            []string
		Spent            *int
		Declined         bool
		ConfirmedUnowned bool
		Message          string
	}
	if json.Unmarshal(raw, &out) != nil {
		return nil, errors.New("解锁响应无效")
	}
	ref.Spent = 0
	if !out.OK || len(out.Links) == 0 {
		if out.Declined && (fresh || entry.State == "待确认" && time.Since(entry.Time) > time.Minute && out.ConfirmedUnowned) {
			entry.State = "未扣费"
			entry.Points = 0
			if err := m.store.PutPluginKV(ctx, ref.PluginID, ledgerCollection, ref.Key(), entry); err != nil {
				return nil, err
			}
		}
		if out.Message == "" {
			out.Message = "解锁结果待确认"
		}
		return nil, errors.New(out.Message)
	}
	if fresh {
		if out.Spent != nil && *out.Spent >= 0 {
			entry.Points = *out.Spent
		}
		ref.Spent = entry.Points
	}
	entry.State = "已解锁"
	if err := m.store.PutPluginKV(ctx, ref.PluginID, ledgerCollection, ref.Key(), entry); err != nil {
		return nil, err
	}
	return out.Links, nil
}

func (m *Manager) reportResource(ctx context.Context, ref *domain.DeferredResource, success bool) {
	defer m.lockResource(ref.PluginID)()
	raw, err := m.store.GetPluginKV(ctx, ref.PluginID, ledgerCollection, ref.Key())
	var entry unlockEntry
	if err != nil || json.Unmarshal(raw, &entry) != nil {
		return
	}
	entry.Transfer = "失败"
	if success {
		entry.Transfer = "成功"
	}
	if err := m.store.PutPluginKV(ctx, ref.PluginID, ledgerCollection, ref.Key(), entry); err != nil {
		m.logger.Warn("记录资源处理结果失败", "plugin", ref.PluginID)
	}
}
