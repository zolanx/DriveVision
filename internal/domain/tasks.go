package domain

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

type TaskListItem struct {
	Kind             string     `json:"kind"`
	ID               int64      `json:"id"`
	Status           string     `json:"status"`
	CreatedAt        time.Time  `json:"createdAt"`
	StartedAt        *time.Time `json:"startedAt,omitempty"`
	FinishedAt       *time.Time `json:"finishedAt,omitempty"`
	Title            string     `json:"title"`
	WorkTitles       []string   `json:"workTitles"`
	Trigger          *string    `json:"trigger"`
	Scope            *string    `json:"scope"`
	TaskCount        int64      `json:"taskCount"`
	SucceededCount   int64      `json:"succeededCount"`
	FoldersScanned   int        `json:"foldersScanned"`
	RenamedVideos    int        `json:"renamedVideos"`
	RenamedSubtitles int        `json:"renamedSubtitles"`
	MissingFolders   int        `json:"missingFolders"`
	FailedCount      int        `json:"failedCount"`
	Suppressed       int        `json:"suppressedCount"`
	AccountsScanned  int        `json:"accountsScanned"`
	PresentFiles     int        `json:"presentFiles"`
	RemovedFiles     int        `json:"removedFiles"`
	CoverageUpdated  int        `json:"coverageUpdated"`
	CoverageRemoved  int        `json:"coverageRemoved"`
	ImportVideos     int        `json:"importVideos,omitempty"`
	ImportMatched    int        `json:"importMatched,omitempty"`
	ImportUnmatched  int        `json:"importUnmatched,omitempty"`
	ImportPending    int        `json:"importPending,omitempty"`
	ImportDone       int        `json:"importDone,omitempty"`
	Summary          string     `json:"summary,omitempty"`
	ErrorMessage     *string    `json:"errorMessage,omitempty"`
}

type TaskListResult struct {
	Items      []TaskListItem `json:"items"`
	TotalCount int            `json:"totalCount"`
	Page       int            `json:"page"`
	TotalPages int            `json:"totalPages"`
}

type TaskDetail struct {
	TaskListItem
	Stats      map[string]any     `json:"stats"`
	Steps      []string           `json:"steps"`
	Errors     []string           `json:"errors"`
	StartedAt  *time.Time         `json:"startedAt"`
	FinishedAt *time.Time         `json:"finishedAt"`
	Children   []TaskListItem     `json:"children,omitempty"`
	Import     *LibraryImportView `json:"import,omitempty"`
}

