package domain

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

func createMaintenanceItem(
	t *testing.T,
	env *importTestEnv,
	title, originalTitle, externalID, mediaType, directory string,
	year int,
) store.MediaItem {
	t.Helper()
	now := time.Now().UTC()
	item := store.MediaItem{
		MetadataSource: "tmdb", ExternalID: externalID, MediaType: mediaType,
		Title: title, OriginalTitle: stringPtr(originalTitle), Year: intPtr(year),
		Status: "subscribed", CustomDirectoryPath: stringPtr(directory),
		CreatedAt: now, UpdatedAt: now,
	}
	if err := env.db.DB.Create(&item).Error; err != nil {
		t.Fatalf("create media item: %v", err)
	}
	return item
}

func createMaintenanceEpisode(t *testing.T, env *importTestEnv, item store.MediaItem, season, episode int) {
	t.Helper()
	now := time.Now().UTC()
	row := store.Episode{
		MetadataSource: item.MetadataSource, ExternalID: item.ExternalID,
		MediaItemID: &item.ID, SeasonNumber: season, EpisodeNumber: episode,
		Title: "Episode", CreatedAt: now, UpdatedAt: now,
	}
	if err := env.db.DB.Create(&row).Error; err != nil {
		t.Fatalf("create episode: %v", err)
	}
}

func createMaintenanceCloudFile(
	t *testing.T,
	env *importTestEnv,
	item store.MediaItem,
	accountID int64,
	remoteID, remotePath string,
	season, episode int,
	size int64,
) store.CloudFile {
	t.Helper()
	now := time.Now().UTC()
	row := store.CloudFile{
		CloudAccountID: accountID, RemoteFileID: remoteID, RemotePath: remotePath,
		MediaItemID: item.ID, SeasonNumber: season, EpisodeNumber: episode,
		State: "present", StrmState: "pending", CreatedAt: now, UpdatedAt: now,
	}
	if size > 0 {
		row.Size = &size
	}
	if err := env.db.DB.Create(&row).Error; err != nil {
		t.Fatalf("create cloud file: %v", err)
	}
	return row
}

func waitForFakeListCall(t *testing.T, cloud *fakeCloud) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		cloud.mu.Lock()
		calls := cloud.listCalls
		cloud.mu.Unlock()
		if calls > 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("fake cloud list was not called")
}

func TestWorkFolderNameDefaultsAndFallbacks(t *testing.T) {
	year := 1998
	name := WorkFolderName(&Settings{}, "水獭小宝贝", &year, "tmdb", "4230")
	if name != "水獭小宝贝 (1998) {tmdb-4230}" {
		t.Fatalf("default folder name = %q", name)
	}
	settings := &Settings{FolderNamingParts: []NamingPart{
		{Type: "field", Value: "titleZh"},
		{Type: "separator", Value: " - "},
		{Type: "field", Value: "year"},
	}}
	if got := WorkFolderName(settings, "水獭小宝贝", &year, "tmdb", "4230"); got != "水獭小宝贝 - 1998" {
		t.Fatalf("partial folder name = %q", got)
	}
	if got := WorkFolderName(settings, "", nil, "tmdb", "4230"); got != "未命名" {
		t.Fatalf("empty folder name = %q", got)
	}
	invalid := &Settings{FolderNamingParts: []NamingPart{{Type: "field", Value: "titleZh"}}}
	if got := WorkFolderName(invalid, `A/B:C*?"<>|`, nil, "tmdb", ""); strings.ContainsAny(got, `/\:*?"<>|`) {
		t.Fatalf("unsafe folder name = %q", got)
	}
}

