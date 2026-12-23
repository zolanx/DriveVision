package domain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

type AppError struct {
	Code    string
	Message string
	Status  int
	Details any
}

func (e *AppError) Error() string { return e.Message }

func NewError(code, message string) *AppError {
	status := 500
	switch code {
	case "VALIDATION_ERROR", "PLUGIN_INVALID_REQUEST", "PLUGIN_CONFIG_INVALID", "PLUGIN_DATA_INVALID", "NOTIFICATION_CHANNEL_INVALID",
		"CLOUD_CLIENT_ACCOUNT_MISMATCH", "TMDB_NOT_CONFIGURED":
		status = 400
	case "UNAUTHORIZED", "PLUGIN_DEVELOPER_MODE_REQUIRED", "PLUGIN_UNAUTHORIZED", "PLUGIN_HTTP_BLOCKED":
		status = 401
	case "FORBIDDEN", "CSRF_INVALID":
		status = 403
	case "MEDIA_NOT_FOUND", "MEDIA_FILE_NOT_FOUND", "SEARCH_NO_RESULT", "PLUGIN_NOT_FOUND",
		"NOTIFICATION_CHANNEL_NOT_FOUND", "PLUGIN_NOT_INSTALLED", "CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE",
		"PLUGIN_REPOSITORY_INVALID", "IMPORT_NOT_FOUND", "IMPORT_ITEM_NOT_FOUND", "IMPORT_FOLDER_NOT_FOUND":
		status = 404
	case "DUPLICATE_SUBSCRIPTION", "INSPECTION_IN_PROGRESS", "ACCOUNT_IN_USE", "MEDIA_HAS_ACTIVE_SUBSCRIPTION", "PLUGIN_RUNNING", "PLUGIN_DISABLED", "TASK_NOT_RUNNING":
		status = 409
	case "IMPORT_ACCOUNT_BUSY", "IMPORT_BUSY":
		status = 409
	case "PLUGIN_PACKAGE_TOO_LARGE", "PLUGIN_DATA_QUOTA_EXCEEDED":
		status = 413
	case "RATE_LIMITED", "NOTIFICATION_RATE_LIMITED":
		status = 429
	case "TMDB_TIMEOUT", "SEARCH_TIMEOUT", "MODEL_CONNECTION_TIMEOUT", "PLUGIN_WORKER_TIMEOUT":
		status = 504
	case "MODEL_CONNECTION_FAILED", "NOTIFICATION_SEND_FAILED", "PLUGIN_UPSTREAM_ERROR", "CLOUD_CLIENT_UPSTREAM_ERROR",
		"METADATA_UPSTREAM_ERROR", "TMDB_UPSTREAM_ERROR", "SEARCH_UPSTREAM_ERROR", "SEARCH_INVALID_RESPONSE",
		"PLUGIN_WORKER_CRASHED", "PLUGIN_WORKER_START_FAILED", "PLUGIN_WORKER_ERROR", "PLUGIN_WORKER_RESPONSE_TOO_LARGE",
		"MEDIA_RECORD_FAILED":
		status = 502
	case "PROVIDER_NOT_SUPPORTED", "CLOUD_CLIENT_NOT_SUPPORTED", "PLUGIN_NOT_SUPPORTED", "NO_COMPATIBLE_CLOUD_ACCOUNT",
		"CATEGORY_UNRESOLVED", "SHARE_INVALID", "CANDIDATE_REJECTED", "IMPORT_UNSUPPORTED":
		status = 422
	case "PLUGIN_WORKER_UNAVAILABLE":
		status = 503
	}
	return &AppError{Code: code, Message: message, Status: status}
}

func AsAppError(err error) *AppError {
	var appErr *AppError
	if errors.As(err, &appErr) {
		return appErr
	}
	return nil
}