func (s *Service) ListTasks(ctx context.Context, kind, status string, page, pageSize int) (*TaskListResult, error) {
	if page < 1 {
		page = 1
	}
	if pageSize <= 0 || pageSize > 100 {
		pageSize = 20
	}
	db := s.Store.DB.WithContext(ctx)
	items := make([]TaskListItem, 0)

	if kind == "" || kind == "inspection" {
		query := applyTaskStatus(db.Order("created_at desc"), status)
		var rows []store.InspectionRun
		if err := query.Find(&rows).Error; err != nil {
			return nil, err
		}
		for _, row := range rows {
			item, err := s.inspectionTaskItem(ctx, row)
			if err != nil {
				return nil, err
			}
			items = append(items, item)
		}
	}
	if kind == "" || kind == "organize" {
		query := applyTaskStatus(db.Order("created_at desc"), status)
		var rows []store.OrganizeTask
		if err := query.Find(&rows).Error; err != nil {
			return nil, err
		}
		for _, row := range rows {
			items = append(items, organizeTaskItem(row))
		}
	}
	if kind == "" || kind == "reconcile" {
		query := applyTaskStatus(db.Order("created_at desc"), status)
		var rows []store.ReconcileTask
		if err := query.Find(&rows).Error; err != nil {
			return nil, err
		}
		for _, row := range rows {
			items = append(items, reconcileTaskItem(row))
		}
	}
	if kind == "" || isMediaTaskKind(kind) {
		query := db.Where("parent_id IS NULL").Order("created_at desc")
		if kind != "" {
			query = query.Where("kind = ?", kind)
		}
		query = applyMediaTaskStatus(query, status)
		var rows []store.MediaTask
		if err := query.Find(&rows).Error; err != nil {
			return nil, err
		}
		for _, row := range rows {
			items = append(items, mediaTaskItem(row))
		}
	}
	if kind == "" || kind == "import" {
		query := applyTaskStatus(db.Order("created_at desc"), status)
		var rows []store.LibraryImport
		if err := query.Find(&rows).Error; err != nil {
			return nil, err
		}
		for _, row := range rows {
			items = append(items, libraryImportTaskItem(row))
		}
	}
	if kind == "" || kind == "offline" {
		query := applyTaskStatus(db.Order("created_at desc"), status)
		var rows []store.OfflineBatch
		if err := query.Find(&rows).Error; err != nil {
			return nil, err
		}
		for _, row := range rows {
			item, err := s.offlineTaskItem(ctx, row)
			if err != nil {
				return nil, err
			}
			items = append(items, item)
		}
	}

	sort.SliceStable(items, func(left, right int) bool {
		if !items[left].CreatedAt.Equal(items[right].CreatedAt) {
			return items[left].CreatedAt.After(items[right].CreatedAt)
		}
		if items[left].Kind != items[right].Kind {
			return items[left].Kind < items[right].Kind
		}
		return items[left].ID > items[right].ID
	})

	total := len(items)
	totalPages := (total + pageSize - 1) / pageSize
	if totalPages < 1 {
		totalPages = 1
	}
	if page > totalPages {
		page = totalPages
	}
	start := (page - 1) * pageSize
	if start > total {
		start = total
	}
	end := start + pageSize
	if end > total {
		end = total
	}
	pageItems := items[start:end]
	if pageItems == nil {
		pageItems = []TaskListItem{}
	}
	return &TaskListResult{Items: pageItems, TotalCount: total, Page: page, TotalPages: totalPages}, nil
}

