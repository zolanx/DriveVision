package domain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

type Identity struct {
	MetadataSource string
	ExternalID     string
	MediaType      string
}

type SeasonToggle struct {
	SeasonNumber int  `json:"seasonNumber"`
	Subscribed   bool `json:"subscribed"`
}

type CreatedSubscription struct {
	ID           int64  `json:"id"`
	SeasonNumber int    `json:"seasonNumber"`
	Title        string `json:"title"`
	Status       string `json:"status"`
}

type CreateSubscriptionsResult struct {
	Subscriptions []CreatedSubscription `json:"subscriptions"`
	Title         string                `json:"title"`
}

type ReconcileResult struct {
	CreatedSeasons   []int `json:"createdSeasons"`
	RemovedSeasons   []int `json:"removedSeasons"`
	UnchangedSeasons []int `json:"unchangedSeasons"`
}

func (s *Service) ResolveIdentity(identity Identity) (Identity, error) {
	identity.MetadataSource = strings.TrimSpace(identity.MetadataSource)
	identity.ExternalID = strings.TrimSpace(identity.ExternalID)
	if identity.MetadataSource == "" {
		return identity, NewError("VALIDATION_ERROR", "缺少元数据来源。")
	}
	if identity.ExternalID == "" || len(identity.ExternalID) > 200 {
		return identity, NewError("VALIDATION_ERROR", "元数据外部 ID 不合法。")
	}
	if identity.MediaType != "movie" && identity.MediaType != "tv" {
		return identity, NewError("VALIDATION_ERROR", "媒体类型不合法。")
	}
	return identity, nil
}

func (s *Service) ensureMediaItem(ctx context.Context, identity Identity, detail *MetadataDetail) (*store.MediaItem, error) {
	var item store.MediaItem
	err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ?", identity.MetadataSource, identity.MediaType, identity.ExternalID).
		First(&item).Error
	if err == nil {
		updates := map[string]any{
			"title": detail.Title, "year": detail.Year, "poster_path": detail.PosterPath,
			"backdrop_path": detail.BackdropPath, "overview": detail.Overview,
			"metadata_status": detail.Status, "release_date": detail.ReleaseDate,
			"runtime": detail.Runtime, "vote_average": detail.VoteAverage,
			"updated_at": time.Now().UTC(),
		}
		if len(detail.Genres) > 0 {
			ids := make([]int, 0, len(detail.Genres))
			for _, genre := range detail.Genres {
				ids = append(ids, genre.ID)
			}
			updates["genres"] = store.JSONString(ids)
		}
		if item.CustomDirectoryPath == nil || strings.TrimSpace(*item.CustomDirectoryPath) == "" {
			if directory := s.resolveMediaItemDirectory(ctx, detail); directory != "" {
				updates["custom_directory_path"] = directory
				item.CustomDirectoryPath = stringPtr(directory)
			}
		}
		_ = s.Store.DB.WithContext(ctx).Model(&item).Updates(updates).Error
		return &item, nil
	}
	if !store.IsNotFound(err) {
		return nil, err
	}
	genres := make([]int, 0, len(detail.Genres))
	for _, genre := range detail.Genres {
		genres = append(genres, genre.ID)
	}
	now := time.Now().UTC()
	item = store.MediaItem{
		MetadataSource: identity.MetadataSource, ExternalID: identity.ExternalID,
		MediaType: identity.MediaType, Title: detail.Title, OriginalTitle: stringPtr(detail.OriginalTitle),
		Year: detail.Year, PosterPath: detail.PosterPath, BackdropPath: detail.BackdropPath,
		Overview: detail.Overview, Genres: store.JSONString(genres), Status: "subscribed",
		MetadataStatus: detail.Status, ReleaseDate: detail.ReleaseDate, Runtime: detail.Runtime,
		VoteAverage: detail.VoteAverage, CreatedAt: now, UpdatedAt: now,
	}
	if detail.OriginalLanguage != nil {
		item.OriginalLanguage = detail.OriginalLanguage
	}
	item.CountryCodes = store.JSONString(detail.Countries)
	item.Certifications = store.JSONString(detail.Certifications)
	item.IsRestricted = detail.Restricted
	if directory := s.resolveMediaItemDirectory(ctx, detail); directory != "" {
		item.CustomDirectoryPath = stringPtr(directory)
	}
	if err := s.Store.DB.WithContext(ctx).Create(&item).Error; err != nil {
		return nil, err
	}
	return &item, nil
}

func (s *Service) resolveMediaItemDirectory(ctx context.Context, detail *MetadataDetail) string {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return ""
	}
	resolved, err := ResolveDirectoryPath(settings.CustomDirectoryRules, detail)
	if err != nil {
		return ""
	}
	return strings.Trim(strings.TrimSpace(resolved), "/")
}