func (s *Service) MetadataConfig(ctx context.Context, source string) (map[string]any, error) {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	config := map[string]any{}
	for key, value := range settings.MetadataProviderConfigs[source] {
		config[key] = value
	}
	for key, value := range settings.MetadataProviderSecrets[source] {
		config[key] = value
	}
	return config, nil
}

func (s *Service) metadataHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{Timeout: timeout}
}

func metadataString(config map[string]any, key, fallback string) string {
	if value, ok := config[key].(string); ok && strings.TrimSpace(value) != "" {
		return strings.TrimSpace(value)
	}
	return fallback
}

func metadataInt(config map[string]any, key string, fallback int) int {
	switch value := config[key].(type) {
	case float64:
		return int(value)
	case int:
		return value
	case json.Number:
		if parsed, err := value.Int64(); err == nil {
			return int(parsed)
		}
	}
	return fallback
}

func (s *Service) SearchMetadata(ctx context.Context, source, query string, page int) ([]MetadataSummary, error) {
	if page < 1 {
		page = 1
	}
	var items []MetadataSummary
	var err error
	switch source {
	case "tmdb":
		items, err = s.tmdbSearch(ctx, query, page)
	case "douban":
		items, err = s.doubanSearch(ctx, query, page)
	default:
		return nil, NewError("PROVIDER_NOT_SUPPORTED", "未找到元数据源："+source+"。")
	}
	if err != nil {
		return nil, err
	}
	return normalizeMetadataSummaries(items), nil
}

func (s *Service) DiscoverMetadata(ctx context.Context, source string) ([]DiscoverGroup, error) {
	var groups []DiscoverGroup
	var err error
	switch source {
	case "tmdb":
		groups, err = s.tmdbDiscoverAll(ctx)
	case "douban":
		groups, err = s.doubanDiscoverAll(ctx)
	default:
		return nil, NewError("PROVIDER_NOT_SUPPORTED", "未找到元数据源："+source+"。")
	}
	if err != nil {
		return nil, err
	}
	if groups == nil {
		return []DiscoverGroup{}, nil
	}
	for index := range groups {
		groups[index].Items = normalizeMetadataSummaries(groups[index].Items)
	}
	return groups, nil
}

func (s *Service) MetadataDetail(ctx context.Context, source, mediaType, externalID string) (*MetadataDetail, error) {
	key := source + ":" + mediaType + ":" + externalID
	if cached, ok := s.cachedDetail(ctx, key); ok {
		return normalizeMetadataDetail(cached), nil
	}
	var detail *MetadataDetail
	var err error
	switch source {
	case "tmdb":
		detail, err = s.tmdbDetail(ctx, mediaType, externalID)
	case "douban":
		detail, err = s.doubanDetail(ctx, mediaType, externalID)
	default:
		return nil, NewError("PROVIDER_NOT_SUPPORTED", "未找到元数据源："+source+"。")
	}
	if err != nil {
		return nil, err
	}
	detail = normalizeMetadataDetail(detail)
	s.cacheDetail(ctx, source, mediaType, externalID, nil, detail)
	return detail, nil
}

func normalizeMetadataSummary(summary MetadataSummary) MetadataSummary {
	if summary.GenreIDs == nil {
		summary.GenreIDs = []int{}
	}
	return summary
}

func normalizeMetadataSummaries(items []MetadataSummary) []MetadataSummary {
	if items == nil {
		return []MetadataSummary{}
	}
	for index := range items {
		items[index] = normalizeMetadataSummary(items[index])
	}
	return items
}