func (s *Service) GetTask(ctx context.Context, kind string, id int64) (*TaskDetail, error) {
	switch kind {
	case "inspection":
		run, err := s.InspectionRun(ctx, id)
		if err != nil {
			return nil, err
		}
		item, err := s.inspectionTaskItem(ctx, store.InspectionRun{
			ID: run.ID, Trigger: run.Trigger, Scope: run.Scope, Status: run.Status,
			StartedAt: run.StartedAt, FinishedAt: run.FinishedAt, ErrorCode: run.ErrorCode,
			CreatedAt: run.CreatedAt,
		})
		if err != nil {
			return nil, err
		}
		item.TaskCount = run.TaskCount
		item.SucceededCount = run.SucceededCount
		item.FailedCount = int(run.FailedCount)
		detail := &TaskDetail{
			TaskListItem: item,
			StartedAt:    run.StartedAt, FinishedAt: run.FinishedAt,
			Stats: map[string]any{}, Steps: []string{}, Errors: []string{},
		}
		if run.ErrorCode != nil {
			detail.Errors = append(detail.Errors, *run.ErrorCode)
		}
		return detail, nil
	case "organize":
		var row store.OrganizeTask
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("MEDIA_NOT_FOUND", "任务不存在。")
		}
		item := organizeTaskItem(row)
		detail := &TaskDetail{
			TaskListItem: item,
			StartedAt:    row.StartedAt, FinishedAt: row.FinishedAt,
			Steps: []string{},
			Stats: map[string]any{
				"accountsScanned": row.AccountsScanned, "foldersScanned": row.FoldersScanned,
				"missingFolders": row.MissingFolders, "renamedVideos": row.RenamedVideos,
				"renamedSubtitles": row.RenamedSubtitles, "failedCount": row.FailedCount,
			},
		}
		appendTaskError(&detail.Errors, row.ErrorCode, row.ErrorMessage)
		return detail, nil
	case "reconcile":
		var row store.ReconcileTask
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("MEDIA_NOT_FOUND", "任务不存在。")
		}
		item := reconcileTaskItem(row)
		detail := &TaskDetail{
			TaskListItem: item,
			StartedAt:    row.StartedAt, FinishedAt: row.FinishedAt,
			Steps: []string{},
			Stats: map[string]any{
				"accountsScanned": row.AccountsScanned, "foldersScanned": row.FoldersScanned,
				"missingFolders": row.MissingFolders, "presentFiles": row.PresentFiles,
				"removedFiles": row.RemovedFiles, "coverageUpdated": row.CoverageUpdated,
				"coverageRemoved": row.CoverageRemoved, "failedCount": row.FailedCount,
			},
		}
		appendTaskError(&detail.Errors, row.ErrorCode, row.ErrorMessage)
		return detail, nil
	case "scan", "cleanup", "dedupe", "rename", "work":
		var row store.MediaTask
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("MEDIA_NOT_FOUND", "任务不存在。")
		}
		steps := []string{}
		_ = json.Unmarshal([]byte(row.SelectedSteps), &steps)
		if steps == nil {
			steps = []string{}
		}
		stats := map[string]any{}
		_ = json.Unmarshal([]byte(row.Stats), &stats)
		if row.Kind == "work" {
			if _, ok := stats["steps"]; !ok {
				stepsMap := map[string]any{}
				for _, step := range steps {
					if value, exists := stats[step]; exists {
						stepsMap[step] = value
						delete(stats, step)
					}
				}
				succeeded := 0
				for _, value := range stepsMap {
					if nested, ok := value.(map[string]any); ok {
						if flag, ok := nested["ok"].(bool); ok && !flag {
							continue
						}
					}
					succeeded++
				}
				stats = map[string]any{
					"selectedSteps": len(steps), "succeededSteps": succeeded,
					"failedSteps": len(steps) - succeeded, "cancelledSteps": 0,
					"steps": stepsMap,
				}
			}
		} else if nested, ok := stats[row.Kind].(map[string]any); ok {
			stats = nested
		}
		item := mediaTaskItem(row)
		detail := &TaskDetail{
			TaskListItem: item,
			StartedAt:    row.StartedAt, FinishedAt: row.FinishedAt,
			Stats: stats, Steps: steps, Errors: []string{},
		}
		appendTaskError(&detail.Errors, row.ErrorCode, row.ErrorMessage)
		var children []store.MediaTask
		_ = s.Store.DB.WithContext(ctx).Where("parent_id = ?", row.ID).Order("id").Find(&children).Error
		for _, child := range children {
			childItem := mediaTaskItem(child)
			childItem.StartedAt = child.StartedAt
			childItem.FinishedAt = child.FinishedAt
			childItem.FailedCount = boolToInt(child.ErrorMessage != nil && child.Status != "cancelled")
			detail.Children = append(detail.Children, childItem)
		}
		return detail, nil
	case "import":
		var row store.LibraryImport
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("IMPORT_NOT_FOUND", "任务不存在。")
		}
		view, err := s.libraryImportView(ctx, row, true)
		if err != nil {
			return nil, err
		}
		detail := &TaskDetail{
			TaskListItem: libraryImportTaskItem(row),
			StartedAt:    row.StartedAt, FinishedAt: row.FinishedAt,
			Stats: view.Stats, Steps: []string{}, Errors: []string{}, Import: view,
		}
		appendTaskError(&detail.Errors, row.ErrorCode, row.ErrorMessage)
		return detail, nil
	case "offline":
		var row store.OfflineBatch
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("OFFLINE_NOT_FOUND", "离线任务不存在。")
		}
		item, err := s.offlineTaskItem(ctx, row)
		if err != nil {
			return nil, err
		}
		stats := map[string]any{}
		var items []store.OfflineItem
		_ = s.Store.DB.WithContext(ctx).Where("batch_id = ?", row.ID).Find(&items).Error
		for _, rowItem := range items {
			stats[rowItem.Status] = countInt(stats[rowItem.Status]) + 1
		}
		detail := &TaskDetail{
			TaskListItem: item, StartedAt: item.StartedAt, FinishedAt: item.FinishedAt,
			Stats: stats, Steps: []string{}, Errors: []string{},
		}
		return detail, nil
	default:
		return nil, NewError("VALIDATION_ERROR", "任务类型不合法。")
	}
}

