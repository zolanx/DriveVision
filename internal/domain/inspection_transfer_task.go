package domain

import (
	"context"
	"errors"
	"time"

	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

func (s *Service) beginInspectionTransfer(ctx context.Context, task store.InspectionTask, candidate inspectionCandidate, account store.CloudAccount, stagingPath, targetPath string) (*store.TransferTask, error) {
	now := time.Now().UTC()
	var row store.TransferTask
	err := s.Store.DB.WithContext(ctx).
		Where("inspection_task_id = ? AND candidate_id = ? AND cloud_account_id = ?", task.ID, candidate.ID, account.ID).
		Order("id desc").First(&row).Error
	if err == nil {
		updates := map[string]any{
			"staging_path": stagingPath, "target_path": targetPath,
			"status": "transferring", "attempts": row.Attempts + 1,
			"error_code": nil, "error_message": nil, "transferred_file_ids": "{}", "updated_at": now,
		}
		if updateErr := s.Store.DB.WithContext(ctx).Model(&row).Updates(updates).Error; updateErr != nil {
			return nil, updateErr
		}
		row.StagingPath, row.TargetPath, row.Status = stagingPath, targetPath, "transferring"
		row.Attempts++
		row.ErrorCode, row.ErrorMessage, row.TransferredFileIDs = nil, nil, "{}"
		row.UpdatedAt = now
		return &row, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}
	row = store.TransferTask{
		InspectionTaskID: task.ID, CandidateID: candidate.ID, CloudAccountID: account.ID,
		StagingPath: stagingPath, TargetPath: targetPath, Status: "transferring",
		Attempts: 1, TransferredFileIDs: "{}", CreatedAt: now, UpdatedAt: now,
	}
	if err := s.Store.DB.WithContext(ctx).Create(&row).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

func (s *Service) finishInspectionTransfer(id int64, status string, transferErr error, result map[string]any) {
	now := time.Now().UTC()
	updates := map[string]any{
		"status": status, "updated_at": now, "error_code": nil, "error_message": nil,
	}
	if result != nil {
		updates["transferred_file_ids"] = store.JSONString(result)
	}
	if transferErr != nil {
		code, message := "CLOUD_CLIENT_UPSTREAM_ERROR", transferErr.Error()
		if appErr := AsAppError(transferErr); appErr != nil {
			code, message = appErr.Code, appErr.Message
		}
		updates["error_code"], updates["error_message"] = code, message
		if code == "RATE_LIMITED" || code == "CLOUD_CLIENT_UPSTREAM_ERROR" {
			updates["status"] = "retry_wait"
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = s.Store.DB.WithContext(ctx).Model(&store.TransferTask{}).Where("id = ?", id).Updates(updates).Error
}
