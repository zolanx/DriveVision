package domain

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/store"
)

func TestListTasksMergesKindsAndPaginates(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	base := time.Now().UTC().Add(-time.Hour)
	run := store.InspectionRun{
		Trigger: "manual", Scope: "global", Status: "partial_failed",
		CreatedAt: base, UpdatedAt: base,
	}
	if err := db.DB.Create(&run).Error; err != nil {
		t.Fatalf("create inspection run: %v", err)
	}
	organize := store.OrganizeTask{
		Title: "测试作品", Status: "succeeded", RenamedVideos: 2,
		CreatedAt: base.Add(2 * time.Minute), UpdatedAt: base.Add(2 * time.Minute),
	}
	if err := db.DB.Create(&organize).Error; err != nil {
		t.Fatalf("create organize task: %v", err)
	}
	scan := store.MediaTask{
		Title: "测试作品", Kind: "scan", Status: "succeeded", Summary: "扫描完成。",
		CreatedAt: base.Add(time.Minute), UpdatedAt: base.Add(time.Minute),
	}
	if err := db.DB.Create(&scan).Error; err != nil {
		t.Fatalf("create media task: %v", err)
	}

	result, err := service.ListTasks(ctx, "", "", 1, 2)
	if err != nil {
		t.Fatalf("list tasks: %v", err)
	}
	if result.TotalCount != 3 || result.TotalPages != 2 || len(result.Items) != 2 {
		t.Fatalf("unexpected page: %+v", result)
	}
	if result.Items[0].Kind != "organize" || result.Items[1].Kind != "scan" {
		t.Fatalf("unexpected order: %+v", result.Items)
	}
	second, err := service.ListTasks(ctx, "", "", 2, 2)
	if err != nil {
		t.Fatalf("second page: %v", err)
	}
	if len(second.Items) != 1 || second.Items[0].Kind != "inspection" {
		t.Fatalf("unexpected second page: %+v", second.Items)
	}
	filtered, err := service.ListTasks(ctx, "organize", "succeeded", 1, 20)
	if err != nil {
		t.Fatalf("filtered tasks: %v", err)
	}
	if filtered.TotalCount != 1 || filtered.Items[0].RenamedVideos != 2 {
		t.Fatalf("unexpected filtered result: %+v", filtered)
	}
}

func TestCancelQueuedOrganizeWritesTaskLog(t *testing.T) {
	service, db, _ := notificationTestService(t)
	writer, err := applog.NewWriter(filepath.Join(t.TempDir(), "logs"))
	if err != nil {
		t.Fatalf("new writer: %v", err)
	}
	writer.SetConsole(nil)
	service.Logs = writer
	now := time.Now().UTC()
	row := store.OrganizeTask{Title: "队列任务", Status: "queued", CreatedAt: now, UpdatedAt: now}
	if err := db.DB.Create(&row).Error; err != nil {
		t.Fatalf("create organize task: %v", err)
	}
	if _, err := service.CancelTask(context.Background(), "organize", row.ID); err != nil {
		t.Fatalf("cancel organize: %v", err)
	}
	var updated store.OrganizeTask
	if err := db.DB.First(&updated, row.ID).Error; err != nil {
		t.Fatalf("reload organize: %v", err)
	}
	if updated.Status != "cancelled" {
		t.Fatalf("status = %q, want cancelled", updated.Status)
	}
	body, err := os.ReadFile(filepath.Join(writer.Dir(), "tasks", "organize", "1.log"))
	if err != nil {
		t.Fatalf("read task log: %v", err)
	}
	if !strings.Contains(string(body), "任务已停止。") {
		t.Fatalf("task log missing cancellation: %q", string(body))
	}
}

func TestStopWorkTaskCancelsActiveChildren(t *testing.T) {
	service, db, _ := notificationTestService(t)
	writer, err := applog.NewWriter(filepath.Join(t.TempDir(), "logs"))
	if err != nil {
		t.Fatalf("new writer: %v", err)
	}
	writer.SetConsole(nil)
	service.Logs = writer
	now := time.Now().UTC()
	parent := store.MediaTask{Title: "测试作品", Kind: "work", Status: "running", CreatedAt: now, UpdatedAt: now}
	if err := db.DB.Create(&parent).Error; err != nil {
		t.Fatalf("create parent task: %v", err)
	}
	children := []store.MediaTask{
		{ParentID: &parent.ID, Title: "测试作品", Kind: "scan", Status: "succeeded", CreatedAt: now, UpdatedAt: now},
		{ParentID: &parent.ID, Title: "测试作品", Kind: "cleanup", Status: "queued", CreatedAt: now, UpdatedAt: now},
		{ParentID: &parent.ID, Title: "测试作品", Kind: "dedupe", Status: "running", CreatedAt: now, UpdatedAt: now},
	}
	for index := range children {
		if err := db.DB.Create(&children[index]).Error; err != nil {
			t.Fatalf("create child task: %v", err)
		}
	}
	if err := service.StopMediaTask(context.Background(), parent.ID); err != nil {
		t.Fatalf("stop work task: %v", err)
	}
	var rows []store.MediaTask
	if err := db.DB.Order("id").Find(&rows).Error; err != nil {
		t.Fatalf("reload tasks: %v", err)
	}
	want := []string{"cancelled", "succeeded", "cancelled", "cancelled"}
	for index, row := range rows {
		if row.Status != want[index] {
			t.Fatalf("task %d status = %q, want %q", row.ID, row.Status, want[index])
		}
	}
	body, err := os.ReadFile(filepath.Join(writer.Dir(), "tasks", "cleanup",
		strconv.FormatInt(children[1].ID, 10)+".log"))
	if err != nil {
		t.Fatalf("read child task log: %v", err)
	}
	if !strings.Contains(string(body), "任务已停止。") {
		t.Fatalf("child task log missing cancellation: %q", string(body))
	}
}