func (s *Service) saveEpisodes(ctx context.Context, item *store.MediaItem, episodes []MetadataEpisode) error {
	for _, episode := range episodes {
		if episode.SeasonNumber <= 0 || episode.EpisodeNumber <= 0 {
			continue
		}
		row := store.Episode{
			MetadataSource: item.MetadataSource, ExternalID: item.ExternalID, MediaItemID: &item.ID,
			SeasonNumber: episode.SeasonNumber, EpisodeNumber: episode.EpisodeNumber,
			Title: episode.Title, Overview: episode.Overview, AirDate: episode.AirDate,
			Runtime: episode.Runtime, StillPath: episode.StillPath,
			CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
		}
		var existing store.Episode
		err := s.Store.DB.WithContext(ctx).Where(
			"metadata_source = ? AND external_id = ? AND season_number = ? AND episode_number = ?",
			item.MetadataSource, item.ExternalID, episode.SeasonNumber, episode.EpisodeNumber,
		).First(&existing).Error
		if err == nil {
			row.ID = existing.ID
			row.CreatedAt = existing.CreatedAt
			if err := s.Store.DB.WithContext(ctx).Model(&existing).Updates(map[string]any{
				"title": episode.Title, "overview": episode.Overview, "air_date": episode.AirDate,
				"runtime": episode.Runtime, "still_path": episode.StillPath,
				"media_item_id": item.ID, "updated_at": time.Now().UTC(),
			}).Error; err != nil {
				return err
			}
			continue
		}
		if !store.IsNotFound(err) {
			return err
		}
		if err := s.Store.DB.WithContext(ctx).Create(&row).Error; err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) validateSeasons(mediaType string, seasons []int) error {
	if mediaType == "movie" {
		if len(seasons) != 1 || seasons[0] != 0 {
			return NewError("VALIDATION_ERROR", "电影订阅必须使用 seasonNumbers: [0]。")
		}
		return nil
	}
	if len(seasons) == 0 {
		return NewError("VALIDATION_ERROR", "电视剧季号不合法。")
	}
	seen := map[int]bool{}
	for _, season := range seasons {
		if season < 1 || season > 100 || seen[season] {
			return NewError("VALIDATION_ERROR", "电视剧季号不合法。")
		}
		seen[season] = true
	}
	return nil
}

func (s *Service) CreateSubscriptions(ctx context.Context, identity Identity, seasonNumbers []int, targetAccountID *int64, subscriberSource, subscriberName, actor string) (*CreateSubscriptionsResult, error) {
	identity, err := s.ResolveIdentity(identity)
	if err != nil {
		return nil, err
	}
	if err := s.validateSeasons(identity.MediaType, seasonNumbers); err != nil {
		return nil, err
	}
	detail, err := s.MetadataDetail(ctx, identity.MetadataSource, identity.MediaType, identity.ExternalID)
	if err != nil {
		return nil, err
	}
	item, err := s.ensureMediaItem(ctx, identity, detail)
	if err != nil {
		return nil, err
	}
	return s.createSubscriptionsWithDetail(ctx, identity, detail, item, seasonNumbers, targetAccountID, subscriberSource, subscriberName, actor, func(season int) ([]MetadataEpisode, error) {
		return s.MetadataSeason(ctx, identity.MetadataSource, identity.ExternalID, season)
	})
}

func (s *Service) createSubscriptionsWithDetail(ctx context.Context, identity Identity, detail *MetadataDetail, item *store.MediaItem, seasonNumbers []int, targetAccountID *int64, subscriberSource, subscriberName, actor string, loadEpisodes func(season int) ([]MetadataEpisode, error)) (*CreateSubscriptionsResult, error) {
	result := &CreateSubscriptionsResult{Title: detail.Title}
	now := time.Now().UTC()
	for _, season := range seasonNumbers {
		var count int64
		if err := s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).
			Where("metadata_source = ? AND media_type = ? AND external_id = ? AND season_number = ? AND status IN ?",
				identity.MetadataSource, identity.MediaType, identity.ExternalID, season, []string{"active", "completed"}).
			Count(&count).Error; err != nil {
			return nil, err
		}
		if count > 0 {
			return nil, NewError("DUPLICATE_SUBSCRIPTION", "该作品季已存在订阅，请修改现有订阅。")
		}
	}
	var loadedEpisodes [][]MetadataEpisode
	if identity.MediaType == "tv" && loadEpisodes != nil {
		loadedEpisodes = make([][]MetadataEpisode, 0, len(seasonNumbers))
		for _, season := range seasonNumbers {
			episodes, err := loadEpisodes(season)
			if err != nil {
				return nil, err
			}
			loadedEpisodes = append(loadedEpisodes, episodes)
		}
	}
	for _, season := range seasonNumbers {
		row := store.Subscription{
			MetadataSource: identity.MetadataSource, ExternalID: identity.ExternalID,
			MediaType: identity.MediaType, SeasonNumber: season, Title: detail.Title,
			Year: detail.Year, TargetCloudAccountID: targetAccountID, Status: "active",
			CompletionMode: "automatic", SubscriberSource: subscriberSource,
			SubscriberName: stringPtr(subscriberName), MediaItemID: &item.ID,
			CreatedAt: now, UpdatedAt: now,
		}
		if subscriberSource == "" {
			row.SubscriberSource = "system"
		}
		if err := s.Store.DB.WithContext(ctx).Create(&row).Error; err != nil {
			if strings.Contains(strings.ToLower(err.Error()), "unique") || strings.Contains(strings.ToLower(err.Error()), "duplicate") {
				return nil, NewError("DUPLICATE_SUBSCRIPTION", "该作品季已存在订阅，请修改现有订阅。")
			}
			return nil, err
		}
		sourceRow := store.SubscriptionSource{
			SubscriptionID: row.ID, MetadataSource: identity.MetadataSource, MediaType: identity.MediaType,
			ExternalID: identity.ExternalID, SourceSeasonNumber: season,
			SubscriberSource: row.SubscriberSource, SubscriberName: row.SubscriberName,
			CreatedAt: now, UpdatedAt: now,
		}
		_ = s.Store.DB.WithContext(ctx).Create(&sourceRow).Error
		result.Subscriptions = append(result.Subscriptions, CreatedSubscription{ID: row.ID, SeasonNumber: season, Title: row.Title, Status: row.Status})
	}
	if identity.MediaType == "tv" {
		for _, episodes := range loadedEpisodes {
			if err := s.saveEpisodes(ctx, item, episodes); err != nil {
				return nil, err
			}
		}
	}
	s.writeAudit(ctx, "subscription", identity.ExternalID, "subscribe", actor, map[string]any{
		"metadataSource": identity.MetadataSource, "mediaType": identity.MediaType, "seasonNumbers": seasonNumbers,
	})
	return result, nil
}

func (s *Service) CancelSubscriptions(ctx context.Context, identity Identity, seasonNumbers []int, actor string) ([]int, error) {
	identity, err := s.ResolveIdentity(identity)
	if err != nil {
		return nil, err
	}
	query := s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).
		Where("metadata_source = ? AND media_type = ? AND external_id = ?", identity.MetadataSource, identity.MediaType, identity.ExternalID)
	if len(seasonNumbers) > 0 {
		query = query.Where("season_number IN ?", seasonNumbers)
	}
	var rows []store.Subscription
	if err := query.Order("season_number ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	deleted := make([]int, 0, len(rows))
	subscriptionIDs := make([]int64, 0, len(rows))
	for _, row := range rows {
		deleted = append(deleted, row.SeasonNumber)
		subscriptionIDs = append(subscriptionIDs, row.ID)
	}
	if len(subscriptionIDs) == 0 {
		return deleted, nil
	}
	if actor == "" {
		actor = "管理员"
	}
	if err := s.Store.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("subscription_id IN ?", subscriptionIDs).Delete(&store.SubscriptionSource{}).Error; err != nil {
			return err
		}
		if err := tx.Where("subscription_id IN ?", subscriptionIDs).Delete(&store.InspectionTask{}).Error; err != nil {
			return err
		}
		if err := tx.Where("id IN ?", subscriptionIDs).Delete(&store.Subscription{}).Error; err != nil {
			return err
		}
		return tx.Create(&store.AuditLog{
			EntityType: "subscription",
			EntityID:   identity.ExternalID,
			Action:     "cancel",
			Actor:      actor,
			Detail:     store.JSONString(map[string]any{"seasonNumbers": deleted}),
			CreatedAt:  time.Now().UTC(),
		}).Error
	}); err != nil {
		return nil, err
	}
	return deleted, nil
}