func TestFolderNamingSettingsValidation(t *testing.T) {
	env := newImportTestEnv(t)
	ctx := context.Background()
	invalidCases := map[string][]NamingPart{
		"unsupported field":     {{Type: "field", Value: "season"}},
		"unsupported separator": {{Type: "field", Value: "titleZh"}, {Type: "separator", Value: " - "}},
	}
	for name, parts := range invalidCases {
		if _, err := env.service.SaveSettings(ctx, map[string]any{"folderNamingParts": parts}); err == nil {
			t.Fatalf("%s should be rejected", name)
		}
	}
	valid := []NamingPart{
		{Type: "field", Value: "titleZh"},
		{Type: "separator", Value: "."},
		{Type: "field", Value: "year"},
		{Type: "separator", Value: "."},
		{Type: "field", Value: "externalId"},
	}
	if _, err := env.service.SaveSettings(ctx, map[string]any{"folderNamingParts": valid}); err != nil {
		t.Fatalf("valid folder naming rejected: %v", err)
	}
	settings, err := env.service.GetSettings(ctx)
	if err != nil {
		t.Fatalf("load settings: %v", err)
	}
	if len(settings.FolderNamingParts) != len(valid) {
		t.Fatalf("saved folder naming = %#v", settings.FolderNamingParts)
	}
	bracketed := []NamingPart{
		{Type: "field", Value: "titleZh"},
		{Type: "separator", Value: " "},
		{Type: "separator", Value: "("},
		{Type: "field", Value: "year"},
		{Type: "separator", Value: ")"},
		{Type: "separator", Value: " "},
		{Type: "separator", Value: "{"},
		{Type: "field", Value: "externalId"},
		{Type: "separator", Value: "}"},
	}
	if _, err := env.service.SaveSettings(ctx, map[string]any{"folderNamingParts": bracketed}); err != nil {
		t.Fatalf("bracket folder naming rejected: %v", err)
	}
}

func TestScanItemFindsNewAndLegacyDirectoriesAcrossAccounts(t *testing.T) {
	env := newImportTestEnv(t)
	ctx := context.Background()
	if _, err := env.service.SaveSettings(ctx, map[string]any{"libraryRoot": "/DriveVisionDev"}); err != nil {
		t.Fatalf("save settings: %v", err)
	}
	secondAccount := env.seedAccount(t, "pan115", "备用账号")
	secondCloud := newFakeCloud()
	env.setCloud(secondAccount, secondCloud)
	item := createMaintenanceItem(t, env, "水獭小宝贝", "Otter Babies", "4230", "tv", "儿童", 1998)
	for episode := 1; episode <= 3; episode++ {
		createMaintenanceEpisode(t, env, item, 1, episode)
	}
	legacyDir := "/DriveVisionDev/儿童/水獭小宝贝 (1998) tmdb-4230/Season 01"
	env.cloud.addFolder("f-root", "root", "DriveVisionDev")
	env.cloud.addFolder("f-cat", "f-root", "儿童")
	env.cloud.addFolder("f-old", "f-cat", "水獭小宝贝 (1998) tmdb-4230")
	env.cloud.addFolder("f-old-season", "f-old", "Season 01")
	env.cloud.addFile("old-e1", "f-old-season", "S01E01.mkv", 100)
	env.cloud.addFile("old-e2", "f-old-season", "S01E02.mkv", 200)
	env.cloud.addFolder("f-new", "f-cat", "水獭小宝贝.1998.tmdb-4230")
	env.cloud.addFolder("f-new-season", "f-new", "Season 01")
	env.cloud.addFile("new-e3", "f-new-season", "S01E03.mkv", 300)
	secondCloud.addFolder("s-root", "root", "DriveVisionDev")
	secondCloud.addFolder("s-cat", "s-root", "儿童")
	secondCloud.addFolder("s-new", "s-cat", "水獭小宝贝.1998.tmdb-4230")
	secondCloud.addFolder("s-season", "s-new", "Season 01")
	secondCloud.addFile("second-e1", "s-season", "S01E01.mkv", 150)
	createMaintenanceCloudFile(t, env, item, env.account, "old-e1", legacyDir+"/S01E01.mkv", 1, 1, 100)

	stats, err := env.service.scanItem(ctx, item)
	if err != nil {
		t.Fatalf("scan item: %v", err)
	}
	if stats["accountsScanned"] != 2 || stats["filesAdded"] != 3 || stats["filesFound"] != 4 {
		t.Fatalf("unexpected scan stats: %#v", stats)
	}
	var files []store.CloudFile
	if err := env.db.DB.Where("media_item_id = ?", item.ID).Find(&files).Error; err != nil {
		t.Fatalf("load cloud files: %v", err)
	}
	if len(files) != 4 {
		t.Fatalf("cloud files = %d, want 4", len(files))
	}
	var coverage []store.CoverageRecord
	if err := env.db.DB.Where("external_id = ?", item.ExternalID).Find(&coverage).Error; err != nil {
		t.Fatalf("load coverage: %v", err)
	}
	if len(coverage) != 3 {
		t.Fatalf("coverage = %d, want 3", len(coverage))
	}
	var importCount int64
	env.db.DB.Model(&store.LibraryImport{}).Count(&importCount)
	if importCount != 0 {
		t.Fatalf("scan must not create import task, got %d", importCount)
	}
}

