package domain

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

const offlineLease = 90 * time.Second

func (s *Service) RunOfflineOnce(ctx context.Context) error {
	if s.ShuttingDown() {
		return nil
	}
	now := time.Now().UTC()
	var due []store.OfflineItem
	if err := s.Store.DB.WithContext(ctx).Select("id", "account_id").
		Where(offlineDue, now, now, now).Order("next_attempt_at, id").Find(&due).Error; err != nil {
		return err
	}
	if len(due) == 0 {
		return nil
	}
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return err
	}
	accounts := map[int64][]int64{}
	for _, item := range due {
		accounts[item.AccountID] = append(accounts[item.AccountID], item.ID)
	}
	results := make(chan error, len(accounts))
	var group sync.WaitGroup
	for _, ids := range accounts {
		group.Go(func() {
			var first error
			for _, id := range ids {
				if ctx.Err() != nil || s.ShuttingDown() {
					break
				}
				if err := s.runOfflineItem(ctx, id, settings); err != nil && first == nil {
					first = err
				}
			}
			results <- first
		})
	}
	group.Wait()
	close(results)
	var errs []error
	for err := range results {
		if err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

const offlineDue = `finished_at IS NULL AND (lease_until IS NULL OR lease_until <= ?)
 AND (next_attempt_at <= ? OR (deadline_at <= ? AND stop_reason = '' AND status IN ('submitting','downloading','unconfirmed')))`

func (s *Service) claimOffline(ctx context.Context, id int64, settings OfflineSettings) (store.OfflineItem, bool, error) {
	var item store.OfflineItem
	var create bool
	err := s.offlineTransaction(ctx, func(tx *gorm.DB) error {
		now := time.Now().UTC()
		if err := tx.Where(offlineDue, now, now, now).Where("id = ?", id).Take(&item).Error; err != nil {
			if store.IsNotFound(err) {
				return nil
			}
			return err
		}
		if item.Status == "queued" {
			var active int64
			if err := tx.Model(&store.OfflineItem{}).
				Where("account_id = ? AND status IN ('submitting','downloading','unconfirmed','cancelling')", item.AccountID).
				Count(&active).Error; err != nil {
				return err
			}
			if active >= int64(settings.Concurrency) {
				item = store.OfflineItem{}
				return nil
			}
			create = true
			deadline := now.Add(time.Duration(settings.TimeoutHours) * time.Hour)
			item.Status, item.DeadlineAt = "submitting", &deadline
			if err := offlineLog(tx, item, "正在提交网盘任务"); err != nil {
				return err
			}
			if err := tx.Model(&store.OfflineBatch{}).Where("id = ? AND status = 'queued'", item.BatchID).Update("status", "running").Error; err != nil {
				return err
			}
		}
		until := now.Add(offlineLease)
		item.LeaseToken, item.LeaseUntil = rand.Text(), &until
		return tx.Save(&item).Error
	})
	if err != nil || item.LeaseToken == "" {
		return store.OfflineItem{}, false, err
	}
	return item, create, nil
}

func (s *Service) runOfflineItem(ctx context.Context, id int64, settings *Settings) error {
	item, create, err := s.claimOffline(ctx, id, settings.OfflineDownload)
	if err != nil || item.LeaseToken == "" {
		return err
	}
	work, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(offlineLease / 3)
		defer ticker.Stop()
		for {
			select {
			case <-work.Done():
				return
			case <-ticker.C:
				result := s.Store.DB.WithContext(work).Model(&store.OfflineItem{}).
					Where("id = ? AND lease_token = ?", id, item.LeaseToken).
					UpdateColumn("lease_until", time.Now().UTC().Add(offlineLease))
				if result.Error != nil || result.RowsAffected == 0 {
					cancel()
					return
				}
			}
		}
	}()
	before := item.Status
	release, lockErr := s.acquireAccountOperation(work, item.AccountID)
	if lockErr != nil {
		cancel()
		<-done
		return lockErr
	}
	s.advanceOffline(work, &item, create, settings)
	release()
	cancel()
	<-done
	saveCtx, releaseSave := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer releaseSave()
	return s.saveOffline(saveCtx, item, before)
}