func (s *Service) CancelSubscriptionsWithOffline(ctx context.Context, identity Identity, seasonNumbers []int, actor string, cancelOffline bool) ([]int, error) {
	resolved, err := s.ResolveIdentity(identity)
	if err != nil {
		return nil, err
	}
	var subscriptionIDs []int64
	if cancelOffline {
		query := s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).
			Where("metadata_source = ? AND media_type = ? AND external_id = ?",
				resolved.MetadataSource, resolved.MediaType, resolved.ExternalID)
		if len(seasonNumbers) > 0 {
			query = query.Where("season_number IN ?", seasonNumbers)
		}
		_ = query.Pluck("id", &subscriptionIDs).Error
	}
	deleted, err := s.CancelSubscriptions(ctx, resolved, seasonNumbers, actor)
	if err != nil {
		return deleted, err
	}
	if cancelOffline && len(subscriptionIDs) > 0 {
		if err := s.CancelRelatedOffline(ctx, 0, subscriptionIDs); err != nil {
			return deleted, err
		}
	}
	return deleted, nil
}

func (s *Service) UpdateSubscriptionTarget(ctx context.Context, identity Identity, target *int64, actor string) ([]int, error) {
	identity, err := s.ResolveIdentity(identity)
	if err != nil {
		return nil, err
	}
	var rows []store.Subscription
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ? AND status = 'active'", identity.MetadataSource, identity.MediaType, identity.ExternalID).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	seasons := make([]int, 0, len(rows))
	for _, row := range rows {
		if err := s.Store.DB.WithContext(ctx).Model(&row).Updates(map[string]any{"target_cloud_account_id": target, "updated_at": time.Now().UTC()}).Error; err != nil {
			return nil, err
		}
		seasons = append(seasons, row.SeasonNumber)
	}
	s.writeAudit(ctx, "subscription", identity.ExternalID, "update_target", actor, map[string]any{"seasons": seasons, "target": target})
	return seasons, nil
}

func (s *Service) IgnoreRemaining(ctx context.Context, subscriptionID int64, actor string) (int, error) {
	if subscriptionID <= 0 {
		return 0, NewError("VALIDATION_ERROR", "订阅 ID 不合法。")
	}
	var row store.Subscription
	if err := s.Store.DB.WithContext(ctx).First(&row, subscriptionID).Error; err != nil {
		if store.IsNotFound(err) {
			return 0, NewError("MEDIA_NOT_FOUND", "订阅不存在。")
		}
		return 0, err
	}
	if row.Status != "active" {
		return 0, NewError("VALIDATION_ERROR", "只有订阅中的季可以忽略剩余。")
	}
	hasRemaining, err := s.subscriptionHasRemaining(ctx, row)
	if err != nil {
		return 0, err
	}
	if !hasRemaining {
		return 0, NewError("VALIDATION_ERROR", "该订阅没有可忽略的剩余未入库集。")
	}
	now := time.Now().UTC()
	if actor == "" {
		actor = "管理员"
	}
	if err := s.Store.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&store.Subscription{}).
			Where("id = ? AND status = 'active'", row.ID).
			Updates(map[string]any{"status": "completed", "completion_mode": "manual", "updated_at": now})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return NewError("VALIDATION_ERROR", "该订阅状态已经变化。")
		}
		return tx.Create(&store.AuditLog{
			EntityType: "subscription", EntityID: row.ExternalID, Action: "ignore_remaining", Actor: actor,
			Detail:    store.JSONString(map[string]any{"subscriptionId": row.ID, "season": row.SeasonNumber}),
			CreatedAt: now,
		}).Error
	}); err != nil {
		return 0, err
	}
	return row.SeasonNumber, nil
}

func (s *Service) RestoreIgnored(ctx context.Context, subscriptionID int64, actor string) (int, error) {
	if subscriptionID <= 0 {
		return 0, NewError("VALIDATION_ERROR", "订阅 ID 不合法。")
	}
	var row store.Subscription
	if err := s.Store.DB.WithContext(ctx).First(&row, subscriptionID).Error; err != nil {
		if store.IsNotFound(err) {
			return 0, NewError("MEDIA_NOT_FOUND", "订阅不存在。")
		}
		return 0, err
	}
	if row.Status != "completed" || row.CompletionMode != "manual" {
		return 0, NewError("VALIDATION_ERROR", "只有手动完成的季可以撤回忽略。")
	}
	now := time.Now().UTC()
	if actor == "" {
		actor = "管理员"
	}
	if err := s.Store.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&store.Subscription{}).
			Where("id = ? AND status = 'completed' AND completion_mode = 'manual'", row.ID).
			Updates(map[string]any{"status": "active", "completion_mode": "automatic", "updated_at": now})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return NewError("VALIDATION_ERROR", "该订阅状态已经变化。")
		}
		return tx.Create(&store.AuditLog{
			EntityType: "subscription", EntityID: row.ExternalID, Action: "restore_ignored", Actor: actor,
			Detail:    store.JSONString(map[string]any{"subscriptionId": row.ID, "season": row.SeasonNumber}),
			CreatedAt: now,
		}).Error
	}); err != nil {
		return 0, err
	}
	return row.SeasonNumber, nil
}

func (s *Service) subscriptionHasRemaining(ctx context.Context, subscription store.Subscription) (bool, error) {
	if subscription.MediaType == "movie" {
		var count int64
		if err := s.Store.DB.WithContext(ctx).Model(&store.CoverageRecord{}).
			Where("metadata_source = ? AND media_type = ? AND external_id = ? AND state = 'present'",
				subscription.MetadataSource, subscription.MediaType, subscription.ExternalID).
			Count(&count).Error; err != nil {
			return false, err
		}
		return count == 0, nil
	}
	var episodes []store.Episode
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND external_id = ? AND season_number = ?",
			subscription.MetadataSource, subscription.ExternalID, subscription.SeasonNumber).
		Find(&episodes).Error; err != nil {
		return false, err
	}
	if len(episodes) == 0 {
		return true, nil
	}
	var coverage []store.CoverageRecord
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = 'tv' AND external_id = ? AND season_number = ? AND state = 'present'",
			subscription.MetadataSource, subscription.ExternalID, subscription.SeasonNumber).
		Find(&coverage).Error; err != nil {
		return false, err
	}
	complete, _ := seasonCoverageState(episodes, coverage, subscription.SeasonNumber)
	return !complete, nil
}

