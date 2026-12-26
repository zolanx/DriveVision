package domain

import (
	"context"
	"encoding/json"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

type CalendarEvent struct {
	Date           string  `json:"date"`
	MediaType      string  `json:"mediaType"`
	MetadataSource string  `json:"metadataSource"`
	ExternalID     string  `json:"externalId"`
	Title          string  `json:"title"`
	Year           *int    `json:"year"`
	SeasonNumber   *int    `json:"seasonNumber"`
	EpisodeNumber  *int    `json:"episodeNumber"`
	EpisodeTitle   *string `json:"episodeTitle"`
}

type CalendarView struct {
	Month                   string          `json:"month"`
	Today                   string          `json:"today"`
	ActiveSubscriptionCount int             `json:"activeSubscriptionCount"`
	Events                  []CalendarEvent `json:"events"`
}

var (
	calendarMonthPattern = regexp.MustCompile(`^[0-9]{4}-(0[1-9]|1[0-2])$`)
	calendarDatePattern  = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}$`)
)

type calendarEpisodeRow struct {
	AirDate        string
	MetadataSource string
	ExternalID     string
	SeasonNumber   int
	EpisodeNumber  int
	EpisodeTitle   string
	Title          string
	Year           *int
}

func (s *Service) SubscriptionCalendar(ctx context.Context, month string) (*CalendarView, error) {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	location, err := time.LoadLocation(settings.TimeZoneName)
	if err != nil {
		location = time.Local
	}
	now := time.Now().In(location)
	month = strings.TrimSpace(month)
	if month == "" {
		month = now.Format("2006-01")
	} else if !calendarMonthPattern.MatchString(month) {
		return nil, NewError("VALIDATION_ERROR", "月份格式应为 YYYY-MM。")
	}
	start, err := time.ParseInLocation("2006-01", month, location)
	if err != nil {
		return nil, NewError("VALIDATION_ERROR", "月份格式应为 YYYY-MM。")
	}
	startKey := start.Format("2006-01-02")
	endKey := start.AddDate(0, 1, 0).Format("2006-01-02")
	view := &CalendarView{Month: month, Today: now.Format("2006-01-02"), Events: []CalendarEvent{}}

	var active []store.Subscription
	if err := s.Store.DB.WithContext(ctx).Where("status = ?", "active").Order("id").Find(&active).Error; err != nil {
		return nil, err
	}
	view.ActiveSubscriptionCount = len(active)
	if len(active) == 0 {
		return view, nil
	}

	keys := make([]catalogIdentity, 0, len(active))
	seenKeys := map[catalogIdentity]bool{}
	canonicalSeasons := map[catalogIdentity]map[int]bool{}
	for _, row := range active {
		key := newCatalogIdentity(row.MetadataSource, row.ExternalID, row.MediaType)
		if !seenKeys[key] {
			seenKeys[key] = true
			keys = append(keys, key)
		}
		if row.MetadataSource == "tmdb" {
			if canonicalSeasons[key] == nil {
				canonicalSeasons[key] = map[int]bool{}
			}
			canonicalSeasons[key][row.SeasonNumber] = true
		}
	}
	linksByKey, mappingsByLinkID, err := s.loadCatalogLinks(ctx, keys)
	if err != nil {
		return nil, err
	}
	coveredByCanonical := func(row store.Subscription) bool {
		if row.MetadataSource == "tmdb" {
			return false
		}
		key := newCatalogIdentity(row.MetadataSource, row.ExternalID, row.MediaType)
		link, ok := linksByKey[key]
		if !ok || link.LinkStatus != "linked" || link.CanonicalExternalID == nil {
			return false
		}
		canonicalExternalID := strings.TrimSpace(*link.CanonicalExternalID)
		if canonicalExternalID == "" {
			return false
		}
		seasons := canonicalSeasons[newCatalogIdentity("tmdb", canonicalExternalID, row.MediaType)]
		if len(seasons) == 0 {
			return false
		}
		if row.MediaType == "movie" {
			return true
		}
		for _, season := range canonicalSeasonsForSourceSeason(mappingsByLinkID[link.ID], row.SeasonNumber) {
			if seasons[season] {
				return true
			}
		}
		return false
	}

	events := make([]CalendarEvent, 0)
	seenEvents := map[string]bool{}
	appendEvent := func(event CalendarEvent) {
		key := calendarEventKey(event)
		if seenEvents[key] {
			return
		}
		seenEvents[key] = true
		events = append(events, event)
	}

	var episodeRows []calendarEpisodeRow
	if err := s.Store.DB.WithContext(ctx).Raw(`
		SELECT e.air_date AS air_date,
		       e.metadata_source AS metadata_source,
		       e.external_id AS external_id,
		       e.season_number AS season_number,
		       e.episode_number AS episode_number,
		       COALESCE(e.title, '') AS episode_title,
		       s.title AS title,
		       s.year AS year
		FROM episode e
		JOIN subscription s
		  ON s.metadata_source = e.metadata_source
		 AND s.external_id = e.external_id
		 AND s.media_type = 'tv'
		 AND s.season_number = e.season_number
		WHERE s.status = 'active'
		  AND e.air_date IS NOT NULL
		  AND e.air_date >= ?
		  AND e.air_date < ?
		ORDER BY e.air_date, s.title, e.season_number, e.episode_number
	`, startKey, endKey).Scan(&episodeRows).Error; err != nil {
		return nil, err
	}
	for _, row := range episodeRows {
		if !calendarDatePattern.MatchString(row.AirDate) {
			continue
		}
		if coveredByCanonical(store.Subscription{
			MetadataSource: row.MetadataSource, ExternalID: row.ExternalID,
			MediaType: "tv", SeasonNumber: row.SeasonNumber,
		}) {
			continue
		}
		episodeTitle := row.EpisodeTitle
		appendEvent(CalendarEvent{
			Date: row.AirDate, MediaType: "tv",
			MetadataSource: row.MetadataSource, ExternalID: row.ExternalID,
			Title: row.Title, Year: row.Year,
			SeasonNumber: intPtr(row.SeasonNumber), EpisodeNumber: intPtr(row.EpisodeNumber),
			EpisodeTitle: &episodeTitle,
		})
	}

	var movies []store.Subscription
	if err := s.Store.DB.WithContext(ctx).
		Where("status = ? AND media_type = ?", "active", "movie").
		Order("title, id").Find(&movies).Error; err != nil {
		return nil, err
	}
	for _, row := range movies {
		if coveredByCanonical(row) {
			continue
		}
		date := s.calendarMovieReleaseDate(ctx, newCatalogIdentity(row.MetadataSource, row.ExternalID, row.MediaType))
		if date == "" || date < startKey || date >= endKey {
			continue
		}
		appendEvent(CalendarEvent{
			Date: date, MediaType: "movie",
			MetadataSource: row.MetadataSource, ExternalID: row.ExternalID,
			Title: row.Title, Year: row.Year,
		})
	}

	sort.SliceStable(events, func(left, right int) bool {
		return calendarEventLess(events[left], events[right])
	})
	view.Events = events
	return view, nil
}

func (s *Service) calendarMovieReleaseDate(ctx context.Context, key catalogIdentity) string {
	var item store.MediaItem
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ?", key.metadataSource, "movie", key.externalID).
		First(&item).Error; err == nil && item.ReleaseDate != nil {
		if date := strings.TrimSpace(*item.ReleaseDate); calendarDatePattern.MatchString(date) {
			return date
		}
	}
	var cache store.MetadataCache
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ? AND season_number IS NULL", key.metadataSource, "movie", key.externalID).
		Order("fetched_at desc").
		First(&cache).Error; err != nil {
		return ""
	}
	var payload struct {
		ReleaseDate      *string `json:"releaseDate"`
		ReleaseDateSnake *string `json:"release_date"`
	}
	if json.Unmarshal([]byte(cache.Payload), &payload) != nil {
		return ""
	}
	for _, value := range []*string{payload.ReleaseDate, payload.ReleaseDateSnake} {
		if value == nil {
			continue
		}
		if date := strings.TrimSpace(*value); calendarDatePattern.MatchString(date) {
			return date
		}
	}
	return ""
}

func calendarEventKey(event CalendarEvent) string {
	season := 0
	if event.SeasonNumber != nil {
		season = *event.SeasonNumber
	}
	episode := 0
	if event.EpisodeNumber != nil {
		episode = *event.EpisodeNumber
	}
	return strings.Join([]string{
		event.Date, event.MediaType, event.MetadataSource, event.ExternalID,
		strconv.Itoa(season), strconv.Itoa(episode),
	}, "|")
}

func calendarEventLess(left, right CalendarEvent) bool {
	if left.Date != right.Date {
		return left.Date < right.Date
	}
	if left.Title != right.Title {
		return left.Title < right.Title
	}
	leftSeason, rightSeason := 0, 0
	if left.SeasonNumber != nil {
		leftSeason = *left.SeasonNumber
	}
	if right.SeasonNumber != nil {
		rightSeason = *right.SeasonNumber
	}
	if leftSeason != rightSeason {
		return leftSeason < rightSeason
	}
	leftEpisode, rightEpisode := 0, 0
	if left.EpisodeNumber != nil {
		leftEpisode = *left.EpisodeNumber
	}
	if right.EpisodeNumber != nil {
		rightEpisode = *right.EpisodeNumber
	}
	if leftEpisode != rightEpisode {
		return leftEpisode < rightEpisode
	}
	if left.MetadataSource != right.MetadataSource {
		return left.MetadataSource < right.MetadataSource
	}
	return left.ExternalID < right.ExternalID
}
