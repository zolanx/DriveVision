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
	if err := s.Store.DB.WithContext(ctx).Create(&item).Error; err != nil {
		return nil, err
	}
	return &item, nil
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
		for _, season := range seasonNumbers {
			episodes, err := s.MetadataSeason(ctx, identity.MetadataSource, identity.ExternalID, season)
			if err != nil {
				return nil, err
			}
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
	if err := query.Find(&rows).Error; err != nil {
		return nil, err
	}
	deleted := make([]int, 0, len(rows))
	for _, row := range rows {
		if row.Status != "active" {
			continue
		}
		if err := s.Store.DB.WithContext(ctx).Delete(&row).Error; err != nil {
			return nil, err
		}
		deleted = append(deleted, row.SeasonNumber)
	}
	s.writeAudit(ctx, "subscription", identity.ExternalID, "cancel", actor, map[string]any{"seasonNumbers": deleted})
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

func (s *Service) IgnoreRemaining(ctx context.Context, identity Identity, seasonNumber *int, actor string) ([]int, error) {
	identity, err := s.ResolveIdentity(identity)
	if err != nil {
		return nil, err
	}
	query := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ? AND status = 'active'", identity.MetadataSource, identity.MediaType, identity.ExternalID)
	if seasonNumber != nil {
		query = query.Where("season_number = ?", *seasonNumber)
	}
	var rows []store.Subscription
	if err := query.Find(&rows).Error; err != nil {
		return nil, err
	}
	seasons := make([]int, 0, len(rows))
	now := time.Now().UTC()
	for _, row := range rows {
		if err := s.Store.DB.WithContext(ctx).Model(&row).Updates(map[string]any{
			"status": "completed", "completion_mode": "manual", "updated_at": now,
		}).Error; err != nil {
			return nil, err
		}
		seasons = append(seasons, row.SeasonNumber)
	}
	s.writeAudit(ctx, "subscription", identity.ExternalID, "ignore_remaining", actor, map[string]any{"seasons": seasons})
	return seasons, nil
}

func (s *Service) RestoreIgnored(ctx context.Context, identity Identity, actor string) ([]int, error) {
	identity, err := s.ResolveIdentity(identity)
	if err != nil {
		return nil, err
	}
	var rows []store.Subscription
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ? AND status = 'completed' AND completion_mode = 'manual'", identity.MetadataSource, identity.MediaType, identity.ExternalID).
		Find(&rows).Error; err != nil {
		return nil, err
	}
	seasons := make([]int, 0, len(rows))
	for _, row := range rows {
		if err := s.Store.DB.WithContext(ctx).Model(&row).Updates(map[string]any{
			"status": "active", "completion_mode": "automatic", "updated_at": time.Now().UTC(),
		}).Error; err != nil {
			return nil, err
		}
		seasons = append(seasons, row.SeasonNumber)
	}
	s.writeAudit(ctx, "subscription", identity.ExternalID, "restore_ignored", actor, map[string]any{"seasons": seasons})
	return seasons, nil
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

func todayInZone(_ *time.Location) string { return time.Now().Format("2006-01-02") }

func (s *Service) Catalog(ctx context.Context, options CatalogQuery) ([]CatalogEntry, error) {
	limit := options.Limit
	if limit <= 0 || limit > 300 {
		limit = 200
	}
	type mediaRow struct {
		store.MediaItem
		InLibrary bool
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
	if options.OnlySubscribed {
		subQuery := s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).
			Select("metadata_source, external_id, media_type").
			Where("status IN ?", []string{"active", "completed"}).Group("metadata_source, external_id, media_type")
		query = query.Where("(metadata_source, external_id, media_type) IN (?)", subQuery)
	}
	if err := query.Order("updated_at desc").Limit(limit).Find(&items).Error; err != nil {
		return nil, err
	}
	if options.OnlySubscribed && len(items) == 0 {
		var subs []store.Subscription
		q := s.Store.DB.WithContext(ctx).Where("status IN ?", []string{"active", "completed"})
		if options.Query != "" {
			q = q.Where("lower(title) LIKE ?", "%"+strings.ToLower(options.Query)+"%")
		}
		if options.MetadataSource != "" {
			q = q.Where("metadata_source = ?", options.MetadataSource)
		}
		if options.ExternalID != "" {
			q = q.Where("external_id = ?", options.ExternalID)
		}
		if options.MediaType != "" {
			q = q.Where("media_type = ?", options.MediaType)
		}
		if err := q.Order("updated_at desc").Find(&subs).Error; err != nil {
			return nil, err
		}
		seen := map[string]struct{}{}
		for _, sub := range subs {
			key := sub.MetadataSource + "\x00" + sub.ExternalID + "\x00" + sub.MediaType
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			items = append(items, store.MediaItem{
				MetadataSource: sub.MetadataSource, ExternalID: sub.ExternalID, MediaType: sub.MediaType,
				Title: sub.Title, Year: sub.Year, Status: "subscribed", Overview: "",
			})
		}
	}
	if len(items) == 0 {
		return []CatalogEntry{}, nil
	}

	type identityKey struct{ source, external, mediaType string }
	keyOf := func(source, external, mediaType string) identityKey { return identityKey{source, external, mediaType} }
	itemByKey := map[identityKey]*store.MediaItem{}
	for index := range items {
		itemByKey[keyOf(items[index].MetadataSource, items[index].ExternalID, items[index].MediaType)] = &items[index]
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
	subsByMedia := map[identityKey][]store.Subscription{}
	for _, row := range subscriptions {
		key := keyOf(row.MetadataSource, row.ExternalID, row.MediaType)
		if _, ok := itemByKey[key]; ok {
			subsByMedia[key] = append(subsByMedia[key], row)
		}
	}
	episodesByMedia := map[identityKey][]store.Episode{}
	for _, row := range episodes {
		key := keyOf(row.MetadataSource, row.ExternalID, "tv")
		episodesByMedia[key] = append(episodesByMedia[key], row)
	}
	coverageByMedia := map[identityKey][]store.CoverageRecord{}
	for _, row := range coverage {
		key := keyOf(row.MetadataSource, row.ExternalID, row.MediaType)
		coverageByMedia[key] = append(coverageByMedia[key], row)
	}
	today := todayInZone(s.Config.TimeZone)
	output := make([]CatalogEntry, 0, len(items))
	for index := range items {
		item := &items[index]
		key := keyOf(item.MetadataSource, item.ExternalID, item.MediaType)
		entry := buildCatalogEntry(item, subsByMedia[key], episodesByMedia[key], coverageByMedia[key], accountName, today)
		output = append(output, entry)
	}
	return output, nil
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
	var distributionList []AccountDistribution
	for _, value := range distribution {
		distributionList = append(distributionList, *value)
	}
	sort.Slice(distributionList, func(i, j int) bool { return distributionList[i].Episodes > distributionList[j].Episodes })
	directory := "未分类"
	if item.CustomDirectoryPath != nil && *item.CustomDirectoryPath != "" {
		directory = *item.CustomDirectoryPath
	}
	return CatalogEntry{
		MediaItemID: &item.ID, MetadataSource: item.MetadataSource, ExternalID: item.ExternalID,
		MediaType: item.MediaType, Title: item.Title, Year: item.Year, PosterPath: item.PosterPath,
		BackdropPath: item.BackdropPath, Overview: item.Overview, DirectoryPath: directory,
		DirectoryName: directoryName(directory), Status: item.Status, MetadataStatus: item.MetadataStatus,
		ReleaseDate: item.ReleaseDate, Seasons: seasons, AccountDistribution: distributionList,
		SubscriptionStatus: status, InLibrary: true,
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
	today := todayInZone(s.Config.TimeZone)
	output := make([]EpisodeState, 0, len(episodes))
	for _, episode := range episodes {
		state := "missing"
		var accountName *string
		if record, ok := coverageMap[fmt.Sprintf("%d:%d", episode.SeasonNumber, episode.EpisodeNumber)]; ok {
			state = "covered"
			if record.State == "ahead" {
				state = "ahead"
			}
			if name, ok := names[record.CloudAccountID]; ok {
				accountName = &name
			}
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
	detail, err := s.MetadataDetail(ctx, identity.MetadataSource, identity.MediaType, identity.ExternalID)
	if err != nil {
		return nil, err
	}
	var subs []store.Subscription
	_ = s.Store.DB.WithContext(ctx).Where("metadata_source = ? AND external_id = ? AND media_type = ? AND status IN ?", identity.MetadataSource, identity.ExternalID, identity.MediaType, []string{"active", "completed"}).Find(&subs).Error
	subscribed := map[int]bool{}
	for _, sub := range subs {
		subscribed[sub.SeasonNumber] = true
	}
	result := map[string]any{
		"title": detail.Title, "year": detail.Year, "posterUrl": s.ImageURL(ctx, identity.MetadataSource, detail.PosterPath, "medium"),
		"seasons": []map[string]any{}, "warning": nil, "subscribed": len(subs) > 0,
	}
	seasons := make([]map[string]any, 0, len(detail.Seasons))
	for _, season := range detail.Seasons {
		seasons = append(seasons, map[string]any{
			"seasonNumber": season.SeasonNumber, "title": season.Title, "episodeCount": season.EpisodeCount,
			"airDate": season.AirDate, "subscribed": subscribed[season.SeasonNumber],
		})
	}
	result["seasons"] = seasons
	return result, nil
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