func (s *Service) advanceOffline(ctx context.Context, item *store.OfflineItem, create bool, settings *Settings) {
	now := time.Now().UTC()
	if item.StopReason == "" && item.DeadlineAt != nil && !now.Before(*item.DeadlineAt) &&
		(item.Status == "submitting" || item.Status == "downloading" || item.Status == "unconfirmed") {
		item.StopReason = "timeout"
		item.Status = "cancelling"
		item.NextAttemptAt = &now
		item.ErrorCode, item.ErrorMessage = "OFFLINE_TIMEOUT", "下载超时，正在尝试停止网盘任务"
	}
	if item.Status == "cancelling" || item.StopReason != "" {
		s.advanceOfflineCancel(ctx, item, settings)
		return
	}
	if item.Status == "verifying" {
		s.advanceOfflineVerify(ctx, item, settings)
		return
	}
	s.advanceOfflineRemote(ctx, item, create, settings)
}

func (s *Service) advanceOfflineRemote(ctx context.Context, item *store.OfflineItem, create bool, settings *Settings) {
	caps, err := s.offlineAccountCapabilities(ctx, item.AccountID, !create)
	if err != nil || !caps.Supports(item.Protocol) {
		if create {
			finishOffline(item, "failed", "NO_COMPATIBLE_CLOUD_ACCOUNT", "账号或协议不可用")
			return
		}
		offlineBackoff(item, settings, "unconfirmed", "网盘账号或协议暂不可用", "NO_COMPATIBLE_CLOUD_ACCOUNT")
		return
	}
	if s.CloudOffline == nil {
		if create {
			finishOffline(item, "failed", "CLOUD_CLIENT_NOT_SUPPORTED", "当前没有可用的离线下载实现")
		} else {
			offlineBackoff(item, settings, "unconfirmed", "当前没有可用的离线下载实现", "CLOUD_CLIENT_NOT_SUPPORTED")
		}
		return
	}
	action := "status"
	if create {
		action = "create"
	}
	req := offline.Request{RemoteID: item.RemoteID, Protocol: item.Protocol, TargetPath: item.StagingPath}
	if item.RemoteID == "" {
		urlValue, decryptErr := s.Decrypt(item.URLEncrypted)
		if decryptErr != nil {
			if create {
				finishOffline(item, "failed", "VALIDATION_ERROR", "无法读取离线链接")
			} else {
				offlineBackoff(item, settings, "unconfirmed", "无法核对原提交", "OFFLINE_UNCONFIRMED")
			}
			return
		}
		req.URL = urlValue
	}
	if create && caps.FileSelection && item.Mode != "download" {
		resolved, resolveErr := s.CloudOffline(ctx, item.AccountID, "resolve", offline.Request{
			Protocol: item.Protocol, URL: req.URL, TargetPath: item.StagingPath,
		})
		if resolveErr == nil && len(resolved.Files) > 0 {
			if ids, selectErr := s.SelectOfflineFiles(ctx, *item, resolved.Files); selectErr == nil && len(ids) > 0 {
				req.FileIDs = ids
				req.ResolvedResourceID = resolved.ResolvedResourceID
			}
		}
	}
	result, callErr := s.CloudOffline(ctx, item.AccountID, action, req)
	if action == "create" && callErr != nil && result.RemoteID == "" {
		if app := AsAppError(callErr); app != nil {
			switch app.Code {
			case "OFFLINE_REJECTED", "QUOTA_EXCEEDED", "CLOUD_CLIENT_AUTH_EXPIRED", "CLOUD_CLIENT_NOT_SUPPORTED", "NO_COMPATIBLE_CLOUD_ACCOUNT", "VALIDATION_ERROR":
				finishOffline(item, "failed", app.Code, app.Message)
				item.RemoteStatus = "failed"
				return
			}
		}
	}
	if result.RemoteID != "" && item.RemoteID != "" && result.RemoteID != item.RemoteID {
		offlineBackoff(item, settings, "unconfirmed", "查询结果与原任务不一致", "OFFLINE_UNCONFIRMED")
		return
	}
	if item.RemoteID == "" && result.RemoteID != "" {
		item.RemoteID = result.RemoteID
		item.RemoteCreated = action == "create" && callErr == nil
	}
	if callErr != nil || item.RemoteID == "" {
		code := "OFFLINE_UNCONFIRMED"
		if app := AsAppError(callErr); app != nil {
			code = app.Code
		}
		offlineBackoff(item, settings, "unconfirmed", "网盘任务状态待确认", code)
		return
	}
	now := time.Now().UTC()
	switch result.Status {
	case "queued", "downloading":
		next := now.Add(time.Duration(max(settings.OfflineDownload.PollSeconds, 1)) * time.Second)
		item.Status, item.NextAttemptAt, item.RemoteStatus = "downloading", &next, result.Status
		item.Progress, item.Speed, item.RemainingSeconds = result.Progress, result.Speed, result.RemainingSeconds
		item.Attempts, item.ErrorCode, item.ErrorMessage = 0, "", ""
		item.UpdatedAt = now
	case "completed":
		item.Status, item.NextAttemptAt, item.RemoteStatus = "verifying", &now, "completed"
		item.Progress, item.Speed, item.RemainingSeconds = result.Progress, nil, nil
		item.Attempts, item.ErrorCode, item.ErrorMessage = 0, "", ""
		item.UpdatedAt = now
	case "failed":
		finishOffline(item, "failed", "OFFLINE_STOPPED", "网盘未完成该离线下载")
		item.RemoteStatus = "failed"
	case "cancelled":
		finishOffline(item, "cancelled", "OFFLINE_STOPPED", "网盘任务已取消")
		item.RemoteStatus = "cancelled"
	default:
		item.RemoteStatus = result.Status
		offlineBackoff(item, settings, "unconfirmed", "网盘任务状态待确认", "OFFLINE_UNCONFIRMED")
	}
}

