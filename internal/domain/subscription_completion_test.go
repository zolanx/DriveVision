package domain

import (
	"context"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

func datePtr(value string) *string { return &value }

func TestSubscriptionShouldComplete(t *testing.T) {
	episodes := []store.Episode{
		{SeasonNumber: 1, EpisodeNumber: 1, AirDate: datePtr("2026-01-01")},
		{SeasonNumber: 1, EpisodeNumber: 2, AirDate: datePtr("2026-01-08")},
		{SeasonNumber: 1, EpisodeNumber: 3, AirDate: datePtr("2099-01-01")},
	}
	coverage := []store.CoverageRecord{
		{SeasonNumber: 1, EpisodeNumber: 1, State: "present"},
		{SeasonNumber: 1, EpisodeNumber: 2, State: "present"},
	}
	today := "2026-02-01"
	if subscriptionShouldComplete("tv", datePtr("2026-01-01"), "Returning Series", episodes, coverage, 1, today) {
		t.Fatal("ongoing series must stay active even when all aired episodes are covered")
	}
	if !subscriptionShouldComplete("tv", datePtr("2026-01-01"), "Ended", episodes, coverage, 1, today) {
		t.Fatal("ended series must complete after every aired episode is covered")
	}
	if subscriptionShouldComplete("tv", datePtr("2026-01-01"), "Ended", episodes, coverage[:1], 1, today) {
		t.Fatal("ended series must stay active while an aired episode is missing")
	}
	movieCoverage := []store.CoverageRecord{{SeasonNumber: 0, EpisodeNumber: 0, State: "present"}}
	if !subscriptionShouldComplete("movie", datePtr("2026-01-01"), "Released", nil, movieCoverage, 0, today) {
		t.Fatal("released movie must complete once covered")
	}
	if subscriptionShouldComplete("movie", datePtr("2026-01-01"), "Released", nil, nil, 0, today) {
		t.Fatal("released movie without coverage must stay active")
	}
	if subscriptionShouldComplete("movie", datePtr("2099-01-01"), "Released", nil, movieCoverage, 0, today) {
		t.Fatal("unreleased movie must stay active even when covered")
	}
}

func seedSubscriptionCompletionMedia(t *testing.T, db *store.Store, mediaType, externalID, metadataStatus string) store.MediaItem {
	t.Helper()
	now := time.Now().UTC()
	item := store.MediaItem{
		MetadataSource: "test", ExternalID: externalID, MediaType: mediaType,
		Title: "测试作品", Status: "in_library", MetadataStatus: metadataStatus,
		ReleaseDate: datePtr("2000-01-01"), CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&item).Error; err != nil {
		t.Fatalf("create media item: %v", err)
	}
	return item
}

func TestCompleteSubscriptionIfEligibleCompletesEndedSeason(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	item := seedSubscriptionCompletionMedia(t, db, "tv", "series-1", "Ended")
	subscriber := "admin"
	subscription := store.Subscription{
		MetadataSource: "test", ExternalID: "series-1", MediaType: "tv", SeasonNumber: 1,
		Title: "测试剧", Status: "active", CompletionMode: "automatic",
		SubscriberSource: "system", SubscriberName: &subscriber, MediaItemID: &item.ID,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&subscription).Error; err != nil {
		t.Fatalf("create subscription: %v", err)
	}
	episodes := []store.Episode{
		{MetadataSource: "test", ExternalID: "series-1", MediaItemID: &item.ID, SeasonNumber: 1, EpisodeNumber: 1, AirDate: datePtr("2000-01-01"), CreatedAt: now, UpdatedAt: now},
		{MetadataSource: "test", ExternalID: "series-1", MediaItemID: &item.ID, SeasonNumber: 1, EpisodeNumber: 2, AirDate: datePtr("2000-01-08"), CreatedAt: now, UpdatedAt: now},
	}
	for index := range episodes {
		if err := db.DB.Create(&episodes[index]).Error; err != nil {
			t.Fatalf("create episode: %v", err)
		}
		record := store.CoverageRecord{
			MetadataSource: "test", MediaType: "tv", ExternalID: "series-1", MediaItemID: &item.ID,
			SeasonNumber: 1, EpisodeNumber: index + 1, CloudAccountID: 1, CloudFileID: int64(index + 1),
			State: "present", VerifiedAt: now, CreatedAt: now, UpdatedAt: now,
		}
		if err := db.DB.Create(&record).Error; err != nil {
			t.Fatalf("create coverage: %v", err)
		}
	}

	service.completeSubscriptionIfEligible(ctx, subscription)

	var reloaded store.Subscription
	if err := db.DB.First(&reloaded, subscription.ID).Error; err != nil {
		t.Fatalf("reload subscription: %v", err)
	}
	if reloaded.Status != "completed" || reloaded.CompletionMode != "automatic" {
		t.Fatalf("subscription = %s/%s, want completed/automatic", reloaded.Status, reloaded.CompletionMode)
	}
	var notification store.Notification
	if err := db.DB.Where("event_code = ?", "subscription.completed").First(&notification).Error; err != nil {
		t.Fatalf("load completion notification: %v", err)
	}
	if notification.Title != "订阅完成" || !strings.Contains(notification.Body, "第 1 季") {
		t.Fatalf("unexpected notification: %+v", notification)
	}
	if notification.DedupeKey == nil || *notification.DedupeKey != "subscription:"+strconv.FormatInt(subscription.ID, 10)+":completed" {
		t.Fatalf("unexpected dedupe key: %v", notification.DedupeKey)
	}

	service.completeSubscriptionIfEligible(ctx, reloaded)
	var count int64
	if err := db.DB.Model(&store.Notification{}).Where("event_code = ?", "subscription.completed").Count(&count).Error; err != nil {
		t.Fatalf("count notifications: %v", err)
	}
	if count != 1 {
		t.Fatalf("completion notifications = %d, want 1", count)
	}
}

func TestInspectionMarksCoveredMovieSubscriptionCompleted(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	subscription, task := seedInspectionSubscriptionAndTask(t, db)
	item := seedSubscriptionCompletionMedia(t, db, "movie", subscription.ExternalID, "Released")
	now := time.Now().UTC()
	coverage := store.CoverageRecord{
		MetadataSource: "test", MediaType: "movie", ExternalID: subscription.ExternalID, MediaItemID: &item.ID,
		SeasonNumber: 0, EpisodeNumber: 0, CloudAccountID: 1, CloudFileID: 1,
		State: "present", VerifiedAt: now, CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&coverage).Error; err != nil {
		t.Fatalf("create coverage: %v", err)
	}

	service.processInspectionTask(ctx, task)

	var reloaded store.Subscription
	if err := db.DB.First(&reloaded, subscription.ID).Error; err != nil {
		t.Fatalf("reload subscription: %v", err)
	}
	if reloaded.Status != "completed" || reloaded.CompletionMode != "automatic" {
		t.Fatalf("subscription = %s/%s, want completed/automatic", reloaded.Status, reloaded.CompletionMode)
	}
}
