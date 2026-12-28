package domain

import (
	"context"
	"path"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
)

type fakeOffline struct {
	mu         sync.Mutex
	next       int
	status     string
	failCancel bool
	actions    []string
	removed    []string
	stageFile  string
}

func (f *fakeOffline) capabilities(context.Context, string) offline.Capabilities {
	return offline.Capabilities{Protocols: []string{"ed2k", "magnet"}, Progress: true, Cancel: true, RemoveTask: true}
}

func (f *fakeOffline) call(_ context.Context, _ int64, action string, req offline.Request) (offline.Result, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.actions = append(f.actions, action)
	switch action {
	case "create":
		f.next++
		return offline.Result{RemoteID: "remote-" + string(rune('0'+f.next)), Status: "downloading"}, nil
	case "status":
		status := f.status
		if status == "" {
			status = "downloading"
		}
		return offline.Result{RemoteID: req.RemoteID, Status: status}, nil
	case "cancel":
		if f.failCancel {
			return offline.Result{RemoteID: req.RemoteID, Status: "unknown"}, nil
		}
		return offline.Result{RemoteID: req.RemoteID, Status: "cancelled"}, nil
	case "remove":
		f.removed = append(f.removed, req.RemoteID)
		return offline.Result{RemoteID: req.RemoteID, Status: "removed"}, nil
	default:
		return offline.Result{}, nil
	}
}

func newOfflineFlowEnv(t *testing.T) (*importTestEnv, *fakeOffline) {
	t.Helper()
	env := newImportTestEnv(t)
	fake := &fakeOffline{status: "downloading", stageFile: "Show.S02E05.mkv"}
	env.service.CloudOfflineCapabilities = fake.capabilities
	env.service.CloudOffline = fake.call
	env.service.CloudList = func(ctx context.Context, accountID int64, parentID string) ([]CloudEntry, error) {
		return env.cloudFor(accountID).list(ctx, parentID)
	}
	env.metadata.details["tv:123"] = &MetadataDetail{
		MetadataSummary: MetadataSummary{Source: "tmdb", ExternalID: "123", MediaType: "tv", Title: "Show", OriginalTitle: "Show", Year: intPtr(2020)},
		NumberOfSeasons: 2,
	}
	env.metadata.seasons["123:2"] = []MetadataEpisode{{SeasonNumber: 2, EpisodeNumber: 5, AirDate: stringPtr("2020-01-01")}}
	return env, fake
}

func addOfflineStageFile(c *fakeCloud, folder, fileID, name string, size int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	parent := c.ensurePathLocked(folder)
	c.files[fileID] = &fakeCloudNode{ID: fileID, ParentID: parent, Name: name, Size: size}
}

func makeOfflineDue(t *testing.T, db *store.Store, itemID int64) {
	t.Helper()
	now := time.Now().UTC().Add(-time.Second)
	if err := db.DB.Model(&store.OfflineItem{}).Where("id = ?", itemID).Updates(map[string]any{"next_attempt_at": now, "lease_until": nil}).Error; err != nil {
		t.Fatal(err)
	}
}

