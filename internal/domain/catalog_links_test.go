package domain

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/store"
)

func catalogTestService(t *testing.T) (*Service, *store.Store) {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{
		DataDir:    dir,
		SQLitePath: filepath.Join(dir, "test.db"),
		TimeZone:   time.UTC,
	}
	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return NewService(db, cfg, nil), db
}

func TestCatalogExcludesLinkedSourceMediaItem(t *testing.T) {
	service, db := catalogTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	canonical := store.MediaItem{
		MetadataSource: "tmdb", ExternalID: "200", MediaType: "tv",
		Title: "Canonical", Status: "in_library", CreatedAt: now, UpdatedAt: now,
	}
	source := store.MediaItem{
		MetadataSource: "douban", ExternalID: "100", MediaType: "tv",
		Title: "Source", Status: "in_library", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&canonical).Error; err != nil {
		t.Fatalf("create canonical: %v", err)
	}
	if err := db.DB.Create(&source).Error; err != nil {
		t.Fatalf("create source: %v", err)
	}
	if err := db.DB.Create(&store.MediaExternalLink{
		MetadataSource: "douban", MediaType: "tv", ExternalID: "100",
		CanonicalMetadataSource: stringPtr("tmdb"), CanonicalExternalID: stringPtr("200"),
		CanonicalMediaItemID: &canonical.ID, LinkStatus: "linked", CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("create link: %v", err)
	}

	entries, err := service.Catalog(ctx, CatalogQuery{})
	if err != nil {
		t.Fatalf("catalog: %v", err)
	}
	if len(entries) != 1 || entries[0].MetadataSource != "tmdb" || entries[0].ExternalID != "200" {
		t.Fatalf("unexpected catalog entries: %#v", entries)
	}
}

func TestBuildCatalogEntryUsesEmptyArrays(t *testing.T) {
	entry := buildCatalogEntry(
		&store.MediaItem{MetadataSource: "tmdb", ExternalID: "4230", MediaType: "tv", Title: "Test"},
		nil, nil, nil, map[int64]string{}, "2026-12-18",
	)
	payload, err := json.Marshal(entry)
	if err != nil {
		t.Fatalf("marshal entry: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(payload, &decoded); err != nil {
		t.Fatalf("unmarshal entry: %v", err)
	}
	for _, field := range []string{"seasons", "accountDistribution"} {
		if _, ok := decoded[field].([]any); !ok {
			t.Fatalf("%s = %#v, want array", field, decoded[field])
		}
	}
}

func TestSubscribedCatalogHidesRedundantLinkedSource(t *testing.T) {
	service, db := catalogTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	if err := db.DB.Create(&store.Subscription{
		MetadataSource: "tmdb", ExternalID: "200", MediaType: "tv", SeasonNumber: 2,
		Title: "Canonical", Status: "active", CompletionMode: "automatic",
		SubscriberSource: "system", CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("create canonical subscription: %v", err)
	}
	if err := db.DB.Create(&store.Subscription{
		MetadataSource: "douban", ExternalID: "100", MediaType: "tv", SeasonNumber: 1,
		Title: "Source", Status: "active", CompletionMode: "automatic",
		SubscriberSource: "system", CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("create source subscription: %v", err)
	}
	link := store.MediaExternalLink{
		MetadataSource: "douban", MediaType: "tv", ExternalID: "100",
		CanonicalMetadataSource: stringPtr("tmdb"), CanonicalExternalID: stringPtr("200"),
		LinkStatus: "linked", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&link).Error; err != nil {
		t.Fatalf("create link: %v", err)
	}
	if err := db.DB.Create(&store.MediaSeasonLink{
		MediaExternalLinkID: link.ID, SourceSeasonNumber: 1, CanonicalSeasonNumber: 2,
		CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("create season link: %v", err)
	}

	entries, err := service.Catalog(ctx, CatalogQuery{OnlySubscribed: true})
	if err != nil {
		t.Fatalf("catalog: %v", err)
	}
	if len(entries) != 1 || entries[0].MetadataSource != "tmdb" || entries[0].ExternalID != "200" {
		t.Fatalf("unexpected subscribed catalog entries: %#v", entries)
	}
}

func TestRematchIdentityClearsSeasonMappings(t *testing.T) {
	service, db := catalogTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	detail := MetadataDetail{
		MetadataSummary: MetadataSummary{
			Source: "tmdb", ExternalID: "200", MediaType: "tv", Title: "Canonical",
		},
		Status: "Ended",
	}
	payload, err := json.Marshal(detail)
	if err != nil {
		t.Fatalf("marshal detail: %v", err)
	}
	if err := db.DB.Create(&store.MetadataCache{
		CacheKey: "tmdb:tv:200", MetadataSource: "tmdb", MediaType: "tv", ExternalID: "200",
		Payload: string(payload), FetchedAt: now, ExpiresAt: now.Add(time.Hour),
		CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("create metadata cache: %v", err)
	}
	link := store.MediaExternalLink{
		MetadataSource: "douban", MediaType: "tv", ExternalID: "100",
		CanonicalMetadataSource: stringPtr("tmdb"), CanonicalExternalID: stringPtr("200"),
		LinkStatus: "linked", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&link).Error; err != nil {
		t.Fatalf("create link: %v", err)
	}
	if err := db.DB.Create(&store.MediaSeasonLink{
		MediaExternalLinkID: link.ID, SourceSeasonNumber: 1, CanonicalSeasonNumber: 2,
		CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("create season link: %v", err)
	}

	if _, err := service.RematchIdentity(
		ctx,
		Identity{MetadataSource: "douban", MediaType: "tv", ExternalID: "100"},
		"200",
		nil,
		"tester",
	); err != nil {
		t.Fatalf("rematch: %v", err)
	}
	var count int64
	if err := db.DB.Model(&store.MediaSeasonLink{}).
		Where("media_external_link_id = ?", link.ID).
		Count(&count).Error; err != nil {
		t.Fatalf("count season links: %v", err)
	}
	if count != 0 {
		t.Fatalf("expected season mappings to be cleared, got %d", count)
	}
}

func TestSubscriptionOptionsMapsCanonicalSubscriptionToSourceSeason(t *testing.T) {
	service, db := catalogTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	detail := MetadataDetail{
		MetadataSummary: MetadataSummary{
			Source: "douban", ExternalID: "100", MediaType: "tv", Title: "Source",
		},
		Seasons: []MetadataSeason{
			{SeasonNumber: 1, Title: "第一季", EpisodeCount: 8},
			{SeasonNumber: 2, Title: "第二季", EpisodeCount: 8},
		},
	}
	payload, err := json.Marshal(detail)
	if err != nil {
		t.Fatalf("marshal detail: %v", err)
	}
	if err := db.DB.Create(&store.MetadataCache{
		CacheKey: "douban:tv:100", MetadataSource: "douban", MediaType: "tv", ExternalID: "100",
		Payload: string(payload), FetchedAt: now, ExpiresAt: now.Add(time.Hour),
		CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("create metadata cache: %v", err)
	}
	if err := db.DB.Create(&store.Subscription{
		MetadataSource: "tmdb", ExternalID: "200", MediaType: "tv", SeasonNumber: 2,
		Title: "Canonical", Status: "active", CompletionMode: "automatic",
		SubscriberSource: "system", CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("create canonical subscription: %v", err)
	}
	link := store.MediaExternalLink{
		MetadataSource: "douban", MediaType: "tv", ExternalID: "100",
		CanonicalMetadataSource: stringPtr("tmdb"), CanonicalExternalID: stringPtr("200"),
		LinkStatus: "linked", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&link).Error; err != nil {
		t.Fatalf("create link: %v", err)
	}
	if err := db.DB.Create(&store.MediaSeasonLink{
		MediaExternalLinkID: link.ID, SourceSeasonNumber: 1, CanonicalSeasonNumber: 2,
		CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("create season link: %v", err)
	}

	options, err := service.SubscriptionOptions(ctx, Identity{
		MetadataSource: "douban", MediaType: "tv", ExternalID: "100",
	})
	if err != nil {
		t.Fatalf("subscription options: %v", err)
	}
	seasons, ok := options["seasons"].([]map[string]any)
	if !ok || len(seasons) != 2 {
		t.Fatalf("unexpected seasons: %#v", options["seasons"])
	}
	if seasons[0]["seasonNumber"] != 1 || seasons[0]["subscribed"] != true {
		t.Fatalf("expected source season 1 to be subscribed: %#v", seasons[0])
	}
	if seasons[1]["seasonNumber"] != 2 || seasons[1]["subscribed"] != false {
		t.Fatalf("expected source season 2 not to be subscribed: %#v", seasons[1])
	}
}
