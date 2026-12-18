package domain

import (
	"context"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

func TestResumeInspectionsRecoversRunningRunOnce(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	if err := service.EnsureDefaults(ctx); err != nil {
		t.Fatalf("ensure defaults: %v", err)
	}
	now := time.Now().UTC()
	subscriber := "admin"
	subscription := store.Subscription{
		MetadataSource: "tmdb", ExternalID: "resume-test", MediaType: "tv",
		SeasonNumber: 1, Title: "恢复测试剧", Status: "active",
		CompletionMode: "automatic", SubscriberSource: "system", SubscriberName: &subscriber,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&subscription).Error; err != nil {
		t.Fatalf("create subscription: %v", err)
	}
	run := store.InspectionRun{
		Trigger: "manual", Scope: "global", Status: "running",
		StartedAt: &now, CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&run).Error; err != nil {
		t.Fatalf("create run: %v", err)
	}
	task := store.InspectionTask{
		RunID: run.ID, SubscriptionID: subscription.ID, Status: "queued",
		CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&task).Error; err != nil {
		t.Fatalf("create task: %v", err)
	}

	service.ResumeInspections(ctx)
	waitForInspectionRunStatus(t, db, run.ID, "partial_failed")

	var recovered store.InspectionTask
	if err := db.DB.First(&recovered, task.ID).Error; err != nil {
		t.Fatalf("load recovered task: %v", err)
	}
	if recovered.Status != "failed" || recovered.Attempts != 1 {
		t.Fatalf("unexpected recovered task: status=%s attempts=%d", recovered.Status, recovered.Attempts)
	}

	service.ResumeInspections(ctx)
	time.Sleep(200 * time.Millisecond)
	var unchanged store.InspectionTask
	if err := db.DB.First(&unchanged, task.ID).Error; err != nil {
		t.Fatalf("reload task: %v", err)
	}
	if unchanged.Attempts != 1 {
		t.Fatalf("finished run was executed again: attempts=%d", unchanged.Attempts)
	}
}

func TestInspectionRunRegistrationRejectsDuplicate(t *testing.T) {
	service, _, _ := notificationTestService(t)
	cancel := func() {}
	if !service.tryRegisterRunCancel(1, cancel) {
		t.Fatal("first registration should succeed")
	}
	if service.tryRegisterRunCancel(1, cancel) {
		t.Fatal("duplicate registration should be rejected")
	}
	service.releaseRunCancel(1)
	if !service.tryRegisterRunCancel(1, cancel) {
		t.Fatal("registration should succeed after release")
	}
	service.releaseRunCancel(1)
}

func waitForInspectionRunStatus(t *testing.T, db *store.Store, runID int64, status string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		var run store.InspectionRun
		if err := db.DB.First(&run, runID).Error; err == nil && run.Status == status {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("inspection run %d did not reach status %s", runID, status)
		}
		time.Sleep(50 * time.Millisecond)
	}
}
