package domain

import (
	"context"
	"crypto/rand"
	"path"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

// Serialize only the short reservation/claim transactions across processes.
// Network I/O and file operations always happen outside these transactions.
func (s *Service) offlineTransaction(ctx context.Context, fn func(*gorm.DB) error) error {
	return s.Store.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		lock := "UPDATE offline_batch SET status=status WHERE 1=0"
		if s.Store.IsPostgres() {
			lock = "SELECT pg_advisory_xact_lock(33001100)"
		}
		if err := tx.Exec(lock).Error; err != nil {
			return err
		}
		return fn(tx)
	})
}

func (s *Service) ActiveOfflineEpisodes(ctx context.Context, mediaType, externalID string, seasonNumber int) ([]int, error) {
	var numbers []int
	err := s.Store.DB.WithContext(ctx).Model(&store.OfflineTarget{}).
		Where("media_type = ? AND external_id = ? AND season_number = ?", mediaType, externalID, seasonNumber).
		Distinct("episode_number").Order("episode_number").Pluck("episode_number", &numbers).Error
	return numbers, err
}

func (s *Service) offlineAccount(ctx context.Context, id int64) (offline.Capabilities, error) {
	return s.offlineAccountCapabilities(ctx, id, false)
}

func (s *Service) offlineAccountCapabilities(ctx context.Context, id int64, existing bool) (offline.Capabilities, error) {
	var account store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).Select("id", "cloud_client_id", "status").First(&account, id).Error; err != nil {
		return offline.Capabilities{}, err
	}
	enabled := account.Status == "connected" && s.clientEnabled(ctx, account.CloudClientID)
	var caps offline.Capabilities
	if existing && enabled && s.ExistingOfflineCapabilities != nil {
		caps = s.ExistingOfflineCapabilities(ctx, account.CloudClientID)
	} else {
		caps = s.offlineLabels(ctx, account.CloudClientID, enabled)
	}
	files := s.CloudFileCapabilities(ctx, account.CloudClientID)
	if len(caps.Protocols) == 0 || !files.Browse || !files.Move || !files.Delete {
		return offline.Capabilities{}, NewError("NO_COMPATIBLE_CLOUD_ACCOUNT", "需要已连接且支持离线下载、列盘、移动和清理临时文件的网盘账号。")
	}
	return caps, nil
}

