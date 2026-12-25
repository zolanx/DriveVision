package domain

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/zolanx/drivevision/internal/store"
)

func TestUpdateAppBaseURLRebuildsAllStrm(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, db, "quark", true)
	account := seedInspectionCloudAccount(t, db, "quark", "connected")
	strmRoot := t.TempDir()
	if _, err := service.SaveSettings(ctx, map[string]any{
		"strmEnabled": true,
		"strmRoot":    strmRoot,
		"appBaseUrl":  "http://127.0.0.1:18480",
	}); err != nil {
		t.Fatalf("save settings: %v", err)
	}

	item := store.MediaItem{MetadataSource: "tmdb", ExternalID: "100", MediaType: "movie", Title: "示例电影", Status: "released"}
	if err := db.DB.Create(&item).Error; err != nil {
		t.Fatalf("create media item: %v", err)
	}
	file := store.CloudFile{
		CloudAccountID: account.ID, RemoteFileID: "f-1", RemotePath: "/movies/示例电影.2020.mkv",
		MediaItemID: item.ID, State: "present",
	}
	if err := db.DB.Create(&file).Error; err != nil {
		t.Fatalf("create cloud file: %v", err)
	}

	if _, err := service.UpdateAppBaseURL(ctx, "http://127.0.0.1:19480"); err != nil {
		t.Fatalf("update app base url: %v", err)
	}

	settings, err := service.GetSettings(ctx)
	if err != nil {
		t.Fatalf("get settings: %v", err)
	}
	if settings.AppBaseURL != "http://127.0.0.1:19480" {
		t.Fatalf("appBaseUrl = %q", settings.AppBaseURL)
	}

	var stored store.CloudFile
	if err := db.DB.First(&stored, file.ID).Error; err != nil {
		t.Fatalf("load cloud file: %v", err)
	}
	if stored.StrmPath == nil {
		t.Fatal("strm path not recorded")
	}
	body, err := os.ReadFile(*stored.StrmPath)
	if err != nil {
		t.Fatalf("read strm: %v", err)
	}
	if !strings.HasPrefix(string(body), "http://127.0.0.1:19480/api/strm/") {
		t.Fatalf("strm content = %q", string(body))
	}
}

func TestGenerateStrmSkipsUnsupportedProviderAndSubtitle(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, db, "pan115", true)
	account := seedInspectionCloudAccount(t, db, "pan115", "connected")
	if _, err := service.SaveSettings(ctx, map[string]any{
		"strmEnabled": true,
		"strmRoot":    t.TempDir(),
		"appBaseUrl":  "http://127.0.0.1:19480",
	}); err != nil {
		t.Fatalf("save settings: %v", err)
	}
	item := store.MediaItem{MetadataSource: "tmdb", ExternalID: "101", MediaType: "movie", Title: "示例电影", Status: "released"}
	if err := db.DB.Create(&item).Error; err != nil {
		t.Fatalf("create media item: %v", err)
	}
	video := store.CloudFile{
		CloudAccountID: account.ID, RemoteFileID: "v-1", RemotePath: "/movies/示例电影.2020.mkv",
		MediaItemID: item.ID, State: "present",
	}
	subtitle := store.CloudFile{
		CloudAccountID: account.ID, RemoteFileID: "s-1", RemotePath: "/movies/示例电影.2020.zh-CN.srt",
		MediaItemID: item.ID, State: "present",
	}
	if err := db.DB.Create(&video).Error; err != nil {
		t.Fatalf("create video: %v", err)
	}
	if err := db.DB.Create(&subtitle).Error; err != nil {
		t.Fatalf("create subtitle: %v", err)
	}

	result, err := service.GenerateStrmForFiles(ctx, []int64{video.ID, subtitle.ID})
	if err != nil {
		t.Fatalf("generate strm: %v", err)
	}
	if result["generated"] != 0 || result["unsupported"] != 1 || result["skipped"] != 1 {
		t.Fatalf("unexpected summary: %#v", result)
	}
	var stored store.CloudFile
	if err := db.DB.First(&stored, video.ID).Error; err != nil {
		t.Fatalf("load video: %v", err)
	}
	if stored.StrmPath != nil || stored.StrmState != "unsupported" {
		t.Fatalf("unsupported video should not have strm path: %+v", stored)
	}
}