func normalizeMetadataDetail(detail *MetadataDetail) *MetadataDetail {
	if detail == nil {
		return nil
	}
	detail.MetadataSummary = normalizeMetadataSummary(detail.MetadataSummary)
	if len(detail.GenreIDs) == 0 && len(detail.Genres) > 0 {
		ids := make([]int, 0, len(detail.Genres))
		for _, genre := range detail.Genres {
			ids = append(ids, genre.ID)
		}
		detail.GenreIDs = ids
	}
	if detail.Genres == nil {
		detail.Genres = []Genre{}
	}
	if detail.Seasons == nil {
		detail.Seasons = []MetadataSeason{}
	}
	if detail.Countries == nil {
		detail.Countries = []string{}
	}
	if detail.Certifications == nil {
		detail.Certifications = []Certification{}
	}
	if detail.Credits != nil {
		if detail.Credits.Directors == nil {
			detail.Credits.Directors = []CreditPerson{}
		}
		if detail.Credits.Writers == nil {
			detail.Credits.Writers = []CreditPerson{}
		}
		if detail.Credits.Cast == nil {
			detail.Credits.Cast = []CreditPerson{}
		}
	}
	return detail
}

func (s *Service) MetadataSeason(ctx context.Context, source, externalID string, seasonNumber int) ([]MetadataEpisode, error) {
	switch source {
	case "tmdb":
		return s.tmdbSeason(ctx, externalID, seasonNumber)
	case "douban":
		return s.doubanSeason(ctx, externalID, seasonNumber)
	default:
		return nil, NewError("PROVIDER_NOT_SUPPORTED", "未找到元数据源："+source+"。")
	}
}

func (s *Service) ImageURL(ctx context.Context, source string, path *string, size string) *string {
	if path == nil || *path == "" {
		return nil
	}
	value := *path
	if strings.HasPrefix(value, "http://") || strings.HasPrefix(value, "https://") {
		return &value
	}
	if source == "douban" {
		return &value
	}
	config, err := s.MetadataConfig(ctx, source)
	if err != nil {
		return nil
	}
	base := metadataBaseURL(metadataString(config, "imageBaseUrl", "https://image.tmdb.org"))
	width := map[string]string{"small": "w200", "medium": "w500", "large": "w780", "original": "original"}[size]
	if width == "" {
		width = "w500"
	}
	result := strings.TrimRight(base, "/") + "/t/p/" + width + value
	return &result
}

func (s *Service) cachedDetail(ctx context.Context, cacheKey string) (*MetadataDetail, bool) {
	var row store.MetadataCache
	if err := s.Store.DB.WithContext(ctx).Where("cache_key = ? AND expires_at > ?", cacheKey, time.Now().UTC()).First(&row).Error; err != nil {
		return nil, false
	}
	var detail MetadataDetail
	if err := json.Unmarshal([]byte(row.Payload), &detail); err != nil {
		return nil, false
	}
	return &detail, true
}

func (s *Service) cacheDetail(ctx context.Context, source, mediaType, externalID string, season *int, detail *MetadataDetail) {
	body, err := json.Marshal(detail)
	if err != nil {
		return
	}
	key := fmt.Sprintf("%s:%s:%s", source, mediaType, externalID)
	if season != nil {
		key = fmt.Sprintf("%s:%s:%s:%d", source, mediaType, externalID, *season)
	}
	now := time.Now().UTC()
	ttl := 24 * time.Hour
	row := store.MetadataCache{CacheKey: key, MetadataSource: source, MediaType: mediaType, ExternalID: externalID, SeasonNumber: season, Payload: string(body), FetchedAt: now, ExpiresAt: now.Add(ttl), CreatedAt: now, UpdatedAt: now}
	_ = s.Store.DB.WithContext(ctx).Save(&row).Error
}

func (s *Service) getJSON(ctx context.Context, client *http.Client, endpoint string, target any, headers map[string]string) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	request.Header.Set("User-Agent", "DriveVision/1.0 (+https://github.com/zolanx/drivevision)")
	request.Header.Set("Accept", "application/json")
	for key, value := range headers {
		request.Header.Set(key, value)
	}
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 1<<20))
		return NewError("METADATA_UPSTREAM_ERROR", fmt.Sprintf("元数据服务返回 HTTP %d。", response.StatusCode))
	}
	return json.NewDecoder(io.LimitReader(response.Body, 8<<20)).Decode(target)
}

