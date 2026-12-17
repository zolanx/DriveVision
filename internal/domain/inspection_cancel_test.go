package domain

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

func TestCancelInspectionPropagatesContext(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	if err := service.EnsureDefaults(ctx); err != nil {
		t.Fatalf("ensure defaults: %v", err)
	}
	search := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(2 * time.Second):
		}
	}))
	defer func() {
		search.CloseClientConnections()
		search.Close()
	}()
	if err := db.PutSettingValue(ctx, "panSouBaseUrl", search.URL); err != nil {
		t.Fatalf("set pansou url: %v", err)
	}
	if err := db.PutSettingValue(ctx, "panSouEnabled", true); err != nil {
		t.Fatalf("enable pansou: %v", err)
	}

	now := time.Now().UTC()
	account := store.CloudAccount{
		CloudClientID: "pan115", DisplayName: "测试账号", CredentialType: "cookie",
		CredentialEncrypted: "encrypted", Status: "connected", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&account).Error; err != nil {
		t.Fatalf("create account: %v", err)
	}
	if err := db.SavePluginInstallation(ctx, &store.PluginInstallation{
		PluginID: "pan115", Enabled: true, Config: "{}", Status: "installed",
		InstalledAt: now, Version: "1.0.0", Manifest: "{}", Source: "builtin",
		CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatalf("save plugin: %v", err)
	}
	airDate := "2020-01-01"
	subscription := store.Subscription{
		MetadataSource: "tmdb", ExternalID: "cancel-test", MediaType: "tv", SeasonNumber: 1,
		Title: "取消测试剧", TargetCloudAccountID: &account.ID, Status: "active",
		CompletionMode: "automatic", SubscriberSource: "system", SubscriberName: stringPtr("admin"),
		CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&subscription).Error; err != nil {
		t.Fatalf("create subscription: %v", err)
	}
	for episode := 1; episode <= 2; episode++ {
		row := store.Episode{
			MetadataSource: "tmdb", ExternalID: "cancel-test", SeasonNumber: 1, EpisodeNumber: episode,
			Title: "测试集", Overview: "", AirDate: &airDate, CreatedAt: now, UpdatedAt: now,
		}
		if err := db.DB.Create(&row).Error; err != nil {
			t.Fatalf("create episode: %v", err)
		}
	}
	service.CloudTransfer = func(ctx context.Context, accountID int64, shareURL, accessCode, targetPath string) (map[string]any, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	}

	run, err := service.TriggerInspection(ctx, "manual", &Identity{
		MetadataSource: "tmdb", ExternalID: "cancel-test", MediaType: "tv",
	})
	if err != nil {
		t.Fatalf("trigger: %v", err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		var task store.InspectionTask
		if err := db.DB.Where("run_id = ?", run.ID).First(&task).Error; err == nil && task.Status == "running" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("inspection task did not start")
		}
		time.Sleep(50 * time.Millisecond)
	}
	if _, err := service.CancelTask(ctx, "inspection", run.ID); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	deadline = time.Now().Add(5 * time.Second)
	for {
		var updated store.InspectionRun
		if err := db.DB.First(&updated, run.ID).Error; err == nil && updated.Status == "cancelled" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("inspection run was not cancelled")
		}
		time.Sleep(50 * time.Millisecond)
	}
	var pending int64
	if err := db.DB.Model(&store.InspectionTask{}).
		Where("run_id = ? AND status IN ?", run.ID, []string{"queued", "running", "retry_wait"}).
		Count(&pending).Error; err != nil {
		t.Fatalf("count pending: %v", err)
	}
	if pending != 0 {
		t.Fatalf("pending tasks remain after cancel: %d", pending)
	}
}