func (s *Service) CancelTask(ctx context.Context, kind string, id int64) (map[string]any, error) {
	switch kind {
	case "inspection":
		var run store.InspectionRun
		if err := s.Store.DB.WithContext(ctx).First(&run, id).Error; err != nil {
			return nil, NewError("MEDIA_NOT_FOUND", "任务不存在。")
		}
		if run.Status != "running" && run.Status != "queued" {
			return nil, NewError("TASK_NOT_RUNNING", "任务不在运行中。")
		}
		s.cancelRun(id)
		now := time.Now().UTC()
		result := s.Store.DB.WithContext(ctx).Model(&store.InspectionTask{}).
			Where("run_id = ? AND status IN ?", id, []string{"queued", "running", "retry_wait"}).
			Updates(map[string]any{"status": "cancelled", "next_attempt_at": nil, "updated_at": now})
		if result.Error != nil {
			return nil, result.Error
		}
		if err := s.Store.DB.WithContext(ctx).Model(&run).Updates(map[string]any{
			"status": "cancelled", "finished_at": now, "updated_at": now,
		}).Error; err != nil {
			return nil, err
		}
		s.TaskLog(applog.LevelWarning, "inspection", id, "巡检已停止。",
			"cancelledTasks="+strconv.FormatInt(result.RowsAffected, 10))
		return map[string]any{"kind": kind, "id": id, "cancelled": true}, nil
	case "organize":
		var row store.OrganizeTask
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("MEDIA_NOT_FOUND", "任务不存在。")
		}
		if row.Status != "running" && row.Status != "queued" {
			return nil, NewError("TASK_NOT_RUNNING", "任务不在运行中。")
		}
		now := time.Now().UTC()
		if err := s.Store.DB.WithContext(ctx).Model(&row).Updates(map[string]any{
			"status": "cancelled", "finished_at": now, "updated_at": now,
		}).Error; err != nil {
			return nil, err
		}
		s.TaskLog(applog.LevelWarning, "organize", id, "任务已停止。")
		return map[string]any{"kind": kind, "id": id, "cancelled": true}, nil
	case "reconcile":
		var row store.ReconcileTask
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("MEDIA_NOT_FOUND", "任务不存在。")
		}
		if row.Status != "running" && row.Status != "queued" {
			return nil, NewError("TASK_NOT_RUNNING", "任务不在运行中。")
		}
		now := time.Now().UTC()
		if err := s.Store.DB.WithContext(ctx).Model(&row).Updates(map[string]any{
			"status": "cancelled", "finished_at": now, "updated_at": now,
		}).Error; err != nil {
			return nil, err
		}
		s.TaskLog(applog.LevelWarning, "reconcile", id, "任务已停止。")
		return map[string]any{"kind": kind, "id": id, "cancelled": true}, nil
	case "scan", "cleanup", "dedupe", "rename", "work":
		if err := s.StopMediaTask(ctx, id); err != nil {
			return nil, err
		}
		return map[string]any{"kind": kind, "id": id, "cancelled": true}, nil
	case "import":
		if err := s.StopLibraryImport(ctx, id); err != nil {
			return nil, err
		}
		return map[string]any{"kind": kind, "id": id, "cancelled": true}, nil
	case "offline":
		if err := s.CancelOffline(ctx, id, nil); err != nil {
			return nil, err
		}
		return map[string]any{"kind": kind, "id": id, "cancelled": true}, nil
	default:
		return nil, NewError("VALIDATION_ERROR", "任务类型不合法。")
	}
}