type tmdbMedia struct {
	ID                  int     `json:"id"`
	MediaType           string  `json:"media_type"`
	Title               string  `json:"title"`
	Name                string  `json:"name"`
	OriginalTitle       string  `json:"original_title"`
	OriginalName        string  `json:"original_name"`
	ReleaseDate         string  `json:"release_date"`
	FirstAirDate        string  `json:"first_air_date"`
	Overview            string  `json:"overview"`
	PosterPath          *string `json:"poster_path"`
	BackdropPath        *string `json:"backdrop_path"`
	GenreIDs            []int   `json:"genre_ids"`
	Popularity          float64 `json:"popularity"`
	VoteAverage         float64 `json:"vote_average"`
	VoteCount           int     `json:"vote_count"`
	Status              string  `json:"status"`
	Runtime             *int    `json:"runtime"`
	NumberOfSeasons     int     `json:"number_of_seasons"`
	OriginalLanguage    string  `json:"original_language"`
	ProductionCountries []struct {
		ISO string `json:"iso_3166_1"`
	} `json:"production_countries"`
	OriginCountry []string `json:"origin_country"`
	Genres        []Genre  `json:"genres"`
	Seasons       []struct {
		SeasonNumber int     `json:"season_number"`
		Name         string  `json:"name"`
		Overview     string  `json:"overview"`
		AirDate      *string `json:"air_date"`
		EpisodeCount int     `json:"episode_count"`
		PosterPath   *string `json:"poster_path"`
	} `json:"seasons"`
}

func tmdbConfig(ctx context.Context, s *Service) (map[string]any, string, string, error) {
	config, err := s.MetadataConfig(ctx, "tmdb")
	if err != nil {
		return nil, "", "", err
	}
	apiKey := metadataString(config, "apiKey", "")
	if apiKey == "" {
		return nil, "", "", NewError("TMDB_NOT_CONFIGURED", "尚未配置 TMDB API Key，请在设置中填写。")
	}
	apiServer := metadataBaseURL(metadataString(config, "apiServer", "https://api.themoviedb.org"))
	language := metadataString(config, "language", "zh-CN")
	return config, apiServer, language, nil
}

func metadataBaseURL(value string) string {
	text := strings.TrimSpace(value)
	if text == "" {
		return ""
	}
	if !strings.Contains(text, "://") {
		text = "https://" + text
	}
	return strings.TrimRight(text, "/")
}

func (s *Service) tmdbRequest(ctx context.Context, path string, params url.Values, target any) error {
	config, apiServer, language, err := tmdbConfig(ctx, s)
	if err != nil {
		return err
	}
	if params == nil {
		params = url.Values{}
	}
	if params.Get("language") == "" {
		params.Set("language", language)
	}
	params.Set("api_key", metadataString(config, "apiKey", ""))
	endpoint := apiServer + "/3" + path + "?" + params.Encode()
	if err := s.getJSON(ctx, s.metadataHTTPClient(12*time.Second), endpoint, target, nil); err != nil {
		if appErr := AsAppError(err); appErr != nil {
			return appErr
		}
		return NewError("TMDB_UPSTREAM_ERROR", "无法连接 TMDB。")
	}
	return nil
}

func (s *Service) tmdbSearch(ctx context.Context, query string, page int) ([]MetadataSummary, error) {
	query = strings.TrimSpace(stripSeasonQualifier(query))
	if query == "" {
		return []MetadataSummary{}, nil
	}
	var payload struct {
		Results []tmdbMedia `json:"results"`
	}
	if err := s.tmdbRequest(ctx, "/search/multi", url.Values{"query": {query}, "page": {strconv.Itoa(page)}, "include_adult": {"false"}}, &payload); err != nil {
		return nil, err
	}
	output := make([]MetadataSummary, 0, len(payload.Results))
	for _, item := range payload.Results {
		if item.MediaType != "movie" && item.MediaType != "tv" {
			continue
		}
		output = append(output, tmdbSummary(item, item.MediaType))
	}
	return output, nil
}

