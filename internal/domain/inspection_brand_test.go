package domain

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

func seedInspectionSubscriptionAndTask(t *testing.T, db *store.Store) (store.Subscription, store.InspectionTask) {
	t.Helper()
	now := time.Now().UTC()
	subscriber := "admin"
	subscription := store.Subscription{
		MetadataSource: "test", ExternalID: "tmdb:movie:102382", MediaType: "movie",
		SeasonNumber: 0, Title: "超凡蜘蛛侠2", Status: "active", CompletionMode: "automatic",
		SubscriberSource: "system", SubscriberName: &subscriber, CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&subscription).Error; err != nil {
		t.Fatalf("create subscription: %v", err)
	}
	task := store.InspectionTask{
		RunID: 1, SubscriptionID: subscription.ID, Status: "queued", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&task).Error; err != nil {
		t.Fatalf("create inspection task: %v", err)
	}
	return subscription, task
}

func TestInspectionBrandPlansGroupAccountsByGlobalDriveOrder(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, db, "pan115", true)
	seedInspectionCloudPlugin(t, db, "quark", true)
	panAccount := seedInspectionCloudAccount(t, db, "pan115", "connected")
	quarkFirst := seedInspectionCloudAccount(t, db, "quark", "connected")
	quarkSecond := seedInspectionCloudAccount(t, db, "quark", "connected")
	if _, err := service.SaveGlobalDriveOrder(ctx,
		[]string{"quark", "pan115"},
		[]string{
			fmt.Sprintf("%d", quarkSecond.ID),
			fmt.Sprintf("%d", panAccount.ID),
			fmt.Sprintf("%d", quarkFirst.ID),
		},
	); err != nil {
		t.Fatalf("save drive order: %v", err)
	}

	plans, err := service.inspectionBrandPlans(ctx, store.Subscription{})
	if err != nil {
		t.Fatalf("brand plans: %v", err)
	}
	if len(plans) != 2 || plans[0].CloudClientID != "quark" || plans[1].CloudClientID != "pan115" {
		t.Fatalf("unexpected brand order: %+v", plans)
	}
	if len(plans[0].Accounts) != 2 ||
		plans[0].Accounts[0].ID != quarkSecond.ID ||
		plans[0].Accounts[1].ID != quarkFirst.ID {
		t.Fatalf("unexpected quark account order: %+v", plans[0].Accounts)
	}
	if len(plans[1].Accounts) != 1 || plans[1].Accounts[0].ID != panAccount.ID {
		t.Fatalf("unexpected pan115 accounts: %+v", plans[1].Accounts)
	}
}

func TestInspectionBrandPlansUseOnlyTargetAccountWhenSelected(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, db, "pan115", true)
	seedInspectionCloudPlugin(t, db, "quark", true)
	panAccount := seedInspectionCloudAccount(t, db, "pan115", "connected")
	seedInspectionCloudAccount(t, db, "quark", "connected")
	if _, err := service.SaveGlobalDriveOrder(ctx, []string{"quark", "pan115"}, nil); err != nil {
		t.Fatalf("save drive order: %v", err)
	}

	plans, err := service.inspectionBrandPlans(ctx, store.Subscription{TargetCloudAccountID: &panAccount.ID})
	if err != nil {
		t.Fatalf("brand plans: %v", err)
	}
	if len(plans) != 1 || plans[0].CloudClientID != "pan115" || len(plans[0].Accounts) != 1 || plans[0].Accounts[0].ID != panAccount.ID {
		t.Fatalf("target plan should contain only the selected account: %+v", plans)
	}
}