func (s *Service) SubmitOffline(ctx context.Context, input OfflineSubmitInput) (int64, error) {
	input.RequestID = strings.TrimSpace(input.RequestID)
	if input.RequestID == "" || len(input.Items) == 0 || input.AccountID <= 0 || input.InspectionID < 0 || input.SubscriptionID < 0 {
		return 0, NewError("VALIDATION_ERROR", "请指定请求标识、网盘账号和下载链接。")
	}
	var previous store.OfflineBatch
	db := s.Store.DB.WithContext(ctx)
	if err := db.Where("request_id = ?", input.RequestID).Take(&previous).Error; err == nil {
		return previous.ID, nil
	} else if !store.IsNotFound(err) {
		return 0, err
	}
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return 0, err
	}
	if input.Mode == "" {
		input.Mode = "library"
	}
	if input.Duplicate == "" || input.InspectionID != 0 {
		input.Duplicate = "skip"
	}
	if !slices.Contains([]string{"download", "library", "subscription"}, input.Mode) || !slices.Contains([]string{"skip", "keep", "replace"}, input.Duplicate) {
		return 0, NewError("VALIDATION_ERROR", "离线下载模式或重复处理方式无效。")
	}
	if input.Mode != "download" && input.TargetPath == "" {
		input.TargetPath = settings.LibraryRoot
	}
	dir := strings.TrimSpace(input.TargetPath)
	if !strings.HasPrefix(dir, "/") || strings.Contains(dir, "\\") || strings.IndexFunc(dir, unicode.IsControl) >= 0 || path.Clean(dir) != normalizeCloudDirectory(dir) || slices.Contains(strings.Split(dir, "/"), ".drivevision") {
		return 0, NewError("VALIDATION_ERROR", "请选择有效的网盘目标目录。")
	}
	var sub store.Subscription
	if input.Mode == "subscription" || input.SubscriptionID != 0 {
		if input.SubscriptionID == 0 || input.Mode == "download" {
			return 0, NewError("VALIDATION_ERROR", "请选择关联订阅。")
		}
		if err := db.First(&sub, input.SubscriptionID).Error; err != nil {
			return 0, NewError("VALIDATION_ERROR", "关联订阅不存在。")
		}
		for i := range input.Items {
			input.Items[i].SeasonNumber = sub.SeasonNumber
			if sub.MediaType == "movie" {
				input.Items[i].EpisodeNumber = 0
				input.Items[i].Episodes = nil
				continue
			}
			if input.Items[i].EpisodeNumber == 0 && len(input.Items[i].Episodes) == 0 {
				missing, _, known, coverageErr := s.inspectionCoverage(ctx, sub)
				if coverageErr != nil {
					return 0, coverageErr
				}
				if known && len(missing) == 0 {
					return 0, offlineDuplicate()
				}
				input.Items[i].Episodes = missing
			}
		}
	}
	caps, err := s.offlineAccount(ctx, input.AccountID)
	if err != nil {
		return 0, err
	}
	batch := store.OfflineBatch{RequestID: input.RequestID, AccountID: input.AccountID, InspectionID: input.InspectionID, SubscriptionID: sub.ID, Mode: input.Mode, Duplicate: input.Duplicate, TargetPath: path.Clean(dir), Status: "queued"}
	items, err := s.offlineItems(input.Items, batch, sub, caps)
	if err != nil {
		return 0, err
	}
	err = s.offlineTransaction(ctx, func(tx *gorm.DB) error {
		if err := tx.Where("request_id = ?", batch.RequestID).Take(&previous).Error; err == nil {
			return nil
		} else if !store.IsNotFound(err) {
			return err
		}
		if err := tx.Create(&batch).Error; err != nil {
			return err
		}
		for i := range items {
			item := &items[i]
			item.BatchID = batch.ID
			if err := reserveOfflineItem(tx, item); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	if previous.ID != 0 {
		return previous.ID, nil
	}
	return batch.ID, nil
}

func (s *Service) offlineItems(inputs []OfflineInputItem, batch store.OfflineBatch, sub store.Subscription, caps offline.Capabilities) ([]store.OfflineItem, error) {
	now := time.Now().UTC()
	var items []store.OfflineItem
	seen := map[string]int{}
	for _, in := range inputs {
		link, err := offline.ParseLink(in.URL)
		if err != nil || !caps.Supports(link.Protocol) {
			return nil, NewError("VALIDATION_ERROR", "链接无效或当前网盘账号不支持该协议。")
		}
		if sub.ID != 0 {
			in.MetadataSource, in.MediaType, in.ExternalID, in.SeasonNumber = sub.MetadataSource, sub.MediaType, sub.ExternalID, sub.SeasonNumber
		}
		if in.MetadataSource == "" {
			in.MetadataSource = "tmdb"
		}
		if in.Name == "" {
			in.Name = link.Name
		}
		if strings.Contains(strings.ToLower(in.Name), "magnet:") || strings.Contains(in.Name, "://") || strings.IndexFunc(in.Name, unicode.IsControl) >= 0 {
			in.Name = ""
		}
		if in.SeasonNumber < 0 || in.EpisodeNumber < 0 || slices.ContainsFunc(in.Episodes, func(n int) bool { return n <= 0 }) {
			return nil, NewError("VALIDATION_ERROR", "季集编号无效。")
		}
		if in.EpisodeNumber > 0 {
			in.Episodes = append(in.Episodes, in.EpisodeNumber)
		}
		if index, found := seen[link.Key]; found {
			item := &items[index]
			item.Sources = offlineJSONUnion(decodeStringArray(item.Sources), in.Sources)
			item.Episodes = offlineJSONUnion(decodeIntArray(item.Episodes), in.Episodes)
			continue
		}
		encrypted, err := s.Encrypt(link.URL)
		if err != nil {
			return nil, err
		}
		seen[link.Key] = len(items)
		items = append(items, store.OfflineItem{
			AccountID: batch.AccountID, InspectionID: batch.InspectionID, SubscriptionID: batch.SubscriptionID,
			Mode: batch.Mode, Duplicate: batch.Duplicate, TargetPath: batch.TargetPath,
			StagingPath: joinPath(batch.TargetPath, ".drivevision/offline-"+rand.Text()),
			Protocol:    link.Protocol, ResourceKey: link.Key, URLEncrypted: encrypted, Size: link.Size, Name: in.Name,
			Sources: offlineJSONUnion(nil, in.Sources), Episodes: offlineJSONUnion(nil, in.Episodes),
			MetadataSource: in.MetadataSource, MediaType: in.MediaType, ExternalID: in.ExternalID,
			SeasonNumber: in.SeasonNumber, EpisodeNumber: in.EpisodeNumber, Status: "queued", NextAttemptAt: &now,
		})
	}
	return items, nil
}

func offlineJSONUnion[T int | string](first, second []T) string {
	values := append(first, second...)
	slices.Sort(values)
	return store.JSONString(slices.Compact(values))
}

func reserveOfflineItem(tx *gorm.DB, item *store.OfflineItem) error {
	var count int64
	if err := tx.Model(&store.OfflineItem{}).Where("resource_key = ? AND finished_at IS NULL AND id <> ?", item.ResourceKey, item.ID).Count(&count).Error; err != nil {
		return err
	}
	if count > 0 {
		return offlineDuplicate()
	}
	var targets []store.OfflineTarget
	if item.Mode != "download" && item.ExternalID != "" {
		numbers := decodeIntArray(item.Episodes)
		if item.MediaType == "movie" {
			numbers = []int{0}
			item.SeasonNumber = 0
		}
		var available []int
		for _, number := range numbers {
			if item.Duplicate == "skip" {
				busy, err := offlineTargetBusy(tx, item, number)
				if err != nil {
					return err
				}
				if busy {
					continue
				}
			}
			available = append(available, number)
			targets = append(targets, store.OfflineTarget{MetadataSource: item.MetadataSource, MediaType: item.MediaType, ExternalID: item.ExternalID, SeasonNumber: item.SeasonNumber, EpisodeNumber: number})
		}
		if len(numbers) > 0 && len(available) == 0 {
			return offlineDuplicate()
		}
		if item.MediaType != "movie" && len(numbers) != len(available) {
			item.Episodes = store.JSONString(available)
			item.EpisodeNumber = 0
			if len(available) == 1 {
				item.EpisodeNumber = available[0]
			}
		}
	}
	if err := tx.Save(item).Error; err != nil {
		return err
	}
	for i := range targets {
		targets[i].ItemID = item.ID
	}
	if len(targets) > 0 {
		if err := tx.Create(&targets).Error; err != nil {
			return err
		}
	}
	return offlineLog(tx, *item, "已加入离线下载队列")
}

func offlineDuplicate() error {
	return &AppError{Code: "OFFLINE_DUPLICATE", Message: "资源正在下载或目标已被占用。", Status: 409}
}

func offlineTargetBusy(tx *gorm.DB, item *store.OfflineItem, episode int) (bool, error) {
	var count int64
	filter := "metadata_source = ? AND media_type = ? AND external_id = ? AND season_number = ? AND episode_number = ?"
	args := []any{item.MetadataSource, item.MediaType, item.ExternalID, item.SeasonNumber, episode}
	if err := tx.Model(&store.OfflineTarget{}).Where(filter, args...).Count(&count).Error; err != nil || count != 0 {
		return count != 0, err
	}
	if item.InspectionID == 0 {
		return false, nil
	}
	if err := tx.Model(&store.CoverageRecord{}).Where(filter, args...).Where("state = 'present'").Count(&count).Error; err != nil || count != 0 {
		return count != 0, err
	}
	err := tx.Model(&store.CloudFile{}).Joins("JOIN media_item m ON m.id=cloud_file.media_item_id").
		Where("m.metadata_source=? AND m.media_type=? AND m.external_id=? AND cloud_file.season_number=? AND cloud_file.episode_number=? AND cloud_file.state='present'", args...).Count(&count).Error
	return count > 0, err
}

func offlineLog(tx *gorm.DB, item store.OfflineItem, message string) error {
	return tx.Create(&store.OfflineLog{BatchID: item.BatchID, ItemID: item.ID, Status: item.Status, Message: message}).Error
}
