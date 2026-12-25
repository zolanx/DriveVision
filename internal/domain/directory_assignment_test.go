package domain

import (
	"context"
	"testing"

	"github.com/zolanx/drivevision/internal/store"
)

func TestEnsureMediaItemAssignsDirectoryFromRules(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	if err := service.EnsureDefaults(ctx); err != nil {
		t.Fatalf("ensure defaults: %v", err)
	}
	rules := `电影:
  media_type: "movie"
  动画电影:
    genre_ids: "16"
  华语电影:
    original_language: "zh,cn"
  外语电影:
`
	if _, err := service.SaveSettings(ctx, map[string]any{"customDirectoryRules": rules}); err != nil {
		t.Fatalf("save settings: %v", err)
	}
	identity := Identity{MetadataSource: "tmdb", MediaType: "movie", ExternalID: "969681"}
	detail := &MetadataDetail{
		MetadataSummary:  MetadataSummary{MediaType: "movie", Title: "蜘蛛侠：崭新之日", GenreIDs: []int{878}, Year: intPtr(2026)},
		Genres:           []Genre{{ID: 878}},
		OriginalLanguage: stringPtr("en"),
		Countries:        []string{"US"},
	}
	item, err := service.ensureMediaItem(ctx, identity, detail)
	if err != nil {
		t.Fatalf("ensure media item: %v", err)
	}
	if item.CustomDirectoryPath == nil || *item.CustomDirectoryPath != "电影/外语电影" {
		t.Fatalf("directory = %v, want 电影/外语电影", item.CustomDirectoryPath)
	}

	if err := db.DB.WithContext(ctx).Model(&store.MediaItem{}).Where("id = ?", item.ID).
		Update("custom_directory_path", nil).Error; err != nil {
		t.Fatalf("clear directory: %v", err)
	}
	item, err = service.ensureMediaItem(ctx, identity, detail)
	if err != nil {
		t.Fatalf("ensure existing media item: %v", err)
	}
	if item.CustomDirectoryPath == nil || *item.CustomDirectoryPath != "电影/外语电影" {
		t.Fatalf("repaired directory = %v, want 电影/外语电影", item.CustomDirectoryPath)
	}

	manual := "手动目录"
	if err := db.DB.WithContext(ctx).Model(&store.MediaItem{}).Where("id = ?", item.ID).
		Update("custom_directory_path", manual).Error; err != nil {
		t.Fatalf("set manual directory: %v", err)
	}
	if _, err := service.ensureMediaItem(ctx, identity, detail); err != nil {
		t.Fatalf("ensure item with manual directory: %v", err)
	}
	var stored store.MediaItem
	if err := db.DB.WithContext(ctx).First(&stored, item.ID).Error; err != nil {
		t.Fatalf("reload media item: %v", err)
	}
	if stored.CustomDirectoryPath == nil || *stored.CustomDirectoryPath != manual {
		t.Fatalf("manual directory overwritten: %v", stored.CustomDirectoryPath)
	}
}