func TestDeferredShareAfterFailedTransfer(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, db, "quark", true)
	account := seedInspectionCloudAccount(t, db, "quark", "connected")
	subscription, task := seedInspectionSubscriptionAndTask(t, db)
	var events []string
	ref := &DeferredResource{PluginID: "re0", Site: "https://re0.me", ID: "example", TMDBID: 102382, MediaType: "movie", Points: 5}
	ref.Resolve = func(context.Context) ([]string, error) {
		events = append(events, "unlock")
		return []string{"https://pan.quark.cn/s/second?pwd=1234"}, nil
	}
	ref.Report = func(_ context.Context, ok bool) {
		if !ok {
			t.Error("transfer should succeed")
		}
		events = append(events, "report")
	}
	service.ResourceSearch = func(context.Context, ResourceSearchRequest) (ResourceSearchResponse, error) {
		return ResourceSearchResponse{AvailableSources: 2, Candidates: []ResourceSearchCandidate{
			{CloudClientID: "quark", Type: "share", Title: "超凡蜘蛛侠2 2014", Deferred: ref},
			{CloudClientID: "quark", Title: "超凡蜘蛛侠2 2014", ShareURL: "https://pan.quark.cn/s/free"},
		}}, nil
	}
	service.CloudTransfer = func(_ context.Context, _ int64, link, code, target string) (map[string]any, error) {
		if link == "https://pan.quark.cn/s/free" {
			events = append(events, "free")
			return nil, NewError("SHARE_INVALID", "分享失效")
		}
		if link != "https://pan.quark.cn/s/second" || code != "1234" {
			t.Fatal("wrong resolved link")
		}
		events = append(events, "transfer")
		return map[string]any{"files": []any{map[string]any{"name": "超凡蜘蛛侠2.2014.mkv", "fid": "file-1", "isDirectory": false, "size": float64(1024)}}}, nil
	}
	settings, err := service.GetSettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	settings.ModelConfigs = nil
	plan := inspectionBrandPlan{CloudClientID: "quark", Accounts: []store.CloudAccount{account}}
	titles := []string{subscription.Title}
	service.processInspectionBrand(ctx, task, subscription, settings, plan, titles, titles, 0, nil)
	if fmt.Sprint(events) != "[free unlock transfer report]" {
		t.Fatalf("sequence %v", events)
	}
}

func TestInspectionFallsBackToNextBrandWhenFirstBrandHasNoCandidates(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, db, "pan115", true)
	seedInspectionCloudPlugin(t, db, "quark", true)
	seedInspectionCloudAccount(t, db, "pan115", "connected")
	quarkAccount := seedInspectionCloudAccount(t, db, "quark", "connected")
	if _, err := service.SaveGlobalDriveOrder(ctx, []string{"pan115", "quark"}, nil); err != nil {
		t.Fatalf("save drive order: %v", err)
	}
	_, task := seedInspectionSubscriptionAndTask(t, db)

	var requested []ResourceSearchRequest
	service.ResourceSearch = func(_ context.Context, request ResourceSearchRequest) (ResourceSearchResponse, error) {
		requested = append(requested, request)
		if len(request.CloudClientIDs) != 1 {
			t.Errorf("search request must target exactly one brand, got %v", request.CloudClientIDs)
		}
		if len(request.CloudClientIDs) == 1 && request.CloudClientIDs[0] == "quark" {
			return ResourceSearchResponse{
				AvailableSources: 1,
				Candidates: []ResourceSearchCandidate{{
					CloudClientID: "quark", ShareURL: "https://pan.quark.cn/s/abc123",
					Title: "超凡蜘蛛侠2 2014 1080p",
				}},
			}, nil
		}
		return ResourceSearchResponse{AvailableSources: 1}, nil
	}
	var transferred []int64
	service.CloudTransfer = func(_ context.Context, accountID int64, shareURL, accessCode, targetPath string) (map[string]any, error) {
		transferred = append(transferred, accountID)
		return map[string]any{"files": []any{map[string]any{
			"name": "超凡蜘蛛侠2.2014.mkv", "fid": "quark-file-1", "isDirectory": false, "size": float64(1024),
		}}}, nil
	}

	service.processInspectionTask(ctx, task)

	var reloaded store.InspectionTask
	if err := db.DB.First(&reloaded, task.ID).Error; err != nil {
		t.Fatalf("reload task: %v", err)
	}
	if reloaded.Status != "succeeded" {
		t.Fatalf("task status = %s, want succeeded", reloaded.Status)
	}
	if len(transferred) != 1 || transferred[0] != quarkAccount.ID {
		t.Fatalf("transferred accounts = %v, want [%d]", transferred, quarkAccount.ID)
	}
	firstBrand := ""
	if len(requested) > 0 && len(requested[0].CloudClientIDs) == 1 {
		firstBrand = requested[0].CloudClientIDs[0]
	}
	if firstBrand != "pan115" {
		t.Fatalf("first searched brand = %q, want pan115", firstBrand)
	}
	foundQuark := false
	for _, request := range requested {
		if len(request.CloudClientIDs) == 1 && request.CloudClientIDs[0] == "quark" {
			foundQuark = true
		}
	}
	if !foundQuark {
		t.Fatalf("quark was never searched: %+v", requested)
	}
}