func TestScanItemRecognizesKnownEpisodeFromExistingFiles(t *testing.T) {
	env := newImportTestEnv(t)
	ctx := context.Background()
	item := createMaintenanceItem(t, env, "Show", "Show", "200", "tv", "电视剧", 2020)
	createMaintenanceEpisode(t, env, item, 1, 1)
	legacyDir := "/DriveVision/电视剧/Show (2020) tmdb-200/Season 01"
	env.cloud.addFolder("f-root", "root", "DriveVision")
	env.cloud.addFolder("f-cat", "f-root", "电视剧")
	env.cloud.addFolder("f-old", "f-cat", "Show (2020) tmdb-200")
	env.cloud.addFolder("f-old-season", "f-old", "Season 01")
	env.cloud.addFile("old-e2", "f-old-season", "S01E02.mkv", 100)
	env.cloud.addFile("new-e2", "f-old-season", "S01E02.1080p.mkv", 200)
	env.cloud.addFile("new-e1", "f-old-season", "S01E01.mkv", 300)
	createMaintenanceCloudFile(t, env, item, env.account, "old-e2", legacyDir+"/S01E02.mkv", 1, 2, 100)

	stats, err := env.service.scanItem(ctx, item)
	if err != nil {
		t.Fatalf("scan item: %v", err)
	}
	if stats["filesFound"] != 3 || stats["filesAdded"] != 2 {
		t.Fatalf("unexpected scan stats: %#v", stats)
	}
}

func TestCleanupPreservesFailedScopeAndRemovesMissingDirectoryRecords(t *testing.T) {
	env := newImportTestEnv(t)
	ctx := context.Background()
	item := createMaintenanceItem(t, env, "Movie", "Movie", "100", "movie", "电影", 2020)
	oldDir := "/DriveVision/电影/Old"
	env.cloud.addFolder("f-root", "root", "DriveVision")
	env.cloud.addFolder("f-cat", "f-root", "电影")
	env.cloud.addFolder("f-old", "f-cat", "Old")
	env.cloud.addFile("old-v", "f-old", "Movie.2020.mkv", 100)
	file := createMaintenanceCloudFile(t, env, item, env.account, "old-v", oldDir+"/Movie.2020.mkv", 0, 0, 100)
	now := time.Now().UTC()
	coverage := store.CoverageRecord{
		MetadataSource: item.MetadataSource, MediaType: item.MediaType, ExternalID: item.ExternalID,
		MediaItemID: &item.ID, CloudAccountID: env.account, CloudFileID: file.ID,
		State: "present", VerifiedAt: now, CreatedAt: now, UpdatedAt: now,
	}
	if err := env.db.DB.Create(&coverage).Error; err != nil {
		t.Fatalf("create coverage: %v", err)
	}
	env.cloud.listErr = errors.New("list failed")
	stats, err := env.service.cleanupItem(ctx, item)
	if err != nil {
		t.Fatalf("cleanup with list failure: %v", err)
	}
	if stats["failed"] == 0 {
		t.Fatalf("expected failed scope: %#v", stats)
	}
	var count int64
	env.db.DB.Model(&store.CloudFile{}).Where("id = ?", file.ID).Count(&count)
	if count != 1 {
		t.Fatal("failed listing must preserve cloud file record")
	}
	env.cloud.listErr = nil
	env.cloud.mu.Lock()
	delete(env.cloud.files, "old-v")
	env.cloud.mu.Unlock()
	strmPath := filepath.Join(t.TempDir(), "old.strm")
	if err := os.WriteFile(strmPath, []byte("old"), 0o644); err != nil {
		t.Fatalf("write strm: %v", err)
	}
	env.db.DB.Model(&store.CloudFile{}).Where("id = ?", file.ID).Update("strm_path", strmPath)
	stats, err = env.service.cleanupItem(ctx, item)
	if err != nil {
		t.Fatalf("cleanup: %v", err)
	}
	if stats["removedFiles"] != 1 || stats["coverageRemoved"] != 1 {
		t.Fatalf("unexpected cleanup stats: %#v", stats)
	}
	if _, err := os.Stat(strmPath); !os.IsNotExist(err) {
		t.Fatalf("local strm should be removed: %v", err)
	}
}