func TestOfflineWorkerSubmitsPollsAndRegistersOnlyVerifiedFile(t *testing.T) {
	env, fake := newOfflineFlowEnv(t)
	ctx := context.Background()
	original := fake.call
	env.service.CloudOffline = func(callCtx context.Context, account int64, action string, req offline.Request) (offline.Result, error) {
		result, err := original(callCtx, account, action, req)
		if action == "create" {
			addOfflineStageFile(env.cloud, req.TargetPath, "remote-file-1", fake.stageFile, 300)
		}
		return result, err
	}
	fake.status = "downloading"
	id, err := env.service.SubmitOffline(ctx, OfflineSubmitInput{
		RequestID: "flow-1", Mode: "library", AccountID: env.account,
		Items: []OfflineInputItem{{
			URL:  "ed2k://|file|Show.S02E05.mkv|300|0123456789abcdef0123456789abcdef|/",
			Name: "Show.S02E05.mkv", MediaType: "tv", ExternalID: "123", SeasonNumber: 2, EpisodeNumber: 5,
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := env.service.RunOfflineOnce(ctx); err != nil {
		t.Fatal(err)
	}
	var item store.OfflineItem
	if err := env.db.DB.Where("batch_id = ?", id).First(&item).Error; err != nil || item.Status != "downloading" || item.RemoteID != "remote-1" {
		t.Fatalf("after create: %+v %v", item, err)
	}
	fake.status = "completed"
	makeOfflineDue(t, env.db, item.ID)
	if err := env.service.RunOfflineOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if err := env.db.DB.First(&item, item.ID).Error; err != nil || item.Status != "verifying" {
		t.Fatalf("after completion: %+v %v", item, err)
	}
	makeOfflineDue(t, env.db, item.ID)
	if err := env.service.RunOfflineOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if err := env.db.DB.First(&item, item.ID).Error; err != nil || item.Status != "completed" || !item.RemoteCreated {
		t.Fatalf("after verify: %+v %v", item, err)
	}
	library, err := env.service.LibraryItem(ctx, Identity{MetadataSource: "tmdb", MediaType: "tv", ExternalID: "123"})
	if err != nil || library == nil || library.FileCount != 1 || len(library.Files) != 1 || library.Files[0].EpisodeNumber != 5 {
		t.Fatalf("library: %+v %v", library, err)
	}
	if env.cloud.node("remote-file-1") == nil {
		t.Fatal("verified target file disappeared")
	}
	if path.Base(env.cloud.node("remote-file-1").Name) != "Show 2020 S02E05.mkv" && !strings.Contains(env.cloud.node("remote-file-1").Name, "S02E05") {
		t.Fatalf("unexpected final name: %s", env.cloud.node("remote-file-1").Name)
	}
}

func TestOfflineDuplicateModesSkipKeepAndConfirmedReplace(t *testing.T) {
	env, fake := newOfflineFlowEnv(t)
	ctx := context.Background()
	original := fake.call
	env.service.CloudOffline = func(callCtx context.Context, account int64, action string, req offline.Request) (offline.Result, error) {
		result, err := original(callCtx, account, action, req)
		if action == "create" {
			addOfflineStageFile(env.cloud, req.TargetPath, "new-file-"+result.RemoteID, "Show.S02E05.mkv", 300)
		}
		return result, err
	}
	// Seed an existing library version for season 2 episode 5.
	env.metadata.details["tv:123"] = &MetadataDetail{MetadataSummary: MetadataSummary{Source: "tmdb", ExternalID: "123", MediaType: "tv", Title: "Show", OriginalTitle: "Show", Year: intPtr(2020)}, NumberOfSeasons: 2}
	media := store.MediaItem{MetadataSource: "tmdb", MediaType: "tv", ExternalID: "123", Title: "Show", Status: "in_library"}
	if err := env.db.DB.Create(&media).Error; err != nil {
		t.Fatal(err)
	}
	size := int64(100)
	if err := env.db.DB.Create(&store.CloudFile{
		CloudAccountID: env.account, RemoteFileID: "old", RemotePath: "/old/Show.S02E05.mkv",
		MediaItemID: media.ID, SeasonNumber: 2, EpisodeNumber: 5, Size: &size, State: "present", StrmState: "pending",
	}).Error; err != nil {
		t.Fatal(err)
	}
	url := "ed2k://|file|Show.S02E05.mkv|300|0123456789abcdef0123456789abcdef|/"
	input := OfflineSubmitInput{
		RequestID: "dup", Mode: "library", Duplicate: "replace", AccountID: env.account,
		Items: []OfflineInputItem{{URL: url, Name: "Show.S02E05.mkv", MediaType: "tv", ExternalID: "123", SeasonNumber: 2, EpisodeNumber: 5}},
	}
	id, err := env.service.SubmitOffline(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	var item store.OfflineItem
	if err := env.db.DB.Where("batch_id = ?", id).First(&item).Error; err != nil {
		t.Fatal(err)
	}
	fake.status = "completed"
	for range 4 {
		if err := env.service.RunOfflineOnce(ctx); err != nil {
			t.Fatal(err)
		}
		if err := env.db.DB.First(&item, item.ID).Error; err != nil {
			t.Fatal(err)
		}
		if item.Status == "pending" || item.Status == "completed" {
			break
		}
		makeOfflineDue(t, env.db, item.ID)
	}
	if err := env.db.DB.First(&item, item.ID).Error; err != nil || item.Status != "pending" {
		t.Fatalf("replace should wait for confirmation: %+v %v", item, err)
	}
	var file store.OfflineFile
	if err := env.db.DB.Where("item_id = ?", item.ID).First(&file).Error; err != nil {
		t.Fatal(err)
	}
	details, err := env.service.OfflinePendingDetails(ctx, item, file)
	if err != nil || details.Reason != "replace" || details.ConfirmToken == "" || len(details.Replacements) == 0 {
		t.Fatalf("pending details: %+v %v", details, err)
	}
	if err := env.service.DecideOfflineFiles(ctx, id, []OfflineFileDecision{{FileID: file.ID, Action: "replace", ConfirmToken: "wrong"}}); err == nil {
		t.Fatal("invalid replacement confirmation accepted")
	}
	if err := env.service.DecideOfflineFiles(ctx, id, []OfflineFileDecision{{FileID: file.ID, Action: "replace", ConfirmToken: details.ConfirmToken}}); err != nil {
		t.Fatal(err)
	}
	for range 3 {
		if err := env.service.RunOfflineOnce(ctx); err != nil {
			t.Fatal(err)
		}
		if err := env.db.DB.First(&item, item.ID).Error; err != nil {
			t.Fatal(err)
		}
		if item.Status == "completed" {
			break
		}
		makeOfflineDue(t, env.db, item.ID)
	}
	if err := env.db.DB.First(&item, item.ID).Error; err != nil || item.Status != "completed" {
		t.Fatalf("after confirmed replacement: %+v %v", item, err)
	}
	if env.cloud.node("old") != nil {
		t.Fatal("confirmed old version was not deleted")
	}
}

func TestOfflineCancelWaitsForRemoteStopBeforeCleaningStaging(t *testing.T) {
	env, fake := newOfflineFlowEnv(t)
	ctx := context.Background()
	original := fake.call
	var stagePath string
	env.service.CloudOffline = func(callCtx context.Context, account int64, action string, req offline.Request) (offline.Result, error) {
		result, err := original(callCtx, account, action, req)
		if action == "create" {
			stagePath = req.TargetPath
			addOfflineStageFile(env.cloud, req.TargetPath, "cancel-file", "Show.S02E05.mkv", 300)
		}
		return result, err
	}
	id, err := env.service.SubmitOffline(ctx, OfflineSubmitInput{
		RequestID: "cancel", Mode: "download", AccountID: env.account, TargetPath: "/Downloads",
		Items: []OfflineInputItem{{URL: "ed2k://|file|Show.S02E05.mkv|300|0123456789abcdef0123456789abcdef|/", Name: "Show.S02E05.mkv"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := env.service.RunOfflineOnce(ctx); err != nil {
		t.Fatal(err)
	}
	var item store.OfflineItem
	if err := env.db.DB.Where("batch_id = ?", id).First(&item).Error; err != nil || item.Status != "downloading" {
		t.Fatalf("create: %+v %v", item, err)
	}
	fake.failCancel = true
	if err := env.service.CancelOffline(ctx, id, []int64{item.ID}); err != nil {
		t.Fatal(err)
	}
	makeOfflineDue(t, env.db, item.ID)
	if err := env.service.RunOfflineOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if err := env.db.DB.First(&item, item.ID).Error; err != nil || item.Status != "unconfirmed" {
		t.Fatalf("unknown cancellation must wait: %+v %v", item, err)
	}
	if env.cloud.node("cancel-file") == nil {
		t.Fatal("staging file removed before remote stop confirmed")
	}
	fake.failCancel = false
	fake.status = "cancelled"
	makeOfflineDue(t, env.db, item.ID)
	if err := env.service.RunOfflineOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if err := env.db.DB.First(&item, item.ID).Error; err != nil || item.Status != "cancelled" {
		t.Fatalf("confirmed cancellation: %+v %v", item, err)
	}
	if strings.TrimSpace(stagePath) == "" {
		t.Fatal("missing staging path")
	}
}
