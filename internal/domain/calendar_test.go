package domain

import (
	"context"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

func TestSubscriptionCalendarListsActiveEpisodesAndMovieReleases(t *testing.T) {
	service, db := catalogTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()

	tvItem := store.MediaItem{
		MetadataSource: "tmdb", ExternalID: "100", MediaType: "tv",
		Title: "示例剧集", Status: "subscribed", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&tvItem).Error; err != nil {
		t.Fatalf("create tv item: %v", err)
	}
	episodes := []store.Episode{
		{MetadataSource: "tmdb", ExternalID: "100", MediaItemID: &tvItem.ID, SeasonNumber: 1, EpisodeNumber: 2, Title: "第二集", AirDate: stringPtr("2026-12-12"), CreatedAt: now, UpdatedAt: now},
		{MetadataSource: "tmdb", ExternalID: "100", MediaItemID: &tvItem.ID, SeasonNumber: 1, EpisodeNumber: 1, Title: "第一集", AirDate: stringPtr("2026-12-05"), CreatedAt: now, UpdatedAt: now},
		{MetadataSource: "tmdb", ExternalID: "100", MediaItemID: &tvItem.ID, SeasonNumber: 1, EpisodeNumber: 3, Title: "下月", AirDate: stringPtr("2027-01-02"), CreatedAt: now, UpdatedAt: now},
	}
	if err := db.DB.Create(&episodes).Error; err != nil {
		t.Fatalf("create episodes: %v", err)
	}
	subscriptions := []store.Subscription{
		{MetadataSource: "tmdb", ExternalID: "100", MediaType: "tv", SeasonNumber: 1, Title: "示例剧集", Status: "active", CompletionMode: "automatic", CreatedAt: now, UpdatedAt: now},
		{MetadataSource: "tmdb", ExternalID: "100", MediaType: "tv", SeasonNumber: 2, Title: "示例剧集", Status: "completed", CompletionMode: "automatic", CreatedAt: now, UpdatedAt: now},
	}
	if err := db.DB.Create(&subscriptions).Error; err != nil {
		t.Fatalf("create tv subscriptions: %v", err)
	}

	releaseDate := "2026-12-20"
	movieItem := store.MediaItem{
		MetadataSource: "tmdb", ExternalID: "200", MediaType: "movie",
		Title: "已定档电影", Status: "subscribed", ReleaseDate: &releaseDate, CreatedAt: now, UpdatedAt: now,
	}
	cacheMovieItem := store.MediaItem{
		MetadataSource: "tmdb", ExternalID: "300", MediaType: "movie",
		Title: "缓存定档电影", Status: "subscribed", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&movieItem).Error; err != nil {
		t.Fatalf("create movie item: %v", err)
	}
	if err := db.DB.Create(&cacheMovieItem).Error; err != nil {
		t.Fatalf("create cache movie item: %v", err)
	}
	if err := db.DB.Create(&store.MetadataCache{
		CacheKey: "tmdb:movie:300", MetadataSource: "tmdb", MediaType: "movie", ExternalID: "300",
		Payload: `{"releaseDate":"2026-12-24"}`, FetchedAt: now, ExpiresAt: now.Add(24 * time.Hour),
		CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("create metadata cache: %v", err)
	}
	movieSubscriptions := []store.Subscription{
		{MetadataSource: "tmdb", ExternalID: "200", MediaType: "movie", Title: "已定档电影", Status: "active", CompletionMode: "automatic", CreatedAt: now, UpdatedAt: now},
		{MetadataSource: "tmdb", ExternalID: "300", MediaType: "movie", Title: "缓存定档电影", Status: "active", CompletionMode: "automatic", CreatedAt: now, UpdatedAt: now},
		{MetadataSource: "tmdb", ExternalID: "400", MediaType: "movie", Title: "未定档电影", Status: "active", CompletionMode: "automatic", CreatedAt: now, UpdatedAt: now},
	}
	if err := db.DB.Create(&movieSubscriptions).Error; err != nil {
		t.Fatalf("create movie subscriptions: %v", err)
	}

	view, err := service.SubscriptionCalendar(ctx, "2026-12")
	if err != nil {
		t.Fatalf("calendar: %v", err)
	}
	if view.Month != "2026-12" {
		t.Fatalf("month = %q", view.Month)
	}
	if view.ActiveSubscriptionCount != 4 {
		t.Fatalf("activeSubscriptionCount = %d, want 4", view.ActiveSubscriptionCount)
	}
	if len(view.Events) != 4 {
		t.Fatalf("events = %d, want 4: %+v", len(view.Events), view.Events)
	}
	wantDates := []string{"2026-12-05", "2026-12-12", "2026-12-20", "2026-12-24"}
	for index, want := range wantDates {
		if view.Events[index].Date != want {
			t.Fatalf("event[%d].date = %q, want %q", index, view.Events[index].Date, want)
		}
	}
	first := view.Events[0]
	if first.MediaType != "tv" || first.SeasonNumber == nil || *first.SeasonNumber != 1 ||
		first.EpisodeNumber == nil || *first.EpisodeNumber != 1 || first.EpisodeTitle == nil || *first.EpisodeTitle != "第一集" {
		t.Fatalf("unexpected first event: %+v", first)
	}
	movie := view.Events[2]
	if movie.MediaType != "movie" || movie.SeasonNumber != nil || movie.EpisodeNumber != nil || movie.Title != "已定档电影" {
		t.Fatalf("unexpected movie event: %+v", movie)
	}
}

func TestSubscriptionCalendarSkipsLinkedSourceCoveredByCanonical(t *testing.T) {
	service, db := catalogTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()

	canonical := store.MediaItem{
		MetadataSource: "tmdb", ExternalID: "500", MediaType: "tv",
		Title: "规范剧集", Status: "subscribed", CreatedAt: now, UpdatedAt: now,
	}
	source := store.MediaItem{
		MetadataSource: "douban", ExternalID: "d500", MediaType: "tv",
		Title: "豆瓣剧集", Status: "subscribed", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&canonical).Error; err != nil {
		t.Fatalf("create canonical: %v", err)
	}
	if err := db.DB.Create(&source).Error; err != nil {
		t.Fatalf("create source: %v", err)
	}
	link := store.MediaExternalLink{
		MetadataSource: "douban", MediaType: "tv", ExternalID: "d500",
		CanonicalMetadataSource: stringPtr("tmdb"), CanonicalExternalID: stringPtr("500"),
		CanonicalMediaItemID: &canonical.ID, LinkStatus: "linked", CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&link).Error; err != nil {
		t.Fatalf("create link: %v", err)
	}
	if err := db.DB.Create(&store.MediaSeasonLink{
		MediaExternalLinkID: link.ID, SourceSeasonNumber: 1, CanonicalSeasonNumber: 1,
		CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("create season link: %v", err)
	}
	episodes := []store.Episode{
		{MetadataSource: "tmdb", ExternalID: "500", MediaItemID: &canonical.ID, SeasonNumber: 1, EpisodeNumber: 1, Title: "规范第一集", AirDate: stringPtr("2026-12-08"), CreatedAt: now, UpdatedAt: now},
		{MetadataSource: "douban", ExternalID: "d500", MediaItemID: &source.ID, SeasonNumber: 1, EpisodeNumber: 1, Title: "豆瓣第一集", AirDate: stringPtr("2026-12-08"), CreatedAt: now, UpdatedAt: now},
	}
	if err := db.DB.Create(&episodes).Error; err != nil {
		t.Fatalf("create episodes: %v", err)
	}
	subscriptions := []store.Subscription{
		{MetadataSource: "tmdb", ExternalID: "500", MediaType: "tv", SeasonNumber: 1, Title: "规范剧集", Status: "active", CompletionMode: "automatic", CreatedAt: now, UpdatedAt: now},
		{MetadataSource: "douban", ExternalID: "d500", MediaType: "tv", SeasonNumber: 1, Title: "豆瓣剧集", Status: "active", CompletionMode: "automatic", CreatedAt: now, UpdatedAt: now},
	}
	if err := db.DB.Create(&subscriptions).Error; err != nil {
		t.Fatalf("create subscriptions: %v", err)
	}

	view, err := service.SubscriptionCalendar(ctx, "2026-12")
	if err != nil {
		t.Fatalf("calendar: %v", err)
	}
	if len(view.Events) != 1 {
		t.Fatalf("events = %d, want 1: %+v", len(view.Events), view.Events)
	}
	if view.Events[0].MetadataSource != "tmdb" || view.Events[0].Title != "规范剧集" {
		t.Fatalf("unexpected event: %+v", view.Events[0])
	}
}

func TestSubscriptionCalendarRejectsInvalidMonth(t *testing.T) {
	service, _ := catalogTestService(t)
	if _, err := service.SubscriptionCalendar(context.Background(), "2026-13"); err == nil {
		t.Fatalf("expected validation error for invalid month")
	}
}
