package domain

import (
	"context"
	"slices"
	"testing"

	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
)

func TestOfflineFilesSelectMissingEpisodesAndSubtitles(t *testing.T) {
	env := newImportTestEnv(t)
	item := store.OfflineItem{Mode: "subscription", AccountID: env.account, MediaType: "tv", SeasonNumber: 2, Episodes: "[5,6]"}
	files := []offline.File{
		{ID: "5", Name: "Show.S02E05.mkv", Size: 200},
		{ID: "6", Name: "Show.S02E06.mkv", Size: 200},
		{ID: "zh", Name: "Show.S02E05.chs.ass"},
		{ID: "other", Name: "Show.S01E05.chs.ass"},
		{ID: "otherSeason", Name: "S01/Show.E06.mkv", Size: 500},
		{ID: "sample", Name: "Show.S02E06.sample.mkv", Size: 800},
		{ID: "7", Name: "Show.S02E07.mkv"},
		{ID: "en", Name: "Show.S02E06.eng.srt"},
	}
	ids, err := env.service.SelectOfflineFiles(context.Background(), item, files)
	slices.Sort(ids)
	if err != nil || !slices.Equal(ids, []string{"5", "6", "zh"}) {
		t.Fatalf("selected %v, err %v", ids, err)
	}
}

func newOfflineFilesEnv(t *testing.T, mode string) (*importTestEnv, store.OfflineItem) {
	t.Helper()
	env := newImportTestEnv(t)
	batch := store.OfflineBatch{AccountID: env.account, RequestID: "testing", Mode: mode}
	if err := env.db.DB.Create(&batch).Error; err != nil {
		t.Fatal(err)
	}
	item := store.OfflineItem{BatchID: batch.ID, AccountID: env.account, Mode: mode, Status: "verifying", RemoteStatus: "completed", RemoteCreated: true, TargetPath: "/target", StagingPath: "/.drivevision/staging-offline-1"}
	if err := env.db.DB.Create(&item).Error; err != nil {
		t.Fatal(err)
	}
	env.cloud.addFolder("private", "", ".drivevision")
	env.cloud.addFolder("stage", "private", "staging-offline-1")
	env.cloud.addFolder("target", "", "target")
	return env, item
}

func TestOfflineFilesDownloadRequiresVisibleIdentityAndRecoversLostMove(t *testing.T) {
	ctx := context.Background()
	env, item := newOfflineFilesEnv(t, "download")
	if out, err := env.service.FinalizeOffline(ctx, item); err == nil || out.Registered {
		t.Fatalf("empty result: %+v %v", out, err)
	}
	env.cloud.addFile("new", "stage", "data.zip", 123)
	env.service.CloudMove = func(ctx context.Context, account int64, ids []string, dir string) error {
		if err := env.cloud.move(ctx, ids, dir); err != nil {
			return err
		}
		env.cloud.files["new"].ParentID = "hidden"
		env.cloud.addFile("unrelated", "target", "data.zip", 123)
		return context.DeadlineExceeded
	}
	if out, err := env.service.FinalizeOffline(ctx, item); err == nil || out.Registered {
		t.Fatalf("lost move: %+v %v", out, err)
	}
	if out, err := env.service.FinalizeOffline(ctx, item); err == nil || out.Registered {
		t.Fatalf("unrelated target: %+v %v", out, err)
	}
	env.cloud.files["unrelated"].ParentID = "root"
	env.cloud.files["new"].ParentID = "target"
	out, err := env.service.FinalizeOffline(ctx, item)
	if err != nil || out.Status != "completed" || out.Registered || env.cloud.moveCount() != 1 || env.cloud.pathOf("new") != "/target/data.zip" {
		t.Fatalf("recovery: %+v %v", out, err)
	}
	if library, err := env.service.ListLibrary(ctx, "", 10); err != nil || len(library) != 0 {
		t.Fatalf("download-only library: %+v %v", library, err)
	}
}