func (s *Service) inspectionTaskItem(ctx context.Context, row store.InspectionRun) (TaskListItem, error) {
	db := s.Store.DB.WithContext(ctx)
	var total, succeeded, failed int64
	if err := db.Model(&store.InspectionTask{}).Where("run_id = ?", row.ID).Count(&total).Error; err != nil {
		return TaskListItem{}, err
	}
	_ = db.Model(&store.InspectionTask{}).Where("run_id = ? AND status = 'succeeded'", row.ID).Count(&succeeded).Error
	_ = db.Model(&store.InspectionTask{}).Where("run_id = ? AND status = 'failed'", row.ID).Count(&failed).Error
	workTitles := []string{}
	_ = db.Table("subscription").
		Joins("JOIN inspection_task ON inspection_task.subscription_id = subscription.id").
		Where("inspection_task.run_id = ?", row.ID).
		Group("subscription.title").Order("subscription.title").
		Pluck("subscription.title", &workTitles).Error
	if workTitles == nil {
		workTitles = []string{}
	}
	trigger, scope := row.Trigger, row.Scope
	return TaskListItem{
		Kind: "inspection", ID: row.ID, Status: row.Status, CreatedAt: row.CreatedAt,
		StartedAt: row.StartedAt, FinishedAt: row.FinishedAt,
		Title: "巡检", WorkTitles: workTitles, Trigger: &trigger, Scope: &scope,
		TaskCount: total, SucceededCount: succeeded, FailedCount: int(failed),
	}, nil
}

func organizeTaskItem(row store.OrganizeTask) TaskListItem {
	trigger := "manual"
	return TaskListItem{
		Kind: "organize", ID: row.ID, Status: row.Status, CreatedAt: row.CreatedAt,
		StartedAt: row.StartedAt, FinishedAt: row.FinishedAt,
		Title: row.Title, Trigger: &trigger,
		AccountsScanned: row.AccountsScanned, FoldersScanned: row.FoldersScanned,
		MissingFolders: row.MissingFolders, RenamedVideos: row.RenamedVideos,
		RenamedSubtitles: row.RenamedSubtitles, FailedCount: row.FailedCount,
		ErrorMessage: row.ErrorMessage,
	}
}

func reconcileTaskItem(row store.ReconcileTask) TaskListItem {
	trigger := "manual"
	return TaskListItem{
		Kind: "reconcile", ID: row.ID, Status: row.Status, CreatedAt: row.CreatedAt,
		StartedAt: row.StartedAt, FinishedAt: row.FinishedAt,
		Title: row.Title, Trigger: &trigger,
		AccountsScanned: row.AccountsScanned, FoldersScanned: row.FoldersScanned,
		MissingFolders: row.MissingFolders, PresentFiles: row.PresentFiles,
		RemovedFiles: row.RemovedFiles, CoverageUpdated: row.CoverageUpdated,
		CoverageRemoved: row.CoverageRemoved, FailedCount: row.FailedCount,
		ErrorMessage: row.ErrorMessage,
	}
}

func mediaTaskItem(row store.MediaTask) TaskListItem {
	trigger := "manual"
	return TaskListItem{
		Kind: row.Kind, ID: row.ID, Status: row.Status, CreatedAt: row.CreatedAt,
		StartedAt: row.StartedAt, FinishedAt: row.FinishedAt,
		Title: row.Title, Trigger: &trigger, Summary: row.Summary,
		FailedCount:  boolToInt(row.ErrorMessage != nil && row.Status != "cancelled"),
		ErrorMessage: row.ErrorMessage,
	}
}

func libraryImportTaskItem(row store.LibraryImport) TaskListItem {
	trigger := "manual"
	stats := decodeImportStats(row.Stats)
	title := strings.TrimSpace(row.FolderName)
	if title == "" {
		title = "现有文件"
	}
	return TaskListItem{
		Kind: "import", ID: row.ID, Status: row.Status, CreatedAt: row.CreatedAt,
		StartedAt: row.StartedAt, FinishedAt: row.FinishedAt,
		Title: title, Trigger: &trigger, Summary: row.Summary,
		FailedCount:  stats.Failed,
		ImportVideos: stats.Videos, ImportMatched: stats.Matched,
		ImportUnmatched: stats.Unmatched, ImportPending: stats.Pending, ImportDone: stats.Done,
		ErrorMessage: row.ErrorMessage,
	}
}