func (s *Service) advanceOfflineVerify(ctx context.Context, item *store.OfflineItem, settings *Settings) {
	outcome, err := s.FinalizeOffline(ctx, *item)
	if err != nil {
		offlineBackoff(item, settings, "verifying", "核验下载文件失败："+err.Error(), "OFFLINE_VERIFY_FAILED")
		return
	}
	switch outcome.Status {
	case "completed":
		if settings.OfflineDownload.AutoRemove && item.RemoteCreated && item.Mode != "download" && outcome.Registered {
			s.tryRemoveOfflineRecord(ctx, item, settings)
		}
		finishOffline(item, "completed", "", outcome.Message)
	case "skipped":
		finishOffline(item, "skipped", "", outcome.Message)
	case "pending":
		item.Status, item.NextAttemptAt = "pending", nil
		item.ErrorCode, item.ErrorMessage = "OFFLINE_PENDING", outcome.Message
		item.Attempts = 0
		item.UpdatedAt = time.Now().UTC()
	case "failed":
		finishOffline(item, "failed", "OFFLINE_VERIFY_FAILED", outcome.Message)
	default:
		offlineBackoff(item, settings, "verifying", "下载结果尚未确认", "OFFLINE_VERIFY_FAILED")
	}
}

func (s *Service) tryRemoveOfflineRecord(ctx context.Context, item *store.OfflineItem, settings *Settings) {
	if s.CloudOffline == nil || item.RemoteID == "" {
		return
	}
	caps, err := s.offlineAccountCapabilities(ctx, item.AccountID, true)
	if err != nil || !caps.RemoveTask {
		return
	}
	result, err := s.CloudOffline(ctx, item.AccountID, "remove", offline.Request{
		Protocol: item.Protocol, RemoteID: item.RemoteID, TargetPath: item.StagingPath,
	})
	if err == nil && (result.Status == "" || result.Status == "completed" || result.Status == "removed" || result.Status == "cancelled") {
		item.RecordRemoved = true
	}
}

