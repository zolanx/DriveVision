package domain

import (
	"context"
	"slices"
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
	if subscriptionShouldComplete("tv", datePtr("2026-01-01"), episodes, coverage, 1, today, true) {
		t.Fatal("season must stay active while a listed episode is not covered")
	}
	allCoverage := append(append([]store.CoverageRecord{}, coverage...), store.CoverageRecord{SeasonNumber: 1, EpisodeNumber: 3, State: "present"})
	if !subscriptionShouldComplete("tv", datePtr("2026-01-01"), episodes, allCoverage, 1, today, true) {
		t.Fatal("season must complete after every listed episode is covered")
	}
	if subscriptionShouldComplete("tv", datePtr("2026-01-01"), episodes, allCoverage, 1, today, false) {
		t.Fatal("season must not complete without a complete episode list")
	}
	if subscriptionShouldComplete("tv", datePtr("2026-01-01"), nil, nil, 1, today, true) {
		t.Fatal("season must not complete with an empty episode list")
	}
	movieCoverage := []store.CoverageRecord{{SeasonNumber: 0, EpisodeNumber: 0, State: "present"}}
	if !subscriptionShouldComplete("movie", datePtr("2026-01-01"), nil, movieCoverage, 0, today, true) {
		t.Fatal("released movie must complete once covered")
	}
	if subscriptionShouldComplete("movie", datePtr("2026-01-01"), nil, nil, 0, today, true) {
		t.Fatal("released movie without coverage must stay active")
	}
	if subscriptionShouldComplete("movie", datePtr("2099-01-01"), nil, movieCoverage, 0, today, true) {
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

func TestReconcileCompletesSeasonWhenEveryListedEpisodeIsCovered(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	item := seedSubscriptionCompletionMedia(t, db, "tv", "series-1", "Returning Series")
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

	service.reconcileSubscriptionCompletion(ctx, subscription, episodes)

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

	service.reconcileSubscriptionCompletion(ctx, reloaded, episodes)
	var count int64
	if err := db.DB.Model(&store.Notification{}).Where("event_code = ?", "subscription.completed").Count(&count).Error; err != nil {
		t.Fatalf("count notifications: %v", err)
	}
	if count != 1 {
		t.Fatalf("completion notifications = %d, want 1", count)
	}
}

func TestReconcileReopensAutomaticCompletedSeasonForNewEpisode(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	item := seedSubscriptionCompletionMedia(t, db, "tv", "series-reopen", "Returning Series")
	subscriber := "admin"
	subscription := store.Subscription{
		MetadataSource: "test", ExternalID: "series-reopen", MediaType: "tv", SeasonNumber: 1,
		Title: "测试剧", Status: "completed", CompletionMode: "automatic",
		SubscriberSource: "system", SubscriberName: &subscriber, MediaItemID: &item.ID,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&subscription).Error; err != nil {
		t.Fatalf("create subscription: %v", err)
	}
	episodes := []store.Episode{
		{MetadataSource: "test", ExternalID: "series-reopen", SeasonNumber: 1, EpisodeNumber: 1},
		{MetadataSource: "test", ExternalID: "series-reopen", SeasonNumber: 1, EpisodeNumber: 2},
		{MetadataSource: "test", ExternalID: "series-reopen", SeasonNumber: 1, EpisodeNumber: 3},
	}
	coverage := []store.CoverageRecord{
		{MetadataSource: "test", MediaType: "tv", ExternalID: "series-reopen", SeasonNumber: 1, EpisodeNumber: 1, State: "present"},
		{MetadataSource: "test", MediaType: "tv", ExternalID: "series-reopen", SeasonNumber: 1, EpisodeNumber: 2, State: "present"},
	}
	if err := db.DB.Create(&coverage).Error; err != nil {
		t.Fatalf("create coverage: %v", err)
	}

	service.reconcileSubscriptionCompletion(ctx, subscription, episodes)

	var reloaded store.Subscription
	if err := db.DB.First(&reloaded, subscription.ID).Error; err != nil {
		t.Fatalf("reload subscription: %v", err)
	}
	if reloaded.Status != "active" || reloaded.CompletionMode != "automatic" {
		t.Fatalf("subscription = %s/%s, want active/automatic", reloaded.Status, reloaded.CompletionMode)
	}
}

func TestReopenAutomaticCompletedSubscriptionsSkipsManualSeason(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	item := seedSubscriptionCompletionMedia(t, db, "tv", "series-periodic", "Returning Series")
	subscriber := "admin"
	automatic := store.Subscription{
		MetadataSource: "test", ExternalID: "series-periodic", MediaType: "tv", SeasonNumber: 1,
		Title: "测试剧", Status: "completed", CompletionMode: "automatic",
		SubscriberSource: "system", SubscriberName: &subscriber, MediaItemID: &item.ID,
		CreatedAt: now, UpdatedAt: now,
	}
	manual := automatic
	manual.SeasonNumber = 2
	manual.CompletionMode = "manual"
	if err := db.DB.Create(&automatic).Error; err != nil {
		t.Fatalf("create automatic subscription: %v", err)
	}
	if err := db.DB.Create(&manual).Error; err != nil {
		t.Fatalf("create manual subscription: %v", err)
	}
	coverage := []store.CoverageRecord{
		{MetadataSource: "test", MediaType: "tv", ExternalID: "series-periodic", SeasonNumber: 1, EpisodeNumber: 1, State: "present"},
		{MetadataSource: "test", MediaType: "tv", ExternalID: "series-periodic", SeasonNumber: 1, EpisodeNumber: 2, State: "present"},
	}
	if err := db.DB.Create(&coverage).Error; err != nil {
		t.Fatalf("create coverage: %v", err)
	}
	service.SubscriptionSeason = func(_ context.Context, _ string, _ string, seasonNumber int) ([]MetadataEpisode, error) {
		count := 2
		if seasonNumber == 1 {
			count = 3
		}
		episodes := make([]MetadataEpisode, 0, count)
		for number := 1; number <= count; number++ {
			episodes = append(episodes, MetadataEpisode{SeasonNumber: seasonNumber, EpisodeNumber: number})
		}
		return episodes, nil
	}

	service.reopenAutomaticCompletedSubscriptions(ctx, nil)

	var rows []store.Subscription
	if err := db.DB.Where("external_id = ?", "series-periodic").Order("season_number").Find(&rows).Error; err != nil {
		t.Fatalf("load subscriptions: %v", err)
	}
	if rows[0].Status != "active" || rows[0].CompletionMode != "automatic" {
		t.Fatalf("automatic season = %s/%s, want active/automatic", rows[0].Status, rows[0].CompletionMode)
	}
	if rows[1].Status != "completed" || rows[1].CompletionMode != "manual" {
		t.Fatalf("manual season = %s/%s, want completed/manual", rows[1].Status, rows[1].CompletionMode)
	}
}

func TestManualCompletionActionsOnlyChangeSelectedSeason(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	subscriber := "admin"
	first := store.Subscription{
		MetadataSource: "test", ExternalID: "series-manual", MediaType: "tv", SeasonNumber: 1,
		Title: "测试剧", Status: "active", CompletionMode: "automatic",
		SubscriberSource: "system", SubscriberName: &subscriber, CreatedAt: now, UpdatedAt: now,
	}
	second := first
	second.SeasonNumber = 2
	if err := db.DB.Create(&first).Error; err != nil {
		t.Fatalf("create first subscription: %v", err)
	}
	if err := db.DB.Create(&second).Error; err != nil {
		t.Fatalf("create second subscription: %v", err)
	}

	season, err := service.IgnoreRemaining(ctx, first.ID, "admin")
	if err != nil || season != 1 {
		t.Fatalf("ignore remaining = %d, %v", season, err)
	}
	var rows []store.Subscription
	if err := db.DB.Where("external_id = ?", "series-manual").Order("season_number").Find(&rows).Error; err != nil {
		t.Fatalf("load subscriptions: %v", err)
	}
	if rows[0].Status != "completed" || rows[0].CompletionMode != "manual" {
		t.Fatalf("first season = %s/%s, want completed/manual", rows[0].Status, rows[0].CompletionMode)
	}
	if rows[1].Status != "active" || rows[1].CompletionMode != "automatic" {
		t.Fatalf("second season = %s/%s, want active/automatic", rows[1].Status, rows[1].CompletionMode)
	}

	if season, err := service.RestoreIgnored(ctx, first.ID, "admin"); err != nil || season != 1 {
		t.Fatalf("restore ignored = %d, %v", season, err)
	}
	if err := db.DB.First(&rows[0], first.ID).Error; err != nil {
		t.Fatalf("reload first subscription: %v", err)
	}
	if rows[0].Status != "active" || rows[0].CompletionMode != "automatic" {
		t.Fatalf("restored season = %s/%s, want active/automatic", rows[0].Status, rows[0].CompletionMode)
	}
}

func TestIgnoreRemainingRejectsSeasonWithoutRemainingEpisodes(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	subscriber := "admin"
	subscription := store.Subscription{
		MetadataSource: "test", ExternalID: "series-covered", MediaType: "tv", SeasonNumber: 1,
		Title: "测试剧", Status: "active", CompletionMode: "automatic",
		SubscriberSource: "system", SubscriberName: &subscriber, CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&subscription).Error; err != nil {
		t.Fatalf("create subscription: %v", err)
	}
	episodes := []store.Episode{
		{MetadataSource: "test", ExternalID: "series-covered", SeasonNumber: 1, EpisodeNumber: 1, CreatedAt: now, UpdatedAt: now},
		{MetadataSource: "test", ExternalID: "series-covered", SeasonNumber: 1, EpisodeNumber: 2, CreatedAt: now, UpdatedAt: now},
	}
	if err := db.DB.Create(&episodes).Error; err != nil {
		t.Fatalf("create episodes: %v", err)
	}
	coverage := []store.CoverageRecord{
		{MetadataSource: "test", MediaType: "tv", ExternalID: "series-covered", SeasonNumber: 1, EpisodeNumber: 1, State: "present", CreatedAt: now, UpdatedAt: now},
		{MetadataSource: "test", MediaType: "tv", ExternalID: "series-covered", SeasonNumber: 1, EpisodeNumber: 2, State: "present", CreatedAt: now, UpdatedAt: now},
	}
	if err := db.DB.Create(&coverage).Error; err != nil {
		t.Fatalf("create coverage: %v", err)
	}

	if _, err := service.IgnoreRemaining(ctx, subscription.ID, "admin"); err == nil {
		t.Fatal("ignore remaining must reject a season with no remaining episodes")
	}
	var reloaded store.Subscription
	if err := db.DB.First(&reloaded, subscription.ID).Error; err != nil {
		t.Fatalf("reload subscription: %v", err)
	}
	if reloaded.Status != "active" || reloaded.CompletionMode != "automatic" {
		t.Fatalf("subscription = %s/%s, want active/automatic", reloaded.Status, reloaded.CompletionMode)
	}
}

func TestCancelSubscriptionsDeletesAllStatusesAndRelatedData(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	subscriber := "admin"
	specs := []struct {
		season         int
		status         string
		completionMode string
	}{
		{season: 1, status: "completed", completionMode: "automatic"},
		{season: 2, status: "active", completionMode: "automatic"},
		{season: 3, status: "completed", completionMode: "manual"},
	}
	subscriptions := map[int]int64{}
	sources := map[int]int64{}
	tasks := map[int]int64{}
	for _, spec := range specs {
		subscription := store.Subscription{
			MetadataSource: "test", ExternalID: "series-cancel", MediaType: "tv",
			SeasonNumber: spec.season, Title: "测试剧", Status: spec.status,
			CompletionMode: spec.completionMode, SubscriberSource: "system",
			SubscriberName: &subscriber, CreatedAt: now, UpdatedAt: now,
		}
		if err := db.DB.Create(&subscription).Error; err != nil {
			t.Fatalf("create subscription: %v", err)
		}
		source := store.SubscriptionSource{
			SubscriptionID: subscription.ID, MetadataSource: "test", MediaType: "tv",
			ExternalID: "series-cancel", SourceSeasonNumber: spec.season,
			SubscriberSource: "system", SubscriberName: &subscriber,
			CreatedAt: now, UpdatedAt: now,
		}
		if err := db.DB.Create(&source).Error; err != nil {
			t.Fatalf("create subscription source: %v", err)
		}
		task := store.InspectionTask{
			RunID: 1, SubscriptionID: subscription.ID, Status: "pending",
			CreatedAt: now, UpdatedAt: now,
		}
		if err := db.DB.Create(&task).Error; err != nil {
			t.Fatalf("create inspection task: %v", err)
		}
		subscriptions[spec.season] = subscription.ID
		sources[spec.season] = source.ID
		tasks[spec.season] = task.ID
	}

	deleted, err := service.CancelSubscriptions(ctx, Identity{
		MetadataSource: "test", ExternalID: "series-cancel", MediaType: "tv",
	}, []int{2}, "admin")
	if err != nil {
		t.Fatalf("cancel second season: %v", err)
	}
	if !slices.Equal(deleted, []int{2}) {
		t.Fatalf("single-season deleted = %v, want [2]", deleted)
	}
	assertCancellationRows(t, db, subscriptions[2], sources[2], tasks[2], 0)
	var remaining int64
	if err := db.DB.Model(&store.Subscription{}).
		Where("external_id = ?", "series-cancel").Count(&remaining).Error; err != nil {
		t.Fatalf("count remaining subscriptions: %v", err)
	}
	if remaining != 2 {
		t.Fatalf("remaining subscriptions = %d, want 2", remaining)
	}

	deleted, err = service.CancelSubscriptions(ctx, Identity{
		MetadataSource: "test", ExternalID: "series-cancel", MediaType: "tv",
	}, nil, "admin")
	if err != nil {
		t.Fatalf("cancel all seasons: %v", err)
	}
	slices.Sort(deleted)
	if !slices.Equal(deleted, []int{1, 3}) {
		t.Fatalf("all-season deleted = %v, want [1 3]", deleted)
	}
	for _, season := range []int{1, 3} {
		assertCancellationRows(t, db, subscriptions[season], sources[season], tasks[season], 0)
	}
	var auditCount int64
	if err := db.DB.Model(&store.AuditLog{}).
		Where("entity_id = ? AND action = ?", "series-cancel", "cancel").
		Count(&auditCount).Error; err != nil {
		t.Fatalf("count cancellation audits: %v", err)
	}
	if auditCount != 2 {
		t.Fatalf("cancellation audits = %d, want 2", auditCount)
	}
}

func assertCancellationRows(t *testing.T, db *store.Store, subscriptionID, sourceID, taskID, want int64) {
	t.Helper()
	var subscriptionCount int64
	if err := db.DB.Model(&store.Subscription{}).Where("id = ?", subscriptionID).Count(&subscriptionCount).Error; err != nil {
		t.Fatalf("count subscriptions: %v", err)
	}
	var sourceCount int64
	if err := db.DB.Model(&store.SubscriptionSource{}).Where("id = ?", sourceID).Count(&sourceCount).Error; err != nil {
		t.Fatalf("count subscription sources: %v", err)
	}
	var taskCount int64
	if err := db.DB.Model(&store.InspectionTask{}).Where("id = ?", taskID).Count(&taskCount).Error; err != nil {
		t.Fatalf("count inspection tasks: %v", err)
	}
	if subscriptionCount != want || sourceCount != want || taskCount != want {
		t.Fatalf("related rows = subscription:%d source:%d task:%d, want all %d",
			subscriptionCount, sourceCount, taskCount, want)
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