func appendTaskError(errors *[]string, code, message *string) {
	switch {
	case code != nil && *code != "" && message != nil && *message != "":
		*errors = append(*errors, fmt.Sprintf("%s · %s", *code, *message))
	case code != nil && *code != "":
		*errors = append(*errors, *code)
	case message != nil && *message != "":
		*errors = append(*errors, *message)
	}
}

func applyTaskStatus(query *gorm.DB, status string) *gorm.DB {
	if status == "" {
		return query
	}
	if status == "partial_failed" {
		return query.Where("status IN ?", []string{"partial_failed", "partial"})
	}
	return query.Where("status = ?", status)
}

func applyMediaTaskStatus(query *gorm.DB, status string) *gorm.DB {
	if status == "" {
		return query
	}
	if status == "partial_failed" {
		return query.Where("status IN ?", []string{"partial_failed", "partial"})
	}
	return query.Where("status = ?", status)
}

func isMediaTaskKind(kind string) bool {
	switch kind {
	case "scan", "cleanup", "dedupe", "rename", "work":
		return true
	default:
		return false
	}
}

func boolToInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

// CountRunningTasks returns the number of queued or running tasks across task kinds.
func (s *Service) CountRunningTasks(ctx context.Context) (int64, error) {
	db := s.Store.DB.WithContext(ctx)
	active := []string{"queued", "running"}
	var total, count int64
	if err := db.Model(&store.InspectionRun{}).Where("status IN ?", active).Count(&count).Error; err != nil {
		return 0, err
	}
	total += count
	if err := db.Model(&store.MediaTask{}).Where("parent_id IS NULL AND status IN ?", active).Count(&count).Error; err != nil {
		return 0, err
	}
	total += count
	if err := db.Model(&store.LibraryImport{}).Where("status IN ?", active).Count(&count).Error; err != nil {
		return 0, err
	}
	total += count
	if err := db.Model(&store.OfflineItem{}).Where("status IN ? AND finished_at IS NULL",
		[]string{"queued", "submitting", "downloading", "unconfirmed", "verifying", "cancelling"}).Count(&count).Error; err != nil {
		return 0, err
	}
	total += count
	return total, nil
}

func countInt(value any) int {
	if number, ok := value.(int); ok {
		return number
	}
	return 0
}

func (s *Service) offlineTaskItem(ctx context.Context, batch store.OfflineBatch) (TaskListItem, error) {
	db := s.Store.DB.WithContext(ctx)
	var total, completed, failed int64
	if err := db.Model(&store.OfflineItem{}).Where("batch_id = ?", batch.ID).Count(&total).Error; err != nil {
		return TaskListItem{}, err
	}
	_ = db.Model(&store.OfflineItem{}).Where("batch_id = ? AND status = ?", batch.ID, "completed").Count(&completed).Error
	_ = db.Model(&store.OfflineItem{}).Where("batch_id = ? AND status IN ?", batch.ID, []string{"failed", "timeout"}).Count(&failed).Error
	trigger := "manual"
	if batch.InspectionID > 0 {
		trigger = "inspection"
	}
	title := "离线下载"
	var first store.OfflineItem
	if err := db.Where("batch_id = ?", batch.ID).Order("id").First(&first).Error; err == nil && strings.TrimSpace(first.Name) != "" {
		title = offlineSafeTitle(first.Name)
	}
	return TaskListItem{
		Kind: "offline", ID: batch.ID, Status: batch.Status,
		CreatedAt: batch.CreatedAt, StartedAt: &batch.CreatedAt, FinishedAt: batch.FinishedAt,
		Title: title, Trigger: &trigger, TaskCount: total, SucceededCount: completed,
		FailedCount: int(failed), Summary: batch.Summary,
	}, nil
}

func offlineSafeTitle(value string) string {
	value = strings.TrimSpace(value)
	if value == "" || strings.Contains(value, "://") || strings.HasPrefix(strings.ToLower(value), "magnet:") {
		return "离线下载"
	}
	if len([]rune(value)) > 80 {
		value = string([]rune(value)[:80]) + "…"
	}
	return value
}