func (s *Service) tmdbDiscoverAll(ctx context.Context) ([]DiscoverGroup, error) {
	type request struct {
		key   string
		title string
		path  string
		args  url.Values
	}
	requests := []request{
		{"movie", "热门电影", "/discover/movie", url.Values{"sort_by": {"popularity.desc"}, "include_adult": {"false"}}},
		{"tv", "热门剧集", "/discover/tv", url.Values{"sort_by": {"popularity.desc"}, "without_genres": {"16"}, "vote_count.gte": {"20"}}},
		{"anime", "热门动漫", "/discover/tv", url.Values{"sort_by": {"popularity.desc"}, "with_genres": {"16"}, "vote_count.gte": {"10"}}},
	}
	output := make([]DiscoverGroup, 0, len(requests))
	for _, item := range requests {
		var payload struct {
			Results []tmdbMedia `json:"results"`
		}
		mediaType := "movie"
		if item.key != "movie" {
			mediaType = "tv"
		}
		if err := s.tmdbRequest(ctx, item.path, item.args, &payload); err != nil {
			return nil, err
		}
		summaries := make([]MetadataSummary, 0, 10)
		for index, media := range payload.Results {
			if index >= 10 {
				break
			}
			summaries = append(summaries, tmdbSummary(media, mediaType))
		}
		output = append(output, DiscoverGroup{Key: item.key, Title: item.title, Items: summaries})
	}
	return output, nil
}

func (s *Service) tmdbDetail(ctx context.Context, mediaType, externalID string) (*MetadataDetail, error) {
	id, err := strconv.Atoi(externalID)
	if err != nil || id <= 0 {
		return nil, NewError("VALIDATION_ERROR", "TMDB ID 无效。")
	}
	params := url.Values{}
	if mediaType == "movie" {
		params.Set("append_to_response", "release_dates,credits")
	} else {
		params.Set("append_to_response", "content_ratings,credits")
	}
	var payload struct {
		tmdbMedia
		NextEpisodeToAir *struct {
			SeasonNumber  int     `json:"season_number"`
			EpisodeNumber int     `json:"episode_number"`
			Name          string  `json:"name"`
			AirDate       *string `json:"air_date"`
		} `json:"next_episode_to_air"`
		Credits *struct {
			Cast []struct {
				ID          int     `json:"id"`
				Name        string  `json:"name"`
				Character   string  `json:"character"`
				ProfilePath *string `json:"profile_path"`
			} `json:"cast"`
			Crew []struct {
				ID          int     `json:"id"`
				Name        string  `json:"name"`
				Job         string  `json:"job"`
				ProfilePath *string `json:"profile_path"`
			} `json:"crew"`
		} `json:"credits"`
	}
	if err := s.tmdbRequest(ctx, "/"+mediaType+"/"+externalID, params, &payload); err != nil {
		return nil, err
	}
	summary := tmdbSummary(payload.tmdbMedia, mediaType)
	detail := &MetadataDetail{
		MetadataSummary:  summary,
		Genres:           payload.Genres,
		Status:           payload.Status,
		Runtime:          payload.Runtime,
		NumberOfSeasons:  payload.NumberOfSeasons,
		OriginalLanguage: lowerPtr(payload.OriginalLanguage),
		RatingCount:      payload.VoteCount,
	}
	if mediaType == "movie" {
		if payload.ReleaseDate != "" {
			detail.ReleaseDate = &payload.ReleaseDate
		}
	} else if payload.FirstAirDate != "" {
		detail.ReleaseDate = &payload.FirstAirDate
	}
	for _, season := range payload.Seasons {
		if season.SeasonNumber <= 0 {
			continue
		}
		detail.Seasons = append(detail.Seasons, MetadataSeason{
			SeasonNumber: season.SeasonNumber, Title: season.Name, Overview: season.Overview,
			AirDate: season.AirDate, EpisodeCount: season.EpisodeCount, PosterPath: season.PosterPath,
		})
	}
	if payload.NextEpisodeToAir != nil {
		detail.NextEpisodeToAir = &EpisodeAir{
			SeasonNumber: payload.NextEpisodeToAir.SeasonNumber, EpisodeNumber: payload.NextEpisodeToAir.EpisodeNumber,
			Title: payload.NextEpisodeToAir.Name, AirDate: payload.NextEpisodeToAir.AirDate,
		}
	}
	if payload.Credits != nil {
		credits := &Credits{}
		for _, person := range payload.Credits.Crew {
			if person.Job == "Director" {
				idText := strconv.Itoa(person.ID)
				role := "导演"
				credits.Directors = append(credits.Directors, CreditPerson{ID: &idText, Name: person.Name, Role: &role, AvatarPath: person.ProfilePath})
			}
			if person.Job == "Writer" || person.Job == "Screenplay" || person.Job == "Story" {
				idText := strconv.Itoa(person.ID)
				role := "编剧"
				credits.Writers = append(credits.Writers, CreditPerson{ID: &idText, Name: person.Name, Role: &role, AvatarPath: person.ProfilePath})
			}
		}
		for index, person := range payload.Credits.Cast {
			if index >= 12 {
				break
			}
			idText := strconv.Itoa(person.ID)
			role := person.Character
			credits.Cast = append(credits.Cast, CreditPerson{ID: &idText, Name: person.Name, Role: &role, AvatarPath: person.ProfilePath})
		}
		detail.Credits = credits
	}
	for _, country := range payload.ProductionCountries {
		if country.ISO != "" {
			detail.Countries = append(detail.Countries, country.ISO)
		}
	}
	detail.Countries = append(detail.Countries, payload.OriginCountry...)
	return detail, nil
}