func (s *Service) ReconcileSeasons(ctx context.Context, identity Identity, toggles []SeasonToggle, subscriberSource, subscriberName, actor string) (*ReconcileResult, error) {
	if identity.MediaType != "tv" {
		return nil, NewError("VALIDATION_ERROR", "电影订阅不支持按季对账。")
	}
	seen := map[int]bool{}
	desired := make([]int, 0, len(toggles))
	for _, toggle := range toggles {
		if toggle.SeasonNumber < 1 || toggle.SeasonNumber > 100 || seen[toggle.SeasonNumber] {
			return nil, NewError("VALIDATION_ERROR", "订阅季号不合法。")
		}
		seen[toggle.SeasonNumber] = true
		if toggle.Subscribed {
			desired = append(desired, toggle.SeasonNumber)
		}
	}
	var existing []store.Subscription
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ? AND status IN ?", identity.MetadataSource, identity.MediaType, identity.ExternalID, []string{"active", "completed"}).
		Find(&existing).Error; err != nil {
		return nil, err
	}
	existingSet := map[int]bool{}
	for _, row := range existing {
		existingSet[row.SeasonNumber] = true
	}
	result := &ReconcileResult{}
	var create []int
	desiredSet := map[int]bool{}
	for _, season := range desired {
		desiredSet[season] = true
		if existingSet[season] {
			result.UnchangedSeasons = append(result.UnchangedSeasons, season)
		} else {
			create = append(create, season)
		}
	}
	for _, row := range existing {
		if !desiredSet[row.SeasonNumber] {
			if err := s.Store.DB.WithContext(ctx).Delete(&row).Error; err != nil {
				return nil, err
			}
			result.RemovedSeasons = append(result.RemovedSeasons, row.SeasonNumber)
		}
	}
	if len(create) > 0 {
		created, err := s.CreateSubscriptions(ctx, identity, create, nil, subscriberSource, subscriberName, actor)
		if err != nil {
			return nil, err
		}
		for _, row := range created.Subscriptions {
			result.CreatedSeasons = append(result.CreatedSeasons, row.SeasonNumber)
		}
	}
	sort.Ints(result.CreatedSeasons)
	sort.Ints(result.RemovedSeasons)
	sort.Ints(result.UnchangedSeasons)
	return result, nil
}

func (s *Service) writeAudit(ctx context.Context, entityType, entityID, action, actor string, detail map[string]any) {
	if actor == "" {
		actor = "管理员"
	}
	_ = s.Store.DB.WithContext(ctx).Create(&store.AuditLog{
		EntityType: entityType, EntityID: entityID, Action: action, Actor: actor,
		Detail: store.JSONString(detail), CreatedAt: time.Now().UTC(),
	}).Error
}

func stringPtr(value string) *string {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	return &value
}

func intPtr(value int) *int { return &value }

func decodeStringArray(raw string) []string {
	var values []string
	if err := json.Unmarshal([]byte(raw), &values); err != nil {
		return nil
	}
	return values
}

func decodeIntArray(raw string) []int {
	var values []int
	if err := json.Unmarshal([]byte(raw), &values); err != nil {
		return nil
	}
	return values
}

func isAired(airDate *string, today string) bool {
	return airDate != nil && *airDate != "" && *airDate <= today
}

func isMovieReleased(releaseDate *string, today string) bool {
	return releaseDate != nil && *releaseDate != "" && *releaseDate <= today
}

func subscriptionShouldComplete(mediaType string, releaseDate *string, episodes []store.Episode, coverage []store.CoverageRecord, seasonNumber int, today string, episodeSetComplete bool) bool {
	if mediaType == "movie" {
		if !isMovieReleased(releaseDate, today) {
			return false
		}
		for _, record := range coverage {
			if record.SeasonNumber == 0 && record.EpisodeNumber == 0 && record.State == "present" {
				return true
			}
		}
		return false
	}
	if !episodeSetComplete {
		return false
	}
	complete, hasEpisodes := seasonCoverageState(episodes, coverage, seasonNumber)
	return hasEpisodes && complete
}

func seasonCoverageState(episodes []store.Episode, coverage []store.CoverageRecord, seasonNumber int) (bool, bool) {
	covered := map[string]bool{}
	for _, record := range coverage {
		if record.State == "present" {
			covered[fmt.Sprintf("%d:%d", record.SeasonNumber, record.EpisodeNumber)] = true
		}
	}
	seen := map[int]bool{}
	complete := true
	for _, episode := range episodes {
		if episode.SeasonNumber != seasonNumber || episode.EpisodeNumber <= 0 || seen[episode.EpisodeNumber] {
			continue
		}
		seen[episode.EpisodeNumber] = true
		if !covered[fmt.Sprintf("%d:%d", episode.SeasonNumber, episode.EpisodeNumber)] {
			complete = false
		}
	}
	return complete, len(seen) > 0
}

func todayInZone(_ *time.Location) string { return time.Now().Format("2006-01-02") }

func (s *Service) Catalog(ctx context.Context, options CatalogQuery) ([]CatalogEntry, error) {
	if options.OnlySubscribed {
		return s.subscribedCatalog(ctx, options)
	}
	return s.mediaCatalog(ctx, options)
}

func (s *Service) mediaCatalog(ctx context.Context, options CatalogQuery) ([]CatalogEntry, error) {
	limit := options.Limit
	if limit <= 0 || limit > 300 {
		limit = 200
	}
	var items []store.MediaItem
	query := s.Store.DB.WithContext(ctx).Model(&store.MediaItem{})
	if options.Query != "" {
		query = query.Where("lower(title) LIKE ?", "%"+strings.ToLower(options.Query)+"%")
	}
	if options.MetadataSource != "" {
		query = query.Where("metadata_source = ?", options.MetadataSource)
	}
	if options.ExternalID != "" {
		query = query.Where("external_id = ?", options.ExternalID)
	}
	if options.MediaType != "" {
		query = query.Where("media_type = ?", options.MediaType)
	}
	query = query.Where(`NOT EXISTS (
		SELECT 1
		FROM media_external_link link
		JOIN media_item canonical
		  ON canonical.metadata_source = link.canonical_metadata_source
		 AND canonical.media_type = link.media_type
		 AND canonical.external_id = link.canonical_external_id
		WHERE link.metadata_source = media_item.metadata_source
		  AND link.media_type = media_item.media_type
		  AND link.external_id = media_item.external_id
		  AND link.link_status = 'linked'
		  AND canonical.id <> media_item.id
	)`)
	if err := query.Order("updated_at desc").Limit(limit).Find(&items).Error; err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return []CatalogEntry{}, nil
	}

	itemByKey := map[catalogIdentity]*store.MediaItem{}
	for index := range items {
		itemByKey[newCatalogIdentity(items[index].MetadataSource, items[index].ExternalID, items[index].MediaType)] = &items[index]
	}
	var subscriptions []store.Subscription
	if err := s.Store.DB.WithContext(ctx).Where("status IN ?", []string{"active", "completed", "cancelled"}).Find(&subscriptions).Error; err != nil {
		return nil, err
	}
	var episodes []store.Episode
	if err := s.Store.DB.WithContext(ctx).Find(&episodes).Error; err != nil {
		return nil, err
	}
	var coverage []store.CoverageRecord
	if err := s.Store.DB.WithContext(ctx).Find(&coverage).Error; err != nil {
		return nil, err
	}
	var accounts []store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).Find(&accounts).Error; err != nil {
		return nil, err
	}
	accountName := map[int64]string{}
	for _, account := range accounts {
		accountName[account.ID] = account.DisplayName
	}
	subsByMedia := map[catalogIdentity][]store.Subscription{}
	for _, row := range subscriptions {
		key := newCatalogIdentity(row.MetadataSource, row.ExternalID, row.MediaType)
		if _, ok := itemByKey[key]; ok {
			subsByMedia[key] = append(subsByMedia[key], row)
		}
	}
	episodesByMedia := map[catalogIdentity][]store.Episode{}
	for _, row := range episodes {
		key := newCatalogIdentity(row.MetadataSource, row.ExternalID, "tv")
		episodesByMedia[key] = append(episodesByMedia[key], row)
	}
	coverageByMedia := map[catalogIdentity][]store.CoverageRecord{}
	for _, row := range coverage {
		key := newCatalogIdentity(row.MetadataSource, row.ExternalID, row.MediaType)
		coverageByMedia[key] = append(coverageByMedia[key], row)
	}
	today := todayInZone(s.Config.TimeZone)
	output := make([]CatalogEntry, 0, len(items))
	for index := range items {
		item := &items[index]
		key := newCatalogIdentity(item.MetadataSource, item.ExternalID, item.MediaType)
		entry := buildCatalogEntry(item, subsByMedia[key], episodesByMedia[key], coverageByMedia[key], accountName, today)
		output = append(output, entry)
	}
	return output, nil
}