func (s *Service) advanceOfflineCancel(ctx context.Context, item *store.OfflineItem, settings *Settings) {
	stopStatus := "cancelled"
	if item.StopReason == "timeout" {
		stopStatus = "timeout"
	}
	if s.CloudOffline == nil {
		offlineBackoff(item, settings, "unconfirmed", "无法确认网盘任务是否已停止", "CLOUD_CLIENT_NOT_SUPPORTED")
		return
	}
	caps, capErr := s.offlineAccountCapabilities(ctx, item.AccountID, true)
	if item.RemoteID == "" {
		if item.Status == "cancelling" && !item.RemoteCreated && item.StopReason != "" {
			// The item was cancelled before it was ever submitted.
			if item.ErrorCode == "OFFLINE_TIMEOUT" || item.StopReason == "timeout" {
				finishOffline(item, "timeout", "OFFLINE_STOPPED", "下载超时")
			} else {
				finishOffline(item, "cancelled", "OFFLINE_STOPPED", "已取消")
			}
			_ = s.CleanupOffline(ctx, *item)
			return
		}
		if capErr == nil && item.URLEncrypted != "" {
			if urlValue, decryptErr := s.Decrypt(item.URLEncrypted); decryptErr == nil {
				result, err := s.CloudOffline(ctx, item.AccountID, "status", offline.Request{
					Protocol: item.Protocol, URL: urlValue, TargetPath: item.StagingPath,
				})
				if err == nil && result.RemoteID != "" {
					item.RemoteID = result.RemoteID
				} else {
					offlineBackoff(item, settings, "unconfirmed", "网盘任务状态待确认", "OFFLINE_UNCONFIRMED")
					return
				}
			}
		} else {
			offlineBackoff(item, settings, "unconfirmed", "无法确认网盘任务是否已停止", "OFFLINE_UNCONFIRMED")
			return
		}
	}
	if capErr == nil && caps.Cancel {
		result, err := s.CloudOffline(ctx, item.AccountID, "cancel", offline.Request{
			Protocol: item.Protocol, RemoteID: item.RemoteID, TargetPath: item.StagingPath,
		})
		if err == nil && (result.Status == "cancelled" || result.Status == "completed" || result.Status == "failed" || result.Status == "") {
			if stopStatus == "timeout" {
				finishOffline(item, "timeout", "OFFLINE_STOPPED", "下载超时")
			} else {
				finishOffline(item, "cancelled", "OFFLINE_STOPPED", "已取消")
			}
			_ = s.CleanupOffline(ctx, *item)
			return
		}
	}
	// Query the original task before deciding whether its temporary files are safe to remove.
	if capErr == nil {
		result, err := s.CloudOffline(ctx, item.AccountID, "status", offline.Request{
			Protocol: item.Protocol, RemoteID: item.RemoteID, TargetPath: item.StagingPath,
		})
		if err == nil {
			switch result.Status {
			case "cancelled", "failed", "completed":
				if stopStatus == "timeout" {
					finishOffline(item, "timeout", "OFFLINE_STOPPED", "下载超时")
				} else {
					finishOffline(item, "cancelled", "OFFLINE_STOPPED", "已取消")
				}
				_ = s.CleanupOffline(ctx, *item)
				return
			case "queued", "downloading":
				if !caps.Cancel {
					offlineBackoff(item, settings, "unconfirmed", "当前网盘不支持取消，任务状态待确认", "OFFLINE_UNCONFIRMED")
					return
				}
			}
		}
	}
	offlineBackoff(item, settings, "unconfirmed", "网盘任务状态待确认", "OFFLINE_UNCONFIRMED")
}

func offlineBackoff(item *store.OfflineItem, settings *Settings, status, message, code string) {
	item.Status = status
	item.ErrorCode, item.ErrorMessage = code, message
	item.Attempts++
	item.NextAttemptAt = nil
	item.UpdatedAt = time.Now().UTC()
	if item.Attempts > settings.OfflineDownload.Retries {
		if status == "unconfirmed" {
			// Keep the original task association and staging directory for manual recheck.
			return
		}
		finishOffline(item, "failed", code, message)
		return
	}
	delays := settings.RetryDelaysSeconds
	if len(delays) == 0 {
		delays = []int{60, 300, 900}
	}
	delay := delays[min(item.Attempts-1, len(delays)-1)]
	next := time.Now().UTC().Add(time.Duration(max(delay, 1)) * time.Second)
	item.NextAttemptAt = &next
}

func finishOffline(item *store.OfflineItem, status, code, message string) {
	now := time.Now().UTC()
	item.Status, item.ErrorCode, item.ErrorMessage = status, code, message
	item.FinishedAt, item.NextAttemptAt = &now, nil
	item.UpdatedAt = now
}

