package domain

import (
	"context"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

func TestInspectionSubmitsOfflineCandidatesAndSkipsActiveTargets(t *testing.T) {
	t.Run("direct", func(t *testing.T) { checkOfflineTargets(t, false) })
	t.Run("deferred collection", func(t *testing.T) { checkOfflineTargets(t, true) })
}

func checkOfflineTargets(t *testing.T, deferred bool) {
	env := newImportTestEnv(t)
	ctx := context.Background()
	fake := &fakeOffline{status: "downloading"}
	env.service.CloudOfflineCapabilities = fake.capabilities
	env.service.CloudOffline = fake.call
	if _, err := env.service.SaveSettings(ctx, map[string]any{
		"offlineDownload": OfflineSettings{Method: "offline_only", Protocol: "auto", TimeoutHours: 24, PollSeconds: 60, Concurrency: 3, Retries: 3},
	}); err != nil {
		t.Fatal(err)
	}
	media := store.MediaItem{MetadataSource: "tmdb", MediaType: "tv", ExternalID: "900", Title: "Offline Show", Year: intPtr(2024), Status: "subscribed"}
	if err := env.db.DB.Create(&media).Error; err != nil {
		t.Fatal(err)
	}
	for _, number := range []int{1, 2} {
		if err := env.db.DB.Create(&store.Episode{
			MetadataSource: "tmdb", ExternalID: "900", MediaItemID: &media.ID,
			SeasonNumber: 1, EpisodeNumber: number, AirDate: stringPtr("2024-01-01"),
		}).Error; err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now().UTC()
	subscription := store.Subscription{
		MetadataSource: "tmdb", ExternalID: "900", MediaType: "tv", SeasonNumber: 1,
		Title: "Offline Show", Status: "active", CompletionMode: "automatic",
		CreatedAt: now, UpdatedAt: now,
	}
	if err := env.db.DB.Create(&subscription).Error; err != nil {
		t.Fatal(err)
	}
	resolutions := 0
	env.service.ResourceSearch = func(_ context.Context, request ResourceSearchRequest) (ResourceSearchResponse, error) {
		if !request.OfflineOnly {
			return ResourceSearchResponse{}, nil
		}
		if request.TMDBID != 900 {
			t.Errorf("expected TMDB ID 900, got %d", request.TMDBID)
		}
		if deferred {
			ref := &DeferredResource{PluginID: "re0", ID: "pack", Title: "Offline Show S01E01-02", Season: 1, MediaType: "tv", TMDBID: 900, Points: 5}
			ref.Resolve = func(context.Context) ([]string, error) {
				resolutions++
				return []string{"ed2k://|file|Offline.Show.S01E01.mkv|101|00000000000000000000000000000001|/", "ed2k://|file|Offline.Show.S01E02.mkv|102|00000000000000000000000000000002|/"}, nil
			}
			ref.Report = func(_ context.Context, ok bool) {
				if !ok {
					t.Error("submission failed")
				}
			}
			return ResourceSearchResponse{AvailableSources: 1, Candidates: []ResourceSearchCandidate{{Type: "ed2k", Title: ref.Title, EpisodeRange: "S01E01-02", Deferred: ref}}}, nil
		}
		return ResourceSearchResponse{
			Candidates: []ResourceSearchCandidate{
				{Type: "ed2k", URL: "ed2k://|file|Offline.Show.S01E01.mkv|101|00000000000000000000000000000001|/", Title: "Offline Show S01E01", EpisodeRange: "S01E01", Sources: []string{"pansou", "juying"}},
				{Type: "ed2k", URL: "ed2k://|file|Offline.Show.S01E02.mkv|102|00000000000000000000000000000002|/", Title: "Offline Show S01E02", EpisodeRange: "S01E02", Sources: []string{"pansou"}},
			},
			AvailableSources: 1,
		}, nil
	}
	run := store.InspectionRun{Trigger: "manual", Scope: "global", Status: "running", StartedAt: &now, CreatedAt: now, UpdatedAt: now}
	if err := env.db.DB.Create(&run).Error; err != nil {
		t.Fatal(err)
	}
	task := store.InspectionTask{RunID: run.ID, SubscriptionID: subscription.ID, Status: "queued", CreatedAt: now, UpdatedAt: now}
	if err := env.db.DB.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	env.service.processInspectionTask(ctx, task)
	if err := env.db.DB.First(&task, task.ID).Error; err != nil || task.Status != "succeeded" {
		t.Fatalf("inspection task: %+v %v", task, err)
	}
	active, err := env.service.ActiveOfflineEpisodes(ctx, "tv", "900", 1)
	if err != nil || len(active) != 2 || active[0] != 1 || active[1] != 2 {
		t.Fatalf("active episodes: %v %v", active, err)
	}
	var batches int64
	if err := env.db.DB.Model(&store.OfflineBatch{}).Count(&batches).Error; err != nil || batches == 0 {
		t.Fatalf("batches: %d %v", batches, err)
	}
	// A second inspection with both episodes already active must not submit again.
	run2 := store.InspectionRun{Trigger: "manual", Scope: "global", Status: "running", StartedAt: &now, CreatedAt: now, UpdatedAt: now}
	if err := env.db.DB.Create(&run2).Error; err != nil {
		t.Fatal(err)
	}
	task2 := store.InspectionTask{RunID: run2.ID, SubscriptionID: subscription.ID, Status: "queued", CreatedAt: now, UpdatedAt: now}
	if err := env.db.DB.Create(&task2).Error; err != nil {
		t.Fatal(err)
	}
	env.service.processInspectionTask(ctx, task2)
	if deferred && resolutions != 1 {
		t.Fatalf("expected one unlock for two episodes, got %d", resolutions)
	}
	var count int64
	_ = env.db.DB.Model(&store.OfflineBatch{}).Count(&count).Error
	if count != batches {
		t.Fatalf("duplicate submission: before=%d after=%d", batches, count)
	}
}