func (s *Service) subscribedCatalog(ctx context.Context, options CatalogQuery) ([]CatalogEntry, error) {
	limit := options.Limit
	if limit <= 0 || limit > 300 {
		limit = 200
	}
	keyQuery := s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).
		Where("status IN ?", []string{"active", "completed"})
	if options.Query != "" {
		keyQuery = keyQuery.Where("lower(title) LIKE ?", "%"+strings.ToLower(options.Query)+"%")
	}
	if options.MetadataSource != "" {
		keyQuery = keyQuery.Where("metadata_source = ?", options.MetadataSource)
	}
	if options.ExternalID != "" {
		keyQuery = keyQuery.Where("external_id = ?", options.ExternalID)
	}
	if options.MediaType != "" {
		keyQuery = keyQuery.Where("media_type = ?", options.MediaType)
	}
	var keyRows []store.Subscription
	if err := keyQuery.Order("created_at desc, id desc").Find(&keyRows).Error; err != nil {
		return nil, err
	}
	keys := make([]catalogIdentity, 0, minInt(len(keyRows), limit))
	seenKeys := map[catalogIdentity]bool{}
	for _, row := range keyRows {
		key := newCatalogIdentity(row.MetadataSource, row.ExternalID, row.MediaType)
		if seenKeys[key] {
			continue
		}
		seenKeys[key] = true
		keys = append(keys, key)
		if len(keys) >= limit {
			break
		}
	}
	if len(keys) == 0 {
		return []CatalogEntry{}, nil
	}

	selectedWhere, selectedArgs := catalogIdentityWhere(keys)
	var subscriptions []store.Subscription
	if err := s.Store.DB.WithContext(ctx).
		Where("status IN ?", []string{"active", "completed"}).
		Where(selectedWhere, selectedArgs...).
		Order("created_at asc, id asc").
		Find(&subscriptions).Error; err != nil {
		return nil, err
	}

	linksByKey, mappingsByLinkID, err := s.loadCatalogLinks(ctx, keys)
	if err != nil {
		return nil, err
	}
	canonicalSubscriptions := map[catalogIdentity][]store.Subscription{}
	for _, row := range subscriptions {
		if row.MetadataSource != "tmdb" {
			continue
		}
		key := newCatalogIdentity(row.MetadataSource, row.ExternalID, row.MediaType)
		canonicalSubscriptions[key] = append(canonicalSubscriptions[key], row)
	}

	visibleSubscriptions := map[catalogIdentity][]store.Subscription{}
	visibleKeySet := map[catalogIdentity]bool{}
	for _, row := range subscriptions {
		key := newCatalogIdentity(row.MetadataSource, row.ExternalID, row.MediaType)
		if row.MetadataSource != "tmdb" {
			link, ok := linksByKey[key]
			if ok && link.LinkStatus == "linked" && link.CanonicalExternalID != nil {
				canonicalExternalID := strings.TrimSpace(*link.CanonicalExternalID)
				if canonicalExternalID != "" {
					canonicalKey := newCatalogIdentity("tmdb", canonicalExternalID, row.MediaType)
					canonicalRows := canonicalSubscriptions[canonicalKey]
					if len(canonicalRows) > 0 {
						if row.MediaType == "movie" {
							continue
						}
						mappedSeasons := canonicalSeasonsForSourceSeason(mappingsByLinkID[link.ID], row.SeasonNumber)
						if containsSubscribedSeason(canonicalRows, mappedSeasons) {
							continue
						}
					}
				}
			}
		}
		visibleSubscriptions[key] = append(visibleSubscriptions[key], row)
		visibleKeySet[key] = true
	}
	visibleKeys := make([]catalogIdentity, 0, len(keys))
	for _, key := range keys {
		if visibleKeySet[key] {
			visibleKeys = append(visibleKeys, key)
		}
	}
	if len(visibleKeys) == 0 {
		return []CatalogEntry{}, nil
	}

	visibleWhere, visibleArgs := catalogIdentityWhere(visibleKeys)
	var mediaItems []store.MediaItem
	if err := s.Store.DB.WithContext(ctx).Where(visibleWhere, visibleArgs...).Find(&mediaItems).Error; err != nil {
		return nil, err
	}
	mediaByKey := map[catalogIdentity]store.MediaItem{}
	for _, item := range mediaItems {
		mediaByKey[newCatalogIdentity(item.MetadataSource, item.ExternalID, item.MediaType)] = item
	}
	var cacheRows []store.MetadataCache
	if err := s.Store.DB.WithContext(ctx).
		Where("season_number IS NULL").
		Where(visibleWhere, visibleArgs...).
		Order("fetched_at desc").
		Find(&cacheRows).Error; err != nil {
		return nil, err
	}
	detailsByKey := map[catalogIdentity]*MetadataDetail{}
	for _, row := range cacheRows {
		key := newCatalogIdentity(row.MetadataSource, row.ExternalID, row.MediaType)
		if _, ok := detailsByKey[key]; ok {
			continue
		}
		var detail MetadataDetail
		if err := json.Unmarshal([]byte(row.Payload), &detail); err == nil {
			detailsByKey[key] = &detail
		}
	}
	var episodes []store.Episode
	if err := s.Store.DB.WithContext(ctx).Find(&episodes).Error; err != nil {
		return nil, err
	}
	var coverage []store.CoverageRecord
	if err := s.Store.DB.WithContext(ctx).Find(&coverage).Error; err != nil {
		return nil, err
	}
	var accounts []store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).Find(&accounts).Error; err != nil {
		return nil, err
	}
	accountNames := map[int64]string{}
	for _, account := range accounts {
		accountNames[account.ID] = account.DisplayName
	}
	episodesByKey := map[catalogIdentity][]store.Episode{}
	for _, row := range episodes {
		key := newCatalogIdentity(row.MetadataSource, row.ExternalID, "tv")
		episodesByKey[key] = append(episodesByKey[key], row)
	}
	coverageByKey := map[catalogIdentity][]store.CoverageRecord{}
	for _, row := range coverage {
		key := newCatalogIdentity(row.MetadataSource, row.ExternalID, row.MediaType)
		coverageByKey[key] = append(coverageByKey[key], row)
	}

	today := todayInZone(s.Config.TimeZone)
	output := make([]CatalogEntry, 0, len(visibleKeys))
	for _, key := range visibleKeys {
		subs := visibleSubscriptions[key]
		item, ok := mediaByKey[key]
		if !ok {
			item = fallbackCatalogMediaItem(key, detailsByKey[key], subs)
		}
		output = append(output, buildCatalogEntry(&item, subs, episodesByKey[key], coverageByKey[key], accountNames, today))
	}
	return output, nil
}