func (s *Service) saveOffline(ctx context.Context, item store.OfflineItem, before string) error {
	var notify bool
	err := s.offlineTransaction(ctx, func(tx *gorm.DB) error {
		token := item.LeaseToken
		item.LeaseToken, item.LeaseUntil = "", nil
		item.UpdatedAt = time.Now().UTC()
		var current store.OfflineItem
		if loadErr := tx.First(&current, item.ID).Error; loadErr != nil {
			return loadErr
		}
		if current.StopReason != "" && item.StopReason == "" {
			item.StopReason = current.StopReason
			item.Status = "cancelling"
			item.FinishedAt = nil
			now := time.Now().UTC()
			item.NextAttemptAt = &now
			item.ErrorCode, item.ErrorMessage = "OFFLINE_STOPPED", "正在取消"
		}
		result := tx.Model(&item).Where("lease_token = ?", token).Select("*").Updates(&item)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return nil
		}
		if item.FinishedAt != nil {
			if err := tx.Where("item_id = ?", item.ID).Delete(&store.OfflineTarget{}).Error; err != nil {
				return err
			}
		}
		if item.Status != before || item.ErrorMessage != "" {
			if err := offlineLog(tx, item, offlineLogMessage(item)); err != nil {
				return err
			}
		}
		notify = item.Status != before || (item.Status == "unconfirmed" && item.NextAttemptAt == nil)
		return refreshOfflineBatch(tx, item.BatchID)
	})
	if err == nil && notify {
		s.notifyOfflineItem(item)
	}
	return err
}

func offlineLogMessage(item store.OfflineItem) string {
	if item.ErrorMessage != "" {
		return item.ErrorMessage
	}
	switch item.Status {
	case "downloading":
		return "网盘下载中"
	case "verifying":
		return "下载完成，等待文件核验"
	case "pending":
		return "等待用户处理"
	case "completed":
		return "离线文件已处理完成"
	case "skipped":
		return "目标已存在，已跳过"
	case "cancelled":
		return "离线下载已取消"
	case "timeout":
		return "离线下载超时"
	default:
		return "离线任务状态更新"
	}
}

func refreshOfflineBatch(tx *gorm.DB, batchID int64) error {
	var items []store.OfflineItem
	if err := tx.Where("batch_id = ?", batchID).Find(&items).Error; err != nil {
		return err
	}
	counts := map[string]int{}
	active := false
	pending := false
	unconfirmed := false
	for _, item := range items {
		counts[item.Status]++
		switch item.Status {
		case "queued", "submitting", "downloading", "verifying", "cancelling":
			active = true
		case "pending":
			pending = true
		case "unconfirmed":
			unconfirmed = true
		}
	}
	status := "completed"
	switch {
	case active:
		status = "running"
		if counts["queued"]+counts["submitting"] == len(items) {
			status = "queued"
		}
	case unconfirmed:
		status = "unconfirmed"
	case pending:
		status = "pending"
	case len(items) == 0:
		status = "failed"
	case counts["completed"] == len(items):
		status = "completed"
	case counts["skipped"] == len(items):
		status = "skipped"
	case counts["cancelled"] == len(items):
		status = "cancelled"
	case counts["failed"]+counts["timeout"] == len(items):
		status = "failed"
	default:
		status = "partial"
	}
	labels := []struct {
		key, label string
	}{
		{"downloading", "下载中"}, {"queued", "排队"}, {"submitting", "提交中"}, {"verifying", "核验中"},
		{"unconfirmed", "待确认"}, {"pending", "待处理"}, {"cancelling", "取消中"},
		{"completed", "已完成"}, {"skipped", "已跳过"}, {"failed", "失败"}, {"cancelled", "已取消"}, {"timeout", "超时"},
	}
	parts := make([]string, 0, len(labels))
	for _, entry := range labels {
		if count := counts[entry.key]; count > 0 {
			parts = append(parts, fmt.Sprintf("%s %d", entry.label, count))
		}
	}
	summary := strings.Join(parts, " · ")
	now := time.Now().UTC()
	updates := map[string]any{"status": status, "summary": summary, "updated_at": now}
	if !active && !pending && !unconfirmed {
		updates["finished_at"] = now
	} else {
		updates["finished_at"] = nil
	}
	return tx.Model(&store.OfflineBatch{}).Where("id = ?", batchID).Updates(updates).Error
}

