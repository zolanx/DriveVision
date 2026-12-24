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
		CloudAccountID: 1, RemoteFileID: "f-1", RemotePath: "/movies/示例电影.2020.mkv",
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
