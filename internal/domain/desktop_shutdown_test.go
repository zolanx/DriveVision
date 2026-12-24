package domain

import (
	"context"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

func TestCountRunningTasks(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	rows := []any{
		&store.InspectionRun{Status: "running", CreatedAt: now, UpdatedAt: now},
		&store.InspectionRun{Status: "succeeded", CreatedAt: now, UpdatedAt: now},
		&store.MediaTask{Kind: "scan", Status: "running", CreatedAt: now, UpdatedAt: now},
		&store.LibraryImport{Status: "queued", CreatedAt: now, UpdatedAt: now},
	}
	for _, row := range rows {
		if err := db.DB.Create(row).Error; err != nil {
			t.Fatalf("seed task: %v", err)
		}
	}
	count, err := service.CountRunningTasks(ctx)
	if err != nil {
		t.Fatalf("count running tasks: %v", err)
	}
	if count != 3 {
		t.Fatalf("running tasks = %d, want 3", count)
	}
}

func TestFinishInspectionRunKeepsResumableStateOnShutdown(t *testing.T) {
	service, db, _ := notificationTestService(t)
	now := time.Now().UTC()
	run := store.InspectionRun{Status: "running", CreatedAt: now, UpdatedAt: now}
	if err := db.DB.Create(&run).Error; err != nil {
		t.Fatalf("create run: %v", err)
	}
	task := store.InspectionTask{RunID: run.ID, SubscriptionID: 1, Status: "running", CreatedAt: now, UpdatedAt: now}
	if err := db.DB.Create(&task).Error; err != nil {
		t.Fatalf("create task: %v", err)
	}

	service.BeginShutdown()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	service.finishInspectionRun(ctx, run.ID)

	var reloadedRun store.InspectionRun
	if err := db.DB.First(&reloadedRun, run.ID).Error; err != nil {
		t.Fatalf("reload run: %v", err)
	}
	if reloadedRun.Status != "running" {
		t.Fatalf("run status = %q, want running", reloadedRun.Status)
	}
	var reloadedTask store.InspectionTask
	if err := db.DB.First(&reloadedTask, task.ID).Error; err != nil {
		t.Fatalf("reload task: %v", err)
	}
	if reloadedTask.Status != "queued" {
		t.Fatalf("task status = %q, want queued", reloadedTask.Status)
	}
}

func TestFinishInspectionRunCancelsOnUserStop(t *testing.T) {
	service, db, _ := notificationTestService(t)
	now := time.Now().UTC()
	run := store.InspectionRun{Status: "running", CreatedAt: now, UpdatedAt: now}
	if err := db.DB.Create(&run).Error; err != nil {
		t.Fatalf("create run: %v", err)
	}
	task := store.InspectionTask{RunID: run.ID, SubscriptionID: 1, Status: "running", CreatedAt: now, UpdatedAt: now}
	if err := db.DB.Create(&task).Error; err != nil {
		t.Fatalf("create task: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	service.finishInspectionRun(ctx, run.ID)

	var reloadedRun store.InspectionRun
	if err := db.DB.First(&reloadedRun, run.ID).Error; err != nil {
		t.Fatalf("reload run: %v", err)
	}
	if reloadedRun.Status != "cancelled" {
		t.Fatalf("run status = %q, want cancelled", reloadedRun.Status)
	}
}

func TestStoppedMediaTaskStatusMarksInterruptedOnShutdown(t *testing.T) {
	service, db, _ := notificationTestService(t)
	now := time.Now().UTC()
	task := store.MediaTask{Kind: "scan", Status: "running", CreatedAt: now, UpdatedAt: now}
	if err := db.DB.Create(&task).Error; err != nil {
		t.Fatalf("create media task: %v", err)
	}
	if got := service.stoppedMediaTaskStatus(context.Background(), task.ID); got != "cancelled" {
		t.Fatalf("status before shutdown = %q, want cancelled", got)
	}

	service.BeginShutdown()
	if got := service.stoppedMediaTaskStatus(context.Background(), task.ID); got != "interrupted" {
		t.Fatalf("status during shutdown = %q, want interrupted", got)
	}

	if err := db.DB.Model(&store.MediaTask{}).Where("id = ?", task.ID).Update("status", "cancelled").Error; err != nil {
		t.Fatalf("mark cancelled: %v", err)
	}
	if got := service.stoppedMediaTaskStatus(context.Background(), task.ID); got != "cancelled" {
		t.Fatalf("status after user stop = %q, want cancelled", got)
	}
}