func (s *Service) tmdbSeason(ctx context.Context, externalID string, seasonNumber int) ([]MetadataEpisode, error) {
	var payload struct {
		Episodes []struct {
			SeasonNumber  int     `json:"season_number"`
			EpisodeNumber int     `json:"episode_number"`
			Name          string  `json:"name"`
			Overview      string  `json:"overview"`
			AirDate       *string `json:"air_date"`
			Runtime       *int    `json:"runtime"`
			StillPath     *string `json:"still_path"`
		} `json:"episodes"`
	}
	if err := s.tmdbRequest(ctx, "/tv/"+externalID+"/season/"+strconv.Itoa(seasonNumber), nil, &payload); err != nil {
		return nil, err
	}
	output := make([]MetadataEpisode, 0, len(payload.Episodes))
	for _, episode := range payload.Episodes {
		output = append(output, MetadataEpisode{
			SeasonNumber: episode.SeasonNumber, EpisodeNumber: episode.EpisodeNumber,
			Title: episode.Name, Overview: episode.Overview, AirDate: episode.AirDate,
			Runtime: episode.Runtime, StillPath: episode.StillPath,
		})
	}
	return output, nil
}

func tmdbSummary(item tmdbMedia, mediaType string) MetadataSummary {
	title := item.Title
	original := item.OriginalTitle
	date := item.ReleaseDate
	if mediaType == "tv" {
		title = item.Name
		original = item.OriginalName
		date = item.FirstAirDate
	}
	var year *int
	if len(date) >= 4 {
		if parsed, err := strconv.Atoi(date[:4]); err == nil {
			year = &parsed
		}
	}
	return MetadataSummary{
		Source: "tmdb", ExternalID: strconv.Itoa(item.ID), MediaType: mediaType,
		Title: title, OriginalTitle: original, Year: year, Overview: item.Overview,
		PosterPath: item.PosterPath, BackdropPath: item.BackdropPath,
		GenreIDs: item.GenreIDs, Popularity: item.Popularity, VoteAverage: item.VoteAverage,
	}
}

func lowerPtr(value string) *string {
	if value == "" {
		return nil
	}
	value = strings.ToLower(value)
	return &value
}