func TestDedupeUsesTargetAccountAndDeletesMatchedSubtitles(t *testing.T) {
	env := newImportTestEnv(t)
	ctx := context.Background()
	secondAccount := env.seedAccount(t, "pan115", "目标账号")
	secondCloud := newFakeCloud()
	env.setCloud(secondAccount, secondCloud)
	item := createMaintenanceItem(t, env, "Movie", "Movie", "100", "movie", "电影", 2020)
	targetDir := "/DriveVision/电影/Movie.2020.tmdb-100"
	for _, cloud := range []*fakeCloud{env.cloud, secondCloud} {
		cloud.addFolder("f-root", "root", "DriveVision")
		cloud.addFolder("f-cat", "f-root", "电影")
		cloud.addFolder("f-work", "f-cat", "Movie.2020.tmdb-100")
	}
	env.cloud.addFile("v1", "f-work", "Movie.2020.1080p.mkv", 1000)
	env.cloud.addFile("s1", "f-work", "Movie.2020.zh-CN.ass", 100)
	secondCloud.addFile("v2", "f-work", "Movie.2020.1080p.mkv", 1000)
	firstFile := createMaintenanceCloudFile(t, env, item, env.account, "v1", targetDir+"/Movie.2020.1080p.mkv", 0, 0, 1000)
	secondFile := createMaintenanceCloudFile(t, env, item, secondAccount, "v2", targetDir+"/Movie.2020.1080p.mkv", 0, 0, 1000)
	now := time.Now().UTC()
	subscription := store.Subscription{
		MetadataSource: item.MetadataSource, ExternalID: item.ExternalID, MediaType: item.MediaType,
		SeasonNumber: 0, Title: item.Title, Year: item.Year, Status: "active",
		CompletionMode: "auto", TargetCloudAccountID: &secondAccount,
		SubscriberSource: "manual", CreatedAt: now, UpdatedAt: now,
	}
	if err := env.db.DB.Create(&subscription).Error; err != nil {
		t.Fatalf("create subscription: %v", err)
	}
	stats, err := env.service.dedupeItem(ctx, item)
	if err != nil {
		t.Fatalf("dedupe: %v", err)
	}
	if stats["deletedVideos"] != 1 || stats["deletedSubtitles"] != 1 {
		t.Fatalf("unexpected dedupe stats: %#v", stats)
	}
	if env.cloud.pathOf("v1") != "" || env.cloud.pathOf("s1") != "" {
		t.Fatal("duplicate video and matched subtitle should be deleted")
	}
	if secondCloud.pathOf("v2") == "" {
		t.Fatal("target account copy should be kept")
	}
	var remaining int64
	env.db.DB.Model(&store.CloudFile{}).Where("media_item_id = ?", item.ID).Count(&remaining)
	if remaining != 1 {
		t.Fatalf("remaining cloud files = %d", remaining)
	}
	var record store.CoverageRecord
	if err := env.db.DB.Where("external_id = ?", item.ExternalID).First(&record).Error; err != nil {
		t.Fatalf("load coverage: %v", err)
	}
	if record.CloudFileID != secondFile.ID {
		t.Fatalf("coverage file = %d, want %d", record.CloudFileID, secondFile.ID)
	}
	_ = firstFile
}

func TestDedupeSkipsExtrasAndDeduplicatesSubtitles(t *testing.T) {
	env := newImportTestEnv(t)
	ctx := context.Background()
	item := createMaintenanceItem(t, env, "Movie", "Movie", "100", "movie", "电影", 2020)
	env.cloud.addFolder("f-root", "root", "DriveVision")
	env.cloud.addFolder("f-cat", "f-root", "电影")
	env.cloud.addFolder("f-work", "f-cat", "Movie.2020.tmdb-100")
	env.cloud.addFile("main", "f-work", "Movie.2020.mkv", 1000)
	env.cloud.addFile("sample", "f-work", "Movie.2020.sample.mkv", 100)
	env.cloud.addFile("sub-cn", "f-work", "Movie.2020.chs.srt", 10)
	env.cloud.addFile("sub-zh", "f-work", "Movie.2020.zh-CN.ass", 10)
	env.cloud.addFile("sub-en", "f-work", "Movie.2020.en.srt", 10)

	stats, err := env.service.dedupeItem(ctx, item)
	if err != nil {
		t.Fatalf("dedupe: %v", err)
	}
	if stats["duplicateGroups"] != 1 || stats["deletedVideos"] != 0 || stats["deletedSubtitles"] != 1 {
		t.Fatalf("unexpected dedupe stats: %#v", stats)
	}
	if env.cloud.pathOf("sample") == "" || env.cloud.pathOf("main") == "" || env.cloud.pathOf("sub-en") == "" {
		t.Fatal("extras, kept video, and other language subtitles must remain")
	}
	remainingChinese := 0
	for _, id := range []string{"sub-cn", "sub-zh"} {
		if env.cloud.pathOf(id) != "" {
			remainingChinese++
		}
	}
	if remainingChinese != 1 {
		t.Fatalf("remaining Chinese subtitles = %d, want 1", remainingChinese)
	}
}