type catalogIdentity struct {
	metadataSource string
	externalID     string
	mediaType      string
}

func newCatalogIdentity(metadataSource, externalID, mediaType string) catalogIdentity {
	return catalogIdentity{metadataSource: metadataSource, externalID: externalID, mediaType: mediaType}
}

func catalogIdentityWhere(keys []catalogIdentity) (string, []any) {
	parts := make([]string, 0, len(keys))
	args := make([]any, 0, len(keys)*3)
	for _, key := range keys {
		parts = append(parts, "(metadata_source = ? AND media_type = ? AND external_id = ?)")
		args = append(args, key.metadataSource, key.mediaType, key.externalID)
	}
	if len(parts) == 0 {
		return "1 = 0", nil
	}
	return strings.Join(parts, " OR "), args
}

func (s *Service) loadCatalogLinks(ctx context.Context, keys []catalogIdentity) (map[catalogIdentity]store.MediaExternalLink, map[int64][]SeasonMapping, error) {
	linksByKey := map[catalogIdentity]store.MediaExternalLink{}
	mappingsByLinkID := map[int64][]SeasonMapping{}
	sourceKeys := make([]catalogIdentity, 0, len(keys))
	for _, key := range keys {
		if key.metadataSource != "tmdb" {
			sourceKeys = append(sourceKeys, key)
		}
	}
	if len(sourceKeys) == 0 {
		return linksByKey, mappingsByLinkID, nil
	}
	where, args := catalogIdentityWhere(sourceKeys)
	var links []store.MediaExternalLink
	if err := s.Store.DB.WithContext(ctx).
		Where("link_status = ?", "linked").
		Where(where, args...).
		Find(&links).Error; err != nil {
		return nil, nil, err
	}
	linkIDs := make([]int64, 0, len(links))
	for _, link := range links {
		key := newCatalogIdentity(link.MetadataSource, link.ExternalID, link.MediaType)
		linksByKey[key] = link
		linkIDs = append(linkIDs, link.ID)
	}
	if len(linkIDs) == 0 {
		return linksByKey, mappingsByLinkID, nil
	}
	var seasonRows []store.MediaSeasonLink
	if err := s.Store.DB.WithContext(ctx).
		Where("media_external_link_id IN ?", linkIDs).
		Order("source_season_number, canonical_season_number").
		Find(&seasonRows).Error; err != nil {
		return nil, nil, err
	}
	grouped := map[int64]map[int][]int{}
	for _, row := range seasonRows {
		if grouped[row.MediaExternalLinkID] == nil {
			grouped[row.MediaExternalLinkID] = map[int][]int{}
		}
		grouped[row.MediaExternalLinkID][row.SourceSeasonNumber] = append(
			grouped[row.MediaExternalLinkID][row.SourceSeasonNumber],
			row.CanonicalSeasonNumber,
		)
	}
	for linkID, bySource := range grouped {
		sourceSeasons := make([]int, 0, len(bySource))
		for sourceSeason := range bySource {
			sourceSeasons = append(sourceSeasons, sourceSeason)
		}
		sort.Ints(sourceSeasons)
		mappings := make([]SeasonMapping, 0, len(sourceSeasons))
		for _, sourceSeason := range sourceSeasons {
			canonicalSeasons := bySource[sourceSeason]
			sort.Ints(canonicalSeasons)
			mappings = append(mappings, SeasonMapping{
				SourceSeasonNumber:     sourceSeason,
				CanonicalSeasonNumbers: canonicalSeasons,
			})
		}
		mappingsByLinkID[linkID] = mappings
	}
	return linksByKey, mappingsByLinkID, nil
}

func canonicalSeasonsForSourceSeason(mappings []SeasonMapping, sourceSeason int) []int {
	for _, mapping := range mappings {
		if mapping.SourceSeasonNumber == sourceSeason {
			return mapping.CanonicalSeasonNumbers
		}
	}
	return nil
}

func containsSubscribedSeason(rows []store.Subscription, seasons []int) bool {
	if len(seasons) == 0 {
		return false
	}
	wanted := map[int]bool{}
	for _, season := range seasons {
		wanted[season] = true
	}
	for _, row := range rows {
		if wanted[row.SeasonNumber] {
			return true
		}
	}
	return false
}

func fallbackCatalogMediaItem(key catalogIdentity, detail *MetadataDetail, subs []store.Subscription) store.MediaItem {
	title := "未知作品"
	var year *int
	var posterPath *string
	var backdropPath *string
	overview := ""
	metadataStatus := ""
	var releaseDate *string
	if detail != nil {
		if detail.Title != "" {
			title = detail.Title
		}
		year = detail.Year
		posterPath = detail.PosterPath
		backdropPath = detail.BackdropPath
		overview = detail.Overview
		metadataStatus = detail.Status
		releaseDate = detail.ReleaseDate
	}
	if title == "未知作品" && len(subs) > 0 {
		title = subs[0].Title
		year = subs[0].Year
	}
	directory := "待入库"
	return store.MediaItem{
		MetadataSource: key.metadataSource, ExternalID: key.externalID, MediaType: key.mediaType,
		Title: title, Year: year, PosterPath: posterPath, BackdropPath: backdropPath,
		Overview: overview, Status: "subscribed", MetadataStatus: metadataStatus,
		ReleaseDate: releaseDate, CustomDirectoryPath: &directory,
	}
}

func minInt(left, right int) int {
	if left < right {
		return left
	}
	return right
}

type CatalogQuery struct {
	Query          string
	MetadataSource string
	ExternalID     string
	MediaType      string
	OnlySubscribed bool
	Limit          int
}