func newOfflineSeries(t *testing.T) (*importTestEnv, store.OfflineItem, Identity) {
	t.Helper()
	env, item := newOfflineFilesEnv(t, "subscription")
	item.MetadataSource, item.MediaType, item.ExternalID = "tmdb", "tv", "123"
	item.SeasonNumber, item.Episodes, item.InspectionID = 2, "[5,6]", 1
	media := store.MediaItem{MetadataSource: "tmdb", MediaType: "tv", ExternalID: "123", Title: "Show", Year: intPtr(2020)}
	if err := env.db.DB.Create(&media).Error; err != nil {
		t.Fatal(err)
	}
	for _, n := range []int{5, 6} {
		ep := store.Episode{MetadataSource: "tmdb", ExternalID: "123", MediaItemID: &media.ID, SeasonNumber: 2, EpisodeNumber: n, AirDate: stringPtr("2020-01-01")}
		if err := env.db.DB.Create(&ep).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := env.db.DB.Save(&item).Error; err != nil {
		t.Fatal(err)
	}
	return env, item, Identity{MetadataSource: "tmdb", MediaType: "tv", ExternalID: "123"}
}

func TestOfflineFilesOnlyVerifiedEpisodesEnterLibrary(t *testing.T) {
	ctx := context.Background()
	env, item, identity := newOfflineSeries(t)
	if _, err := env.service.SaveSettings(ctx, map[string]any{"strmEnabled": true, "strmRoot": t.TempDir()}); err != nil {
		t.Fatal(err)
	}
	env.cloud.addFile("five", "stage", "original.S02E05.mkv", 300)
	env.cloud.addFile("six", "stage", "original.S02E06.mkv", 310)
	env.cloud.addFile("sample", "stage", "original.S02E05.sample.mkv", 500)
	env.cloud.addFile("wrong", "stage", "original.S03E06.mkv", 500)
	env.cloud.addFile("zh", "stage", "original.S02E05.chs.ass", 20)
	move := env.service.CloudMove
	env.service.CloudMove = func(ctx context.Context, account int64, ids []string, dir string) error {
		if err := move(ctx, account, ids, dir); err != nil {
			return err
		}
		if slices.Contains(ids, "six") {
			env.cloud.files["six"].ParentID = "hidden"
		}
		return nil
	}
	if out, err := env.service.FinalizeOffline(ctx, item); err == nil || out.Registered {
		t.Fatalf("partial: %+v %v", out, err)
	}
	view, err := env.service.LibraryItem(ctx, identity)
	if err != nil || view.FileCount != 1 || view.Files[0].RemoteFileID != "five" || view.Files[0].StrmState != "unsupported" {
		t.Fatalf("visible files: %+v %v", view, err)
	}
	catalog, err := env.service.CatalogEntry(ctx, identity)
	if err != nil || len(catalog.Seasons) != 1 || catalog.Seasons[0].CoveredEpisodes != 1 {
		t.Fatalf("partial coverage: %+v %v", catalog, err)
	}
	env.cloud.files["six"].ParentID = "target"
	for range 2 {
		out, err := env.service.FinalizeOffline(ctx, item)
		if err != nil || out.Status != "completed" || !out.Registered {
			t.Fatalf("recovery: %+v %v", out, err)
		}
	}
	view, err = env.service.LibraryItem(ctx, identity)
	if err != nil || view.FileCount != 2 || view.Files[1].EpisodeNumber != 6 || view.Files[1].StrmState != "unsupported" {
		t.Fatalf("recovered files: %+v %v", view, err)
	}
	if env.cloud.moveCount() != 3 || env.cloud.pathOf("five") != "/target/Show.2020.S02E05.mkv" || env.cloud.pathOf("zh") != "/target/Show.2020.S02E05.zh-CN.ass" {
		t.Fatalf("target: %v moves %d", env.cloud.namesIn("target"), env.cloud.moveCount())
	}
}

func seedOfflineShowMetadata(env *importTestEnv) {
	env.metadata.details["tv:777"] = &MetadataDetail{
		MetadataSummary: MetadataSummary{Source: "tmdb", ExternalID: "777", MediaType: "tv", Title: "Show", OriginalTitle: "Show", Year: intPtr(2020)},
		NumberOfSeasons: 2,
	}
	env.metadata.seasons["777:2"] = []MetadataEpisode{
		{SeasonNumber: 2, EpisodeNumber: 5},
		{SeasonNumber: 2, EpisodeNumber: 6},
	}
}

func TestOfflineLibraryRematchIdentifiesPendingFile(t *testing.T) {
	ctx := context.Background()
	env, item := newOfflineFilesEnv(t, "library")
	env.cloud.addFile("five", "stage", "Show.S02E05.mkv", 300)
	if out, err := env.service.FinalizeOffline(ctx, item); err != nil || out.Status != "pending" {
		t.Fatalf("expected pending without candidates: %+v %v", out, err)
	}
	var file store.OfflineFile
	if err := env.db.DB.Where("item_id = ?", item.ID).First(&file).Error; err != nil {
		t.Fatal(err)
	}
	if file.State != "pending" {
		t.Fatalf("expected pending file, got %+v", file)
	}

	seedOfflineShowMetadata(env)
	env.metadata.search = func(query string) []MetadataSummary {
		if normalizeForMatch(query) != "show" {
			return nil
		}
		return []MetadataSummary{{
			Source: "tmdb", ExternalID: "777", MediaType: "tv",
			Title: "Show", OriginalTitle: "Show", Year: intPtr(2020),
		}}
	}
	if err := env.service.DecideOfflineFiles(ctx, item.BatchID, []OfflineFileDecision{{FileID: file.ID, Action: "rematch"}}); err != nil {
		t.Fatal(err)
	}
	if err := env.db.DB.First(&file, file.ID).Error; err != nil || file.State != "matched" || file.ExternalID != "777" || file.EpisodeNumber != 5 {
		t.Fatalf("after rematch: %+v %v", file, err)
	}
	out, err := env.service.FinalizeOffline(ctx, item)
	if err != nil || out.Status != "completed" || !out.Registered {
		t.Fatalf("after rematch finalize: %+v %v", out, err)
	}
}

func TestOfflineLibraryReusesRecognizedWorkInBatch(t *testing.T) {
	ctx := context.Background()
	env, item := newOfflineFilesEnv(t, "library")
	env.cloud.addFile("five", "stage", "Show.S02E05.mkv", 300)
	env.cloud.addFile("six", "stage", "Show.S02E06.mkv", 310)
	seedOfflineShowMetadata(env)
	searches := 0
	env.metadata.search = func(query string) []MetadataSummary {
		searches++
		return []MetadataSummary{{
			Source: "tmdb", ExternalID: "777", MediaType: "tv",
			Title: "Show", OriginalTitle: "Show", Year: intPtr(2020),
		}}
	}
	out, err := env.service.FinalizeOffline(ctx, item)
	if err != nil || out.Status != "completed" || !out.Registered {
		t.Fatalf("finalize: %+v %v", out, err)
	}
	if searches != 1 {
		t.Fatalf("expected one recognition for the work, got %d searches", searches)
	}
	var files []store.OfflineFile
	if err := env.db.DB.Where("item_id = ?", item.ID).Order("name").Find(&files).Error; err != nil || len(files) != 2 {
		t.Fatalf("offline files: %+v %v", files, err)
	}
	for _, file := range files {
		if file.State != "completed" || file.ExternalID != "777" {
			t.Fatalf("expected reused identity, got %+v", file)
		}
	}
}