func (s *Service) notifyOfflineItem(item store.OfflineItem) {
	if s == nil || s.Store == nil {
		return
	}
	event, severity, title := "", "info", ""
	switch item.Status {
	case "completed":
		event, title = "offline.completed", "离线下载完成"
	case "failed", "timeout":
		event, severity, title = "offline.failed", "error", "离线下载未完成"
	case "cancelled":
		event, title = "offline.cancelled", "离线下载已取消"
	case "skipped":
		event, title = "offline.skipped", "离线下载已跳过"
	case "unconfirmed":
		if item.NextAttemptAt != nil {
			return
		}
		event, severity, title = "offline.unconfirmed", "warning", "离线下载待确认"
	default:
		return
	}
	name := strings.TrimSpace(item.Name)
	if len([]rune(name)) > 80 {
		name = string([]rune(name)[:80]) + "…"
	}
	if name == "" {
		name = "离线资源"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	dedupe := fmt.Sprintf("offline:%d:%s", item.ID, item.Status)
	_, _ = s.Notify(ctx, event, severity, title,
		fmt.Sprintf("%s：%s", name, offlineLogMessage(item)),
		fmt.Sprintf("/tasks/offline/%d", item.BatchID), dedupe,
		map[string]any{"batchId": item.BatchID, "itemId": item.ID, "status": item.Status})
	if item.Status != "unconfirmed" {
		s.TaskLog(applog.LevelInfo, "offline", item.BatchID, title+"："+offlineLogMessage(item), fmt.Sprintf("itemId=%d", item.ID))
	}
}

func (s *Service) CancelOffline(ctx context.Context, batchID int64, itemIDs []int64) error {
	var items []store.OfflineItem
	query := s.Store.DB.WithContext(ctx).Where("batch_id = ? AND finished_at IS NULL", batchID)
	if len(itemIDs) > 0 {
		query = query.Where("id IN ?", itemIDs)
	}
	if err := query.Find(&items).Error; err != nil {
		return err
	}
	now := time.Now().UTC()
	for _, item := range items {
		if item.Status == "pending" || item.Status == "queued" || item.Status == "submitting" ||
			item.Status == "downloading" || item.Status == "unconfirmed" || item.Status == "verifying" || item.Status == "cancelling" {
			updates := map[string]any{
				"status": "cancelling", "stop_reason": "cancelled", "next_attempt_at": now,
				"error_code": "OFFLINE_STOPPED", "error_message": "正在取消", "updated_at": now,
			}
			if err := s.Store.DB.WithContext(ctx).Model(&store.OfflineItem{}).Where("id = ?", item.ID).Updates(updates).Error; err != nil {
				return err
			}
		}
	}
	return refreshOfflineBatch(s.Store.DB.WithContext(ctx), batchID)
}

func (s *Service) RetryOffline(ctx context.Context, batchID int64, itemIDs []int64) error {
	var items []store.OfflineItem
	query := s.Store.DB.WithContext(ctx).Where("batch_id = ?", batchID)
	if len(itemIDs) > 0 {
		query = query.Where("id IN ?", itemIDs)
	}
	if err := query.Find(&items).Error; err != nil {
		return err
	}
	now := time.Now().UTC()
	for _, item := range items {
		switch item.Status {
		case "unconfirmed":
			if err := s.RecheckOffline(ctx, batchID, []int64{item.ID}); err != nil {
				return err
			}
		case "failed", "cancelled", "timeout", "skipped":
			var fileCount int64
			_ = s.Store.DB.WithContext(ctx).Model(&store.OfflineFile{}).
				Where("item_id = ? AND state IN ?", item.ID, []string{"registered", "completed", "moving", "pending", "matched"}).Count(&fileCount).Error
			updates := map[string]any{
				"status": "verifying", "next_attempt_at": now, "finished_at": nil, "stop_reason": "",
				"error_code": "", "error_message": "", "attempts": 0, "lease_until": nil, "lease_token": "", "updated_at": now,
			}
			if fileCount == 0 {
				updates["status"] = "queued"
				updates["remote_id"] = ""
				updates["remote_status"] = ""
				updates["remote_created"] = false
				updates["deadline_at"] = nil
				updates["progress"] = nil
				updates["speed"] = nil
				updates["remaining_seconds"] = nil
				if err := s.Store.DB.WithContext(ctx).Where("item_id = ?", item.ID).Delete(&store.OfflineFile{}).Error; err != nil {
					return err
				}
			}
			if err := s.Store.DB.WithContext(ctx).Model(&store.OfflineItem{}).Where("id = ?", item.ID).Updates(updates).Error; err != nil {
				return err
			}
			// Recreate active target reservations for a fresh submission.
			if updates["status"] == "queued" {
				if err := s.recreateOfflineTargets(ctx, item); err != nil {
					return err
				}
			}
		}
	}
	return refreshOfflineBatch(s.Store.DB.WithContext(ctx), batchID)
}

func (s *Service) recreateOfflineTargets(ctx context.Context, item store.OfflineItem) error {
	var existing int64
	if err := s.Store.DB.WithContext(ctx).Model(&store.OfflineTarget{}).Where("item_id = ?", item.ID).Count(&existing).Error; err != nil {
		return err
	}
	if existing > 0 || item.ExternalID == "" || item.Mode == "download" {
		return nil
	}
	var episodes []int
	_ = json.Unmarshal([]byte(item.Episodes), &episodes)
	if item.MediaType == "movie" {
		episodes = []int{0}
	}
	for _, episode := range episodes {
		if err := s.Store.DB.WithContext(ctx).Create(&store.OfflineTarget{
			ItemID: item.ID, MetadataSource: item.MetadataSource, MediaType: item.MediaType, ExternalID: item.ExternalID,
			SeasonNumber: item.SeasonNumber, EpisodeNumber: episode,
		}).Error; err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) RecheckOffline(ctx context.Context, batchID int64, itemIDs []int64) error {
	query := s.Store.DB.WithContext(ctx).Model(&store.OfflineItem{}).Where("batch_id = ? AND status = ?", batchID, "unconfirmed")
	if len(itemIDs) > 0 {
		query = query.Where("id IN ?", itemIDs)
	}
	now := time.Now().UTC()
	if err := query.Updates(map[string]any{
		"next_attempt_at": now, "attempts": 0, "lease_until": nil, "lease_token": "", "error_message": "", "updated_at": now,
	}).Error; err != nil {
		return err
	}
	return refreshOfflineBatch(s.Store.DB.WithContext(ctx), batchID)
}

func (s *Service) ResumeOffline(ctx context.Context, batchID int64, itemIDs []int64) error {
	query := s.Store.DB.WithContext(ctx).Model(&store.OfflineItem{}).Where("batch_id = ? AND status = ?", batchID, "pending")
	if len(itemIDs) > 0 {
		query = query.Where("id IN ?", itemIDs)
	}
	now := time.Now().UTC()
	if err := query.Updates(map[string]any{
		"status": "verifying", "next_attempt_at": now, "attempts": 0, "lease_until": nil, "lease_token": "",
		"error_code": "", "error_message": "", "updated_at": now,
	}).Error; err != nil {
		return err
	}
	return refreshOfflineBatch(s.Store.DB.WithContext(ctx), batchID)
}

func (s *Service) CancelRelatedOffline(ctx context.Context, inspectionID int64, subscriptionIDs []int64) error {
	if inspectionID <= 0 && len(subscriptionIDs) == 0 {
		return nil
	}
	query := s.Store.DB.WithContext(ctx).Model(&store.OfflineItem{}).Where("finished_at IS NULL")
	if inspectionID > 0 {
		query = query.Where("inspection_id = ?", inspectionID)
	}
	if len(subscriptionIDs) > 0 {
		query = query.Where("subscription_id IN ?", subscriptionIDs)
	}
	var items []store.OfflineItem
	if err := query.Select("id", "batch_id").Find(&items).Error; err != nil {
		return err
	}
	if len(items) == 0 {
		return nil
	}
	groups := map[int64][]int64{}
	for _, item := range items {
		groups[item.BatchID] = append(groups[item.BatchID], item.ID)
	}
	for batchID, ids := range groups {
		if err := s.CancelOffline(ctx, batchID, ids); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) OfflineActiveCount(ctx context.Context, subscriptionID int64) (int64, error) {
	query := s.Store.DB.WithContext(ctx).Model(&store.OfflineItem{}).
		Where("status IN ? AND finished_at IS NULL", []string{"queued", "submitting", "downloading", "unconfirmed", "verifying", "cancelling"})
	if subscriptionID > 0 {
		query = query.Where("subscription_id = ?", subscriptionID)
	}
	var count int64
	err := query.Count(&count).Error
	return count, err
}

// parseOfflineEpisodes is shared by API detail and retry paths.
func parseOfflineEpisodes(raw string) []int {
	var values []int
	_ = json.Unmarshal([]byte(raw), &values)
	return values
}