func buildCatalogEntry(item *store.MediaItem, subs []store.Subscription, episodes []store.Episode, coverage []store.CoverageRecord, accountNames map[int64]string, today string) CatalogEntry {
	active := false
	completed := false
	for _, row := range subs {
		if row.Status == "active" {
			active = true
		}
		if row.Status == "completed" {
			completed = true
		}
	}
	var status *string
	if active {
		value := "active"
		status = &value
	} else if completed {
		value := "completed"
		status = &value
	} else if len(subs) > 0 {
		value := "cancelled"
		status = &value
	}
	seasonSet := map[int]bool{}
	if item.MediaType == "movie" {
		seasonSet[0] = true
	} else {
		for _, episode := range episodes {
			seasonSet[episode.SeasonNumber] = true
		}
		for _, sub := range subs {
			seasonSet[sub.SeasonNumber] = true
		}
		for _, record := range coverage {
			seasonSet[record.SeasonNumber] = true
		}
		if len(seasonSet) == 0 {
			seasonSet[1] = true
		}
	}
	var seasonNumbers []int
	for season := range seasonSet {
		seasonNumbers = append(seasonNumbers, season)
	}
	sort.Ints(seasonNumbers)
	seasons := make([]SubscriptionSeasonSummary, 0, len(seasonNumbers))
	for _, season := range seasonNumbers {
		summary := SubscriptionSeasonSummary{SeasonNumber: season}
		var current *store.Subscription
		for index := range subs {
			if subs[index].SeasonNumber != season {
				continue
			}
			if subs[index].Status == "active" {
				current = &subs[index]
				break
			}
			if subs[index].Status == "completed" {
				current = &subs[index]
			}
		}
		if current == nil && len(subs) > 0 {
			for index := range subs {
				if subs[index].SeasonNumber == season {
					current = &subs[index]
				}
			}
		}
		if current != nil {
			summary.SubscriptionStatus = &current.Status
			summary.CompletionMode = &current.CompletionMode
			summary.TargetAccountID = current.TargetCloudAccountID
			if current.TargetCloudAccountID != nil {
				if name, ok := accountNames[*current.TargetCloudAccountID]; ok {
					summary.TargetAccountName = &name
				}
			}
			summary.SubscriberSource = &current.SubscriberSource
			summary.SubscriberName = current.SubscriberName
		}
		if item.MediaType == "movie" {
			aired := isAired(item.ReleaseDate, today)
			covered := len(coverage) > 0
			summary.TotalEpisodes = 1
			if aired {
				summary.AiredEpisodes = 1
			}
			if covered {
				summary.CoveredEpisodes = 1
				if aired {
					summary.CoveredAiredEpisodes = 1
				}
			}
		} else {
			var seasonEpisodes []store.Episode
			for _, episode := range episodes {
				if episode.SeasonNumber == season {
					seasonEpisodes = append(seasonEpisodes, episode)
				}
			}
			var seasonCoverage []store.CoverageRecord
			for _, record := range coverage {
				if record.SeasonNumber == season {
					seasonCoverage = append(seasonCoverage, record)
				}
			}
			airedMap := map[string]bool{}
			for _, episode := range seasonEpisodes {
				if isAired(episode.AirDate, today) {
					summary.AiredEpisodes++
					airedMap[fmt.Sprintf("%d:%d", episode.SeasonNumber, episode.EpisodeNumber)] = true
				}
			}
			coveredMap := map[string]bool{}
			for _, record := range seasonCoverage {
				key := fmt.Sprintf("%d:%d", record.SeasonNumber, record.EpisodeNumber)
				coveredMap[key] = true
				if airedMap[key] {
					summary.CoveredAiredEpisodes++
				}
			}
			summary.TotalEpisodes = len(seasonEpisodes)
			summary.CoveredEpisodes = len(seasonCoverage)
			if current != nil && current.CompletionMode == "manual" {
				for _, episode := range seasonEpisodes {
					key := fmt.Sprintf("%d:%d", episode.SeasonNumber, episode.EpisodeNumber)
					if !coveredMap[key] {
						summary.IgnoredEpisodes++
						if airedMap[key] {
							summary.IgnoredAiredEpisodes++
						}
					}
				}
			}
		}
		seasons = append(seasons, summary)
	}
	distribution := map[int64]*AccountDistribution{}
	for _, record := range coverage {
		value := distribution[record.CloudAccountID]
		if value == nil {
			value = &AccountDistribution{AccountID: record.CloudAccountID, AccountName: accountNames[record.CloudAccountID]}
			distribution[record.CloudAccountID] = value
		}
		value.Episodes++
	}
	distributionList := make([]AccountDistribution, 0, len(distribution))
	for _, value := range distribution {
		distributionList = append(distributionList, *value)
	}
	sort.Slice(distributionList, func(i, j int) bool { return distributionList[i].Episodes > distributionList[j].Episodes })
	directory := "未分类"
	if item.CustomDirectoryPath != nil && *item.CustomDirectoryPath != "" {
		directory = *item.CustomDirectoryPath
	}
	inLibrary := len(coverage) > 0 || item.Status == "in_library" || item.Status == "available"
	var mediaItemID *int64
	if inLibrary {
		id := item.ID
		mediaItemID = &id
	}
	return CatalogEntry{
		MediaItemID: mediaItemID, MetadataSource: item.MetadataSource, ExternalID: item.ExternalID,
		MediaType: item.MediaType, Title: item.Title, Year: item.Year, PosterPath: item.PosterPath,
		BackdropPath: item.BackdropPath, Overview: item.Overview, DirectoryPath: directory,
		DirectoryName: directoryName(directory), Status: item.Status, MetadataStatus: item.MetadataStatus,
		ReleaseDate: item.ReleaseDate, Seasons: seasons, AccountDistribution: distributionList,
		SubscriptionStatus: status, InLibrary: inLibrary,
	}
}

func directoryName(path string) string {
	parts := strings.FieldsFunc(path, func(r rune) bool { return r == '/' || r == '\\' })
	if len(parts) == 0 {
		return path
	}
	return parts[len(parts)-1]
}

func (s *Service) CatalogEntry(ctx context.Context, identity Identity) (*CatalogEntry, error) {
	entries, err := s.Catalog(ctx, CatalogQuery{MetadataSource: identity.MetadataSource, ExternalID: identity.ExternalID, MediaType: identity.MediaType, Limit: 1})
	if err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		return nil, nil
	}
	return &entries[0], nil
}

