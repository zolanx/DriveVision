package domain

import (
	"context"
	"encoding/json"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

type TaskListItem struct {
	Kind           string    `json:"kind"`
	ID             int64     `json:"id"`
	Status         string    `json:"status"`
	CreatedAt      time.Time `json:"createdAt"`
	Title          string    `json:"title"`
	WorkTitles     []string  `json:"workTitles"`
	Trigger        *string   `json:"trigger"`
	Scope          *string   `json:"scope"`
	TaskCount      int64     `json:"taskCount"`
	SucceededCount int64     `json:"succeededCount"`
	FoldersScanned int       `json:"foldersScanned"`
	RenamedVideos  int       `json:"renamedVideos"`
	MissingFolders int       `json:"missingFolders"`
	FailedCount    int       `json:"failedCount"`
	Suppressed     int       `json:"suppressedCount"`
}

type TaskDetail struct {
	TaskListItem
	Stats      map[string]any       `json:"stats"`
	Steps      []string             `json:"steps"`
	Errors     []string             `json:"errors"`
	StartedAt  *time.Time           `json:"startedAt"`
	FinishedAt *time.Time           `json:"finishedAt"`
	Children   []TaskListItem       `json:"children,omitempty"`
	Inspection []InspectionTaskView `json:"inspectionTasks,omitempty"`
}

func (s *Service) ListTasks(ctx context.Context, kind, status string, page, pageSize int) ([]TaskListItem, error) {
	if page < 1 {
		page = 1
	}
	if pageSize <= 0 || pageSize > 100 {
		pageSize = 20
	}
	offset := (page - 1) * pageSize
	output := make([]TaskListItem, 0)
	if kind == "" || kind == "inspection" {
		query := s.Store.DB.WithContext(ctx).Order("created_at desc").Limit(pageSize).Offset(offset)
		if status != "" {
			query = query.Where("status = ?", status)
		}
		var rows []store.InspectionRun
		if err := query.Find(&rows).Error; err != nil {
			return nil, err
		}
		for _, row := range rows {
			var total, succeeded, failed int64
			db := s.Store.DB.WithContext(ctx)
			_ = db.Model(&store.InspectionTask{}).Where("run_id = ?", row.ID).Count(&total).Error
			_ = db.Model(&store.InspectionTask{}).Where("run_id = ? AND status = 'succeeded'", row.ID).Count(&succeeded).Error
			_ = db.Model(&store.InspectionTask{}).Where("run_id = ? AND status = 'failed'", row.ID).Count(&failed).Error
			trigger, scope := row.Trigger, row.Scope
			output = append(output, TaskListItem{
				Kind: "inspection", ID: row.ID, Status: row.Status, CreatedAt: row.CreatedAt,
				Title: "巡检", Trigger: &trigger, Scope: &scope,
				TaskCount: total, SucceededCount: succeeded, FailedCount: int(failed),
			})
		}
	}
	if kind == "" || kind == "organize" {
		query := s.Store.DB.WithContext(ctx).Order("created_at desc").Limit(pageSize).Offset(offset)
		if status != "" {
			query = query.Where("status = ?", status)
		}
		var rows []store.OrganizeTask
		if err := query.Find(&rows).Error; err != nil {
			return nil, err
		}
		for _, row := range rows {
			output = append(output, TaskListItem{
				Kind: "organize", ID: row.ID, Status: row.Status, CreatedAt: row.CreatedAt,
				Title: row.Title, FoldersScanned: row.FoldersScanned, RenamedVideos: row.RenamedVideos,
				MissingFolders: row.MissingFolders, FailedCount: row.FailedCount,
			})
		}
	}
	if kind == "" || kind == "reconcile" {
		query := s.Store.DB.WithContext(ctx).Order("created_at desc").Limit(pageSize).Offset(offset)
		if status != "" {
			query = query.Where("status = ?", status)
		}
		var rows []store.ReconcileTask
		if err := query.Find(&rows).Error; err != nil {
			return nil, err
		}
		for _, row := range rows {
			output = append(output, TaskListItem{
				Kind: "reconcile", ID: row.ID, Status: row.Status, CreatedAt: row.CreatedAt,
				Title: row.Title, FoldersScanned: row.FoldersScanned, FailedCount: row.FailedCount,
			})
		}
	}
	if kind == "" || kind == "scan" || kind == "cleanup" || kind == "dedupe" || kind == "rename" || kind == "work" {
		query := s.Store.DB.WithContext(ctx).Where("parent_id IS NULL").Order("created_at desc").Limit(pageSize).Offset(offset)
		if kind != "" {
			query = query.Where("kind = ?", kind)
		}
		if status != "" {
			query = query.Where("status = ?", status)
		}
		var rows []store.MediaTask
		if err := query.Find(&rows).Error; err != nil {
			return nil, err
		}
		for _, row := range rows {
			output = append(output, TaskListItem{
				Kind: row.Kind, ID: row.ID, Status: row.Status, CreatedAt: row.CreatedAt,
				Title: row.Title, FailedCount: boolToInt(row.ErrorMessage != nil),
			})
		}
	}
	return output, nil
}

func (s *Service) GetTask(ctx context.Context, kind string, id int64) (*TaskDetail, error) {
	switch kind {
	case "inspection":
		run, err := s.InspectionRun(ctx, id)
		if err != nil {
			return nil, err
		}
		tasks, _ := s.InspectionTasks(ctx, id)
		detail := &TaskDetail{
			TaskListItem: TaskListItem{
				Kind: "inspection", ID: run.ID, Status: run.Status, CreatedAt: run.CreatedAt,
				Title: "巡检", Trigger: &run.Trigger, Scope: &run.Scope,
				TaskCount: run.TaskCount, SucceededCount: run.SucceededCount, FailedCount: int(run.FailedCount),
			},
			StartedAt: run.StartedAt, FinishedAt: run.FinishedAt,
			Inspection: tasks,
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
		detail := &TaskDetail{
			TaskListItem: TaskListItem{
				Kind: "organize", ID: row.ID, Status: row.Status, CreatedAt: row.CreatedAt,
				Title: row.Title, FoldersScanned: row.FoldersScanned,
				RenamedVideos: row.RenamedVideos, MissingFolders: row.MissingFolders,
				FailedCount: row.FailedCount,
			},
			StartedAt: row.StartedAt, FinishedAt: row.FinishedAt,
			Stats: map[string]any{
				"accountsScanned": row.AccountsScanned, "foldersScanned": row.FoldersScanned,
				"missingFolders": row.MissingFolders, "renamedVideos": row.RenamedVideos,
				"renamedSubtitles": row.RenamedSubtitles, "failedCount": row.FailedCount,
			},
		}
		if row.ErrorMessage != nil {
			detail.Errors = append(detail.Errors, *row.ErrorMessage)
		}
		return detail, nil
	case "reconcile":
		var row store.ReconcileTask
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("MEDIA_NOT_FOUND", "任务不存在。")
		}
		detail := &TaskDetail{
			TaskListItem: TaskListItem{
				Kind: "reconcile", ID: row.ID, Status: row.Status, CreatedAt: row.CreatedAt,
				Title: row.Title, FoldersScanned: row.FoldersScanned, FailedCount: row.FailedCount,
			},
			StartedAt: row.StartedAt, FinishedAt: row.FinishedAt,
			Stats: map[string]any{
				"presentFiles": row.PresentFiles, "removedFiles": row.RemovedFiles,
				"coverageUpdated": row.CoverageUpdated, "coverageRemoved": row.CoverageRemoved,
			},
		}
		if row.ErrorMessage != nil {
			detail.Errors = append(detail.Errors, *row.ErrorMessage)
		}
		return detail, nil
	case "scan", "cleanup", "dedupe", "rename", "work":
		var row store.MediaTask
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("MEDIA_NOT_FOUND", "任务不存在。")
		}
		var steps []string
		_ = json.Unmarshal([]byte(row.SelectedSteps), &steps)
		stats := map[string]any{}
		_ = json.Unmarshal([]byte(row.Stats), &stats)
		detail := &TaskDetail{
			TaskListItem: TaskListItem{
				Kind: row.Kind, ID: row.ID, Status: row.Status, CreatedAt: row.CreatedAt,
				Title: row.Title, FailedCount: boolToInt(row.ErrorMessage != nil),
			},
			StartedAt: row.StartedAt, FinishedAt: row.FinishedAt, Stats: stats, Steps: steps,
		}
		if row.ErrorMessage != nil {
			detail.Errors = append(detail.Errors, *row.ErrorMessage)
		}
		var children []store.MediaTask
		_ = s.Store.DB.WithContext(ctx).Where("parent_id = ?", row.ID).Order("id").Find(&children).Error
		for _, child := range children {
			detail.Children = append(detail.Children, TaskListItem{
				Kind: child.Kind, ID: child.ID, Status: child.Status,
				CreatedAt: child.CreatedAt, Title: child.Title,
			})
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
		_ = s.Store.DB.WithContext(ctx).Model(&store.InspectionTask{}).
			Where("run_id = ? AND status IN ?", id, []string{"queued", "running", "retry_wait"}).
			Updates(map[string]any{"status": "cancelled", "next_attempt_at": nil, "updated_at": now}).Error
		if err := s.Store.DB.WithContext(ctx).Model(&run).Updates(map[string]any{
			"status": "cancelled", "finished_at": now, "updated_at": now,
		}).Error; err != nil {
			return nil, err
		}
		return map[string]any{"kind": kind, "id": id, "cancelled": true}, nil
	case "organize":
		var row store.OrganizeTask
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("MEDIA_NOT_FOUND", "任务不存在。")
		}
		if row.Status != "running" {
			return nil, NewError("TASK_NOT_RUNNING", "任务不在运行中。")
		}
		now := time.Now().UTC()
		_ = s.Store.DB.WithContext(ctx).Model(&row).Updates(map[string]any{"status": "cancelled", "finished_at": now, "updated_at": now})
		return map[string]any{"kind": kind, "id": id, "cancelled": true}, nil
	case "reconcile":
		var row store.ReconcileTask
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("MEDIA_NOT_FOUND", "任务不存在。")
		}
		if row.Status != "running" {
			return nil, NewError("TASK_NOT_RUNNING", "任务不在运行中。")
		}
		now := time.Now().UTC()
		_ = s.Store.DB.WithContext(ctx).Model(&row).Updates(map[string]any{"status": "cancelled", "finished_at": now, "updated_at": now})
		return map[string]any{"kind": kind, "id": id, "cancelled": true}, nil
	case "scan", "cleanup", "dedupe", "rename", "work":
		if err := s.StopMediaTask(ctx, id); err != nil {
			return nil, err
		}
		return map[string]any{"kind": kind, "id": id, "cancelled": true}, nil
	default:
		return nil, NewError("VALIDATION_ERROR", "任务类型不合法。")
	}
}

func boolToInt(value bool) int {
	if value {
		return 1
	}
	return 0
}