func TestInspectionUsesNextAccountWhenCurrentAccountFails(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, db, "quark", true)
	first := seedInspectionCloudAccount(t, db, "quark", "connected")
	second := seedInspectionCloudAccount(t, db, "quark", "connected")
	if _, err := service.SaveGlobalDriveOrder(ctx, []string{"quark"}, []string{
		fmt.Sprintf("%d", first.ID), fmt.Sprintf("%d", second.ID),
	}); err != nil {
		t.Fatalf("save drive order: %v", err)
	}
	_, task := seedInspectionSubscriptionAndTask(t, db)

	service.ResourceSearch = func(_ context.Context, request ResourceSearchRequest) (ResourceSearchResponse, error) {
		return ResourceSearchResponse{
			AvailableSources: 1,
			Candidates: []ResourceSearchCandidate{{
				CloudClientID: "quark", ShareURL: "https://pan.quark.cn/s/abc123",
				Title: "超凡蜘蛛侠2 2014 1080p",
			}},
		}, nil
	}
	var transferred []int64
	service.CloudTransfer = func(_ context.Context, accountID int64, shareURL, accessCode, targetPath string) (map[string]any, error) {
		transferred = append(transferred, accountID)
		if accountID == first.ID {
			return nil, NewError("CLOUD_CLIENT_AUTH_EXPIRED", "夸克登录已失效，请重新登录。")
		}
		return map[string]any{"files": []any{map[string]any{
			"name": "超凡蜘蛛侠2.2014.mkv", "fid": "quark-file-2", "isDirectory": false, "size": float64(1024),
		}}}, nil
	}

	service.processInspectionTask(ctx, task)

	var reloaded store.InspectionTask
	if err := db.DB.First(&reloaded, task.ID).Error; err != nil {
		t.Fatalf("reload task: %v", err)
	}
	if reloaded.Status != "succeeded" {
		t.Fatalf("task status = %s, want succeeded", reloaded.Status)
	}
	if len(transferred) != 2 || transferred[0] != first.ID || transferred[1] != second.ID {
		t.Fatalf("transferred accounts = %v, want [%d %d]", transferred, first.ID, second.ID)
	}
	var file store.CloudFile
	if err := db.DB.Where("remote_file_id = ?", "quark-file-2").First(&file).Error; err != nil {
		t.Fatalf("load recorded file: %v", err)
	}
	if file.CloudAccountID != second.ID {
		t.Fatalf("recorded account = %d, want %d", file.CloudAccountID, second.ID)
	}
	var transfers []store.TransferTask
	if err := db.DB.Where("inspection_task_id = ?", task.ID).Order("id").Find(&transfers).Error; err != nil {
		t.Fatalf("load transfer tasks: %v", err)
	}
	if len(transfers) != 2 || transfers[0].Status != "failed" || transfers[1].Status != "succeeded" {
		t.Fatalf("unexpected transfer task lifecycle: %+v", transfers)
	}
}

func TestInspectionDoesNotSwitchBrandWhenTargetAccountHasNoCandidates(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, db, "pan115", true)
	seedInspectionCloudPlugin(t, db, "quark", true)
	panAccount := seedInspectionCloudAccount(t, db, "pan115", "connected")
	seedInspectionCloudAccount(t, db, "quark", "connected")
	if _, err := service.SaveGlobalDriveOrder(ctx, []string{"pan115", "quark"}, nil); err != nil {
		t.Fatalf("save drive order: %v", err)
	}
	subscription, task := seedInspectionSubscriptionAndTask(t, db)
	if err := db.DB.Model(&subscription).Update("target_cloud_account_id", panAccount.ID).Error; err != nil {
		t.Fatalf("set target account: %v", err)
	}

	var requested []ResourceSearchRequest
	service.ResourceSearch = func(_ context.Context, request ResourceSearchRequest) (ResourceSearchResponse, error) {
		requested = append(requested, request)
		return ResourceSearchResponse{
			AvailableSources: 1,
			Candidates: []ResourceSearchCandidate{{
				CloudClientID: "quark", ShareURL: "https://pan.quark.cn/s/abc123",
				Title: "超凡蜘蛛侠2 2014 1080p",
			}},
		}, nil
	}
	service.CloudTransfer = func(context.Context, int64, string, string, string) (map[string]any, error) {
		t.Fatal("transfer must not run when target account brand has no candidates")
		return nil, nil
	}

	service.processInspectionTask(ctx, task)

	var reloaded store.InspectionTask
	if err := db.DB.First(&reloaded, task.ID).Error; err != nil {
		t.Fatalf("reload task: %v", err)
	}
	if reloaded.Status != "failed" {
		t.Fatalf("task status = %s, want failed", reloaded.Status)
	}
	for _, request := range requested {
		if len(request.CloudClientIDs) != 1 || request.CloudClientIDs[0] != "pan115" {
			t.Fatalf("target account inspection searched unexpected brand: %v", request.CloudClientIDs)
		}
	}
}