func TestDedupeSkipsDeletionWhenAnyListingFails(t *testing.T) {
	env := newImportTestEnv(t)
	ctx := context.Background()
	secondAccount := env.seedAccount(t, "pan115", "第二账号")
	secondCloud := newFakeCloud()
	secondCloud.listErr = errors.New("denied")
	env.setCloud(secondAccount, secondCloud)
	item := createMaintenanceItem(t, env, "Movie", "Movie", "100", "movie", "电影", 2020)
	targetDir := "/DriveVision/电影/Movie.2020.tmdb-100"
	env.cloud.addFolder("f-root", "root", "DriveVision")
	env.cloud.addFolder("f-cat", "f-root", "电影")
	env.cloud.addFolder("f-work", "f-cat", "Movie.2020.tmdb-100")
	env.cloud.addFile("v1", "f-work", "Movie.2020.mkv", 1000)
	createMaintenanceCloudFile(t, env, item, env.account, "v1", targetDir+"/Movie.2020.mkv", 0, 0, 1000)
	stats, err := env.service.dedupeItem(ctx, item)
	if err != nil {
		t.Fatalf("dedupe: %v", err)
	}
	if stats["failed"] == 0 || env.cloud.deleteCount() != 0 {
		t.Fatalf("listing failure must prevent deletion: stats=%#v", stats)
	}
}

func TestRenameItemSkipsUnknownEpisodes(t *testing.T) {
	env := newImportTestEnv(t)
	ctx := context.Background()
	item := createMaintenanceItem(t, env, "Show", "Show", "200", "tv", "电视剧", 2020)
	createMaintenanceEpisode(t, env, item, 1, 1)
	targetDir := "/DriveVision/电视剧/Show.2020.tmdb-200/Season 01"
	env.cloud.addFolder("f-root", "root", "DriveVision")
	env.cloud.addFolder("f-cat", "f-root", "电视剧")
	env.cloud.addFolder("f-work", "f-cat", "Show.2020.tmdb-200")
	env.cloud.addFolder("f-season", "f-work", "Season 01")
	env.cloud.addFile("known", "f-season", "S01E01.mkv", 100)
	env.cloud.addFile("unknown", "f-season", "S01E02.mkv", 100)

	stats, err := env.service.renameItem(ctx, item)
	if err != nil {
		t.Fatalf("rename: %v", err)
	}
	if stats["renamedVideos"] != 1 {
		t.Fatalf("unexpected rename stats: %#v", stats)
	}
	if env.cloud.pathOf("known") != targetDir+"/Show.2020.S01E01.mkv" {
		t.Fatalf("known episode path = %q", env.cloud.pathOf("known"))
	}
	if env.cloud.pathOf("unknown") != targetDir+"/S01E02.mkv" {
		t.Fatalf("unknown episode should keep its name: %q", env.cloud.pathOf("unknown"))
	}
}