func (s *Service) EpisodeStates(ctx context.Context, identity Identity) ([]EpisodeState, error) {
	if identity.MediaType != "tv" {
		return []EpisodeState{}, nil
	}
	var episodes []store.Episode
	if err := s.Store.DB.WithContext(ctx).Where("metadata_source = ? AND external_id = ?", identity.MetadataSource, identity.ExternalID).Order("season_number, episode_number").Find(&episodes).Error; err != nil {
		return nil, err
	}
	var coverage []store.CoverageRecord
	if err := s.Store.DB.WithContext(ctx).Where("metadata_source = ? AND external_id = ? AND media_type = 'tv'", identity.MetadataSource, identity.ExternalID).Find(&coverage).Error; err != nil {
		return nil, err
	}
	var accounts []store.CloudAccount
	_ = s.Store.DB.WithContext(ctx).Find(&accounts).Error
	names := map[int64]string{}
	for _, account := range accounts {
		names[account.ID] = account.DisplayName
	}
	var subs []store.Subscription
	_ = s.Store.DB.WithContext(ctx).Where("metadata_source = ? AND external_id = ? AND media_type = 'tv'", identity.MetadataSource, identity.ExternalID).Find(&subs).Error
	manualSeasons := map[int]bool{}
	for _, sub := range subs {
		if sub.CompletionMode == "manual" {
			manualSeasons[sub.SeasonNumber] = true
		}
	}
	coverageMap := map[string]store.CoverageRecord{}
	for _, record := range coverage {
		coverageMap[fmt.Sprintf("%d:%d", record.SeasonNumber, record.EpisodeNumber)] = record
	}
	activeOffline := map[string]bool{}
	var offlineTargets []store.OfflineTarget
	_ = s.Store.DB.WithContext(ctx).Where("metadata_source = ? AND media_type = 'tv' AND external_id = ?",
		identity.MetadataSource, identity.ExternalID).Find(&offlineTargets).Error
	for _, target := range offlineTargets {
		activeOffline[fmt.Sprintf("%d:%d", target.SeasonNumber, target.EpisodeNumber)] = true
	}
	today := todayInZone(s.Config.TimeZone)
	output := make([]EpisodeState, 0, len(episodes))
	for _, episode := range episodes {
		state := "missing"
		var accountName *string
		if record, ok := coverageMap[fmt.Sprintf("%d:%d", episode.SeasonNumber, episode.EpisodeNumber)]; ok {
			state = "covered"
			if name, ok := names[record.CloudAccountID]; ok {
				accountName = &name
			}
		} else if activeOffline[fmt.Sprintf("%d:%d", episode.SeasonNumber, episode.EpisodeNumber)] {
			state = "downloading"
		} else if manualSeasons[episode.SeasonNumber] {
			state = "ignored"
		} else if !isAired(episode.AirDate, today) {
			state = "unaired"
		}
		output = append(output, EpisodeState{
			MetadataSource: episode.MetadataSource, ExternalID: episode.ExternalID,
			SeasonNumber: episode.SeasonNumber, EpisodeNumber: episode.EpisodeNumber,
			Title: episode.Title, AirDate: episode.AirDate, Runtime: episode.Runtime,
			State: state, AccountName: accountName,
		})
	}
	return output, nil
}

func (s *Service) SubscriptionOptions(ctx context.Context, identity Identity) (map[string]any, error) {
	identity, err := s.ResolveIdentity(identity)
	if err != nil {
		return nil, err
	}
	status, err := s.MediaStatus(ctx, identity)
	if err != nil {
		return nil, err
	}
	existingSeasonSet := map[int]bool{}
	for _, season := range status.SubscribedSeasons {
		existingSeasonSet[season] = true
	}
	existingSeasons := make([]int, 0, len(existingSeasonSet))
	for season := range existingSeasonSet {
		existingSeasons = append(existingSeasons, season)
	}
	sort.Ints(existingSeasons)

	if identity.MediaType == "movie" {
		detail, err := s.MetadataDetail(ctx, identity.MetadataSource, identity.MediaType, identity.ExternalID)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"title": detail.Title, "year": detail.Year,
			"posterUrl": s.ImageURL(ctx, identity.MetadataSource, detail.PosterPath, "small"),
			"seasons":   []map[string]any{}, "warning": nil, "subscribed": status.Subscribed,
		}, nil
	}

	detail, err := s.MetadataDetail(ctx, identity.MetadataSource, identity.MediaType, identity.ExternalID)
	if err != nil {
		if len(existingSeasons) == 0 {
			return nil, err
		}
		title := identity.ExternalID
		var year *int
		if len(status.Subscriptions) > 0 {
			title = status.Subscriptions[0].Title
			year = status.Subscriptions[0].Year
		}
		seasons := make([]map[string]any, 0, len(existingSeasons))
		for _, seasonNumber := range existingSeasons {
			seasons = append(seasons, map[string]any{
				"seasonNumber": seasonNumber, "title": fmt.Sprintf("第 %d 季", seasonNumber),
				"episodeCount": 0, "airDate": nil, "subscribed": true,
			})
		}
		warning := "季信息暂时无法解析，仅显示已订阅季。"
		if appErr := AsAppError(err); appErr != nil {
			warning = appErr.Message
		}
		return map[string]any{
			"title": title, "year": year, "posterUrl": nil,
			"seasons": seasons, "warning": warning, "subscribed": status.Subscribed,
		}, nil
	}

	seasons := make([]map[string]any, 0, len(detail.Seasons))
	resolvedSeasons := map[int]bool{}
	for _, season := range detail.Seasons {
		if season.SeasonNumber <= 0 || season.EpisodeCount <= 0 {
			continue
		}
		resolvedSeasons[season.SeasonNumber] = true
		seasons = append(seasons, map[string]any{
			"seasonNumber": season.SeasonNumber, "title": season.Title, "episodeCount": season.EpisodeCount,
			"airDate": season.AirDate, "subscribed": existingSeasonSet[season.SeasonNumber],
		})
	}
	for _, seasonNumber := range existingSeasons {
		if resolvedSeasons[seasonNumber] {
			continue
		}
		seasons = append(seasons, map[string]any{
			"seasonNumber": seasonNumber, "title": fmt.Sprintf("第 %d 季", seasonNumber),
			"episodeCount": 0, "airDate": nil, "subscribed": true,
		})
	}
	sort.Slice(seasons, func(i, j int) bool {
		return seasons[i]["seasonNumber"].(int) < seasons[j]["seasonNumber"].(int)
	})
	return map[string]any{
		"title": detail.Title, "year": detail.Year,
		"posterUrl": s.ImageURL(ctx, identity.MetadataSource, detail.PosterPath, "small"),
		"seasons":   seasons, "warning": nil, "subscribed": status.Subscribed,
	}, nil
}

func (s *Service) ActiveSubscriptionMap(ctx context.Context) (map[string]map[string]any, error) {
	var rows []store.Subscription
	if err := s.Store.DB.WithContext(ctx).Where("status = 'active'").Find(&rows).Error; err != nil {
		return nil, err
	}
	output := map[string]map[string]any{}
	for _, row := range rows {
		key := row.MetadataSource + ":" + row.MediaType + ":" + row.ExternalID
		value := output[key]
		if value == nil {
			value = map[string]any{"seasons": []int{}, "targetAccountId": row.TargetCloudAccountID}
		}
		value["seasons"] = append(value["seasons"].([]int), row.SeasonNumber)
		output[key] = value
	}
	return output, nil
}

func (s *Service) UpdateMediaDirectory(ctx context.Context, itemID int64, path string) error {
	if strings.TrimSpace(path) == "" {
		return NewError("VALIDATION_ERROR", "目录不能为空。")
	}
	return s.Store.DB.WithContext(ctx).Model(&store.MediaItem{}).Where("id = ?", itemID).Updates(map[string]any{"custom_directory_path": path, "updated_at": time.Now().UTC()}).Error
}

func (s *Service) DB() *gorm.DB { return s.Store.DB }

var _ = errors.New