func TestRenameUsesRealRenameSuffixAndRefreshesStrm(t *testing.T) {
	env := newImportTestEnv(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, env.db, "quark", true)
	if err := env.db.DB.Model(&store.CloudAccount{}).Where("id = ?", env.account).
		Update("cloud_client_id", "quark").Error; err != nil {
		t.Fatalf("switch account to quark: %v", err)
	}
	strmRoot := t.TempDir()
	if _, err := env.service.SaveSettings(ctx, map[string]any{
		"strmEnabled": true, "strmRoot": strmRoot, "appBaseUrl": "http://localhost:8080",
	}); err != nil {
		t.Fatalf("save strm settings: %v", err)
	}
	item := createMaintenanceItem(t, env, "Movie", "Movie", "100", "movie", "电影", 2020)
	targetDir := "/DriveVision/电影/Movie.2020.tmdb-100"
	env.cloud.addFolder("f-root", "root", "DriveVision")
	env.cloud.addFolder("f-cat", "f-root", "电影")
	env.cloud.addFolder("f-work", "f-cat", "Movie.2020.tmdb-100")
	env.cloud.addFile("existing", "f-work", "Movie.2020.mkv", 500)
	env.cloud.addFile("v1", "f-work", "random.mkv", 1000)
	env.cloud.addFile("s1", "f-work", "random.zh-CN.ass", 100)
	file := createMaintenanceCloudFile(t, env, item, env.account, "v1", targetDir+"/random.mkv", 0, 0, 1000)
	oldStrm := filepath.Join(t.TempDir(), "old.strm")
	if err := os.WriteFile(oldStrm, []byte("old"), 0o644); err != nil {
		t.Fatalf("write old strm: %v", err)
	}
	env.db.DB.Model(&store.CloudFile{}).Where("id = ?", file.ID).Update("strm_path", oldStrm)
	stats, err := env.service.renameItem(ctx, item)
	if err != nil {
		t.Fatalf("rename: %v", err)
	}
	if stats["renamedVideos"] != 1 || stats["renamedSubtitles"] != 1 {
		t.Fatalf("unexpected rename stats: %#v", stats)
	}
	if env.cloud.pathOf("v1") != targetDir+"/Movie.2020 (2).mkv" {
		t.Fatalf("renamed video path = %q", env.cloud.pathOf("v1"))
	}
	if env.cloud.pathOf("s1") != targetDir+"/Movie.2020 (2).zh-CN.ass" {
		t.Fatalf("renamed subtitle path = %q", env.cloud.pathOf("s1"))
	}
	var updated store.CloudFile
	if err := env.db.DB.First(&updated, file.ID).Error; err != nil {
		t.Fatalf("load renamed file: %v", err)
	}
	if updated.RemotePath != targetDir+"/Movie.2020 (2).mkv" || updated.StrmPath == nil {
		t.Fatalf("unexpected renamed record: %+v", updated)
	}
	if _, err := os.Stat(*updated.StrmPath); err != nil {
		t.Fatalf("new strm missing: %v", err)
	}
	if _, err := os.Stat(oldStrm); !os.IsNotExist(err) {
		t.Fatalf("old strm should be removed: %v", err)
	}
}

func TestMediaTaskRejectsDuplicateAndStopsRunningTask(t *testing.T) {
	env := newImportTestEnv(t)
	item := createMaintenanceItem(t, env, "Movie", "Movie", "100", "movie", "电影", 2020)
	gate := make(chan struct{})
	env.cloud.listBlockAt = 1
	env.cloud.listGate = gate
	done := make(chan struct {
		view *MediaTaskView
		err  error
	}, 1)
	go func() {
		view, err := env.service.RunMediaStep(context.Background(), Identity{
			MetadataSource: item.MetadataSource, MediaType: item.MediaType, ExternalID: item.ExternalID,
		}, "scan")
		done <- struct {
			view *MediaTaskView
			err  error
		}{view: view, err: err}
	}()
	waitForFakeListCall(t, env.cloud)
	_, err := env.service.RunMediaStep(context.Background(), Identity{
		MetadataSource: item.MetadataSource, MediaType: item.MediaType, ExternalID: item.ExternalID,
	}, "scan")
	if appErr := AsAppError(err); appErr == nil || appErr.Code != "MEDIA_TASK_BUSY" {
		t.Fatalf("duplicate task error = %v", err)
	}
	var running store.MediaTask
	if err := env.db.DB.Where("status = ?", "running").First(&running).Error; err != nil {
		t.Fatalf("load running task: %v", err)
	}
	if err := env.service.StopMediaTask(context.Background(), running.ID); err != nil {
		t.Fatalf("stop task: %v", err)
	}
	select {
	case result := <-done:
		if result.err != nil {
			t.Fatalf("running task returned error: %v", result.err)
		}
		if result.view == nil || result.view.Status != "cancelled" {
			t.Fatalf("task status = %#v, want cancelled", result.view)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("task did not stop")
	}
	close(gate)
}

func TestMediaTaskReturnsPartialFailedOnAccountFailure(t *testing.T) {
	env := newImportTestEnv(t)
	secondAccount := env.seedAccount(t, "pan115", "失败账号")
	secondCloud := newFakeCloud()
	secondCloud.listErr = errors.New("denied")
	env.setCloud(secondAccount, secondCloud)
	item := createMaintenanceItem(t, env, "Movie", "Movie", "100", "movie", "电影", 2020)
	view, err := env.service.RunMediaStep(context.Background(), Identity{
		MetadataSource: item.MetadataSource, MediaType: item.MediaType, ExternalID: item.ExternalID,
	}, "scan")
	if err != nil {
		t.Fatalf("run scan: %v", err)
	}
	if view.Status != "partial_failed" {
		t.Fatalf("status = %q, want partial_failed", view.Status)
	}
}
