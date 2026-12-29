package domain

import (
	"context"
	"math"
	"net/url"
	"sort"
	"strconv"
	"strings"
)

var tmdbExploreMediaTypes = []ExploreOption{
	{Value: "movie", Label: "电影"},
	{Value: "tv", Label: "电视剧"},
}

var tmdbExploreSortOptions = []ExploreOption{
	{Value: "popularity.desc", Label: "热度降序"},
	{Value: "popularity.asc", Label: "热度升序"},
	{Value: "releaseDate.desc", Label: "上映日期降序"},
	{Value: "releaseDate.asc", Label: "上映日期升序"},
	{Value: "rating.desc", Label: "评分降序"},
	{Value: "rating.asc", Label: "评分升序"},
}

var tmdbExploreLanguages = []ExploreOption{
	{Value: "zh", Label: "中文"},
	{Value: "en", Label: "英语"},
	{Value: "ja", Label: "日语"},
	{Value: "ko", Label: "韩语"},
	{Value: "fr", Label: "法语"},
	{Value: "de", Label: "德语"},
	{Value: "es", Label: "西班牙语"},
	{Value: "it", Label: "意大利语"},
	{Value: "ru", Label: "俄语"},
	{Value: "pt", Label: "葡萄牙语"},
	{Value: "ar", Label: "阿拉伯语"},
	{Value: "hi", Label: "印地语"},
	{Value: "th", Label: "泰语"},
}

var tmdbExploreSorts = map[string]map[string]string{
	"movie": {
		"popularity.desc":  "popularity.desc",
		"popularity.asc":   "popularity.asc",
		"releaseDate.desc": "primary_release_date.desc",
		"releaseDate.asc":  "primary_release_date.asc",
		"rating.desc":      "vote_average.desc",
		"rating.asc":       "vote_average.asc",
	},
	"tv": {
		"popularity.desc":  "popularity.desc",
		"popularity.asc":   "popularity.asc",
		"releaseDate.desc": "first_air_date.desc",
		"releaseDate.asc":  "first_air_date.asc",
		"rating.desc":      "vote_average.desc",
		"rating.asc":       "vote_average.asc",
	},
}

type tmdbExploreQuery struct {
	MediaType string
	Sort      string
	GenreIDs  []int
	Language  string
	MinRating float64
	MinVotes  int
	Page      int
}

func ExploreSources() ExploreSourcesResult {
	sources := make([]ExploreSource, 0, len(MetadataProviderDefinitions()))
	for _, provider := range MetadataProviderDefinitions() {
		if provider.Capabilities["explore"] {
			sources = append(sources, ExploreSource{ID: provider.ID, Label: provider.Name})
		}
	}
	return ExploreSourcesResult{Sources: sources, DefaultSource: "tmdb"}
}

func (s *Service) ExploreMetadata(ctx context.Context, source string, query ExploreQuery) (ExplorePage, error) {
	if s.ExploreMetadataProvider != nil {
		return s.ExploreMetadataProvider(ctx, source, query)
	}
	return s.BuiltinExploreMetadata(ctx, source, query)
}

func (s *Service) ExploreOptions(ctx context.Context, source string, filters map[string][]string) (ExploreOptions, error) {
	if s.ExploreOptionsProvider != nil {
		return s.ExploreOptionsProvider(ctx, source, filters)
	}
	return s.BuiltinExploreOptions(ctx, source, filters)
}

func (s *Service) BuiltinExploreMetadata(ctx context.Context, source string, query ExploreQuery) (ExplorePage, error) {
	switch source {
	case "tmdb":
		normalized, err := normalizeTMDBExploreQuery(query.Filters, query.Page)
		if err != nil {
			return ExplorePage{}, err
		}
		return s.tmdbExplore(ctx, normalized)
	case "douban":
		normalized, err := normalizeDoubanExploreQuery(query.Filters, query.Page)
		if err != nil {
			return ExplorePage{}, err
		}
		return s.doubanExplore(ctx, normalized)
	default:
		return ExplorePage{}, NewError("PROVIDER_NOT_SUPPORTED", "未找到支持条件探索的元数据源："+source+"。")
	}
}

func (s *Service) BuiltinExploreOptions(ctx context.Context, source string, filters map[string][]string) (ExploreOptions, error) {
	switch source {
	case "tmdb":
		return s.tmdbExploreOptions(ctx, filters)
	case "douban":
		return s.doubanExploreOptions(filters)
	default:
		return ExploreOptions{}, NewError("PROVIDER_NOT_SUPPORTED", "未找到支持条件探索的元数据源："+source+"。")
	}
}

func singleExploreValue(filters map[string][]string, key string) (string, error) {
	values := filters[key]
	if len(values) > 1 {
		return "", NewError("VALIDATION_ERROR", "筛选条件 "+key+" 只能选择一个值。")
	}
	if len(values) == 0 {
		return "", nil
	}
	return strings.TrimSpace(values[0]), nil
}

func rejectUnknownExploreFilters(filters map[string][]string, allowed map[string]bool) error {
	for key := range filters {
		if !allowed[key] {
			return NewError("VALIDATION_ERROR", "不支持的筛选条件："+key+"。")
		}
	}
	return nil
}

func normalizeTMDBExploreQuery(filters map[string][]string, page int) (tmdbExploreQuery, error) {
	allowed := map[string]bool{
		"mediaType": true, "sort": true, "genres": true,
		"language": true, "minRating": true, "minVotes": true,
	}
	if err := rejectUnknownExploreFilters(filters, allowed); err != nil {
		return tmdbExploreQuery{}, err
	}
	mediaType, err := singleExploreValue(filters, "mediaType")
	if err != nil {
		return tmdbExploreQuery{}, err
	}
	mediaType = strings.ToLower(mediaType)
	if mediaType == "" {
		mediaType = "movie"
	}
	if _, ok := tmdbExploreSorts[mediaType]; !ok {
		return tmdbExploreQuery{}, NewError("VALIDATION_ERROR", "媒体类型只能是 movie 或 tv。")
	}
	sortValue, err := singleExploreValue(filters, "sort")
	if err != nil {
		return tmdbExploreQuery{}, err
	}
	if sortValue == "" {
		sortValue = "popularity.desc"
	}
	if _, ok := tmdbExploreSorts[mediaType][sortValue]; !ok {
		return tmdbExploreQuery{}, NewError("VALIDATION_ERROR", "不支持的排序方式。")
	}
	language, err := singleExploreValue(filters, "language")
	if err != nil {
		return tmdbExploreQuery{}, err
	}
	language = strings.ToLower(language)
	if language != "" && !isLanguageCode(language) {
		return tmdbExploreQuery{}, NewError("VALIDATION_ERROR", "语言代码必须是两个英文字母。")
	}
	query := tmdbExploreQuery{
		MediaType: mediaType, Sort: sortValue, Language: language,
		MinVotes: 10, Page: page,
	}
	if query.Page <= 0 {
		query.Page = 1
	}
	if query.Page > 500 {
		return tmdbExploreQuery{}, NewError("VALIDATION_ERROR", "探索结果最多查询前 500 页。")
	}
	if raw, err := singleExploreValue(filters, "minRating"); err != nil {
		return tmdbExploreQuery{}, err
	} else if raw != "" {
		value, parseErr := strconv.ParseFloat(raw, 64)
		if parseErr != nil || math.IsNaN(value) || math.IsInf(value, 0) || value < 0 || value > 10 {
			return tmdbExploreQuery{}, NewError("VALIDATION_ERROR", "最低评分必须在 0 到 10 之间。")
		}
		query.MinRating = value
	}
	if raw, err := singleExploreValue(filters, "minVotes"); err != nil {
		return tmdbExploreQuery{}, err
	} else if raw != "" {
		value, parseErr := strconv.Atoi(raw)
		if parseErr != nil || value < 0 {
			return tmdbExploreQuery{}, NewError("VALIDATION_ERROR", "最低评价人数不能小于 0。")
		}
		query.MinVotes = value
	}
	seen := make(map[int]struct{}, len(filters["genres"]))
	genres := make([]int, 0, len(filters["genres"]))
	for _, raw := range filters["genres"] {
		id, parseErr := strconv.Atoi(strings.TrimSpace(raw))
		if parseErr != nil || id <= 0 {
			return tmdbExploreQuery{}, NewError("VALIDATION_ERROR", "风格 ID 必须是正整数。")
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		genres = append(genres, id)
	}
	if len(genres) > 20 {
		return tmdbExploreQuery{}, NewError("VALIDATION_ERROR", "最多选择 20 个风格。")
	}
	sort.Ints(genres)
	query.GenreIDs = genres
	return query, nil
}

func isLanguageCode(value string) bool {
	if len(value) != 2 {
		return false
	}
	for _, character := range value {
		if character < 'a' || character > 'z' {
			return false
		}
	}
	return true
}

func tmdbExploreParams(query tmdbExploreQuery) url.Values {
	params := url.Values{}
	params.Set("sort_by", tmdbExploreSorts[query.MediaType][query.Sort])
	params.Set("include_adult", "false")
	params.Set("page", strconv.Itoa(query.Page))
	if len(query.GenreIDs) > 0 {
		genres := make([]string, 0, len(query.GenreIDs))
		for _, id := range query.GenreIDs {
			genres = append(genres, strconv.Itoa(id))
		}
		params.Set("with_genres", strings.Join(genres, ","))
	}
	if query.Language != "" {
		params.Set("with_original_language", query.Language)
	}
	if query.MinRating > 0 {
		params.Set("vote_average.gte", strconv.FormatFloat(query.MinRating, 'f', -1, 64))
	}
	if query.MinVotes > 0 {
		params.Set("vote_count.gte", strconv.Itoa(query.MinVotes))
	}
	return params
}

func (s *Service) tmdbExplore(ctx context.Context, query tmdbExploreQuery) (ExplorePage, error) {
	var payload struct {
		Page         int         `json:"page"`
		TotalPages   int         `json:"total_pages"`
		TotalResults int         `json:"total_results"`
		Results      []tmdbMedia `json:"results"`
	}
	if err := s.tmdbRequest(ctx, "/discover/"+query.MediaType, tmdbExploreParams(query), &payload); err != nil {
		return ExplorePage{}, err
	}
	items := make([]MetadataSummary, 0, len(payload.Results))
	for _, item := range payload.Results {
		items = append(items, tmdbSummary(item, query.MediaType))
	}
	page := payload.Page
	if page <= 0 {
		page = query.Page
	}
	totalPages := payload.TotalPages
	if totalPages < 0 {
		totalPages = 0
	}
	if totalPages > 500 {
		totalPages = 500
	}
	totalResults := payload.TotalResults
	if totalResults < 0 {
		totalResults = 0
	}
	return ExplorePage{
		Items:        normalizeMetadataSummaries(items),
		Page:         page,
		TotalPages:   totalPages,
		TotalResults: totalResults,
	}, nil
}

func (s *Service) tmdbExploreGenres(ctx context.Context, mediaType string) ([]Genre, error) {
	var payload struct {
		Genres []Genre `json:"genres"`
	}
	if err := s.tmdbRequest(ctx, "/genre/"+mediaType+"/list", nil, &payload); err != nil {
		return nil, err
	}
	return payload.Genres, nil
}

func (s *Service) tmdbExploreOptions(ctx context.Context, filters map[string][]string) (ExploreOptions, error) {
	query, err := normalizeTMDBExploreQuery(filters, 1)
	if err != nil {
		return ExploreOptions{}, err
	}
	genres, err := s.tmdbExploreGenres(ctx, query.MediaType)
	if err != nil {
		return ExploreOptions{}, err
	}
	genreOptions := make([]ExploreOption, 0, len(genres))
	for _, genre := range genres {
		genreOptions = append(genreOptions, ExploreOption{Value: strconv.Itoa(genre.ID), Label: genre.Name})
	}
	minRating, maxRating, minVotes := 0.0, 10.0, 0.0
	return ExploreOptions{
		Filters: []ExploreFilter{
			{Key: "mediaType", Label: "类型", Type: "single", Required: true, Options: tmdbExploreMediaTypes},
			{Key: "sort", Label: "排序", Type: "single", Required: true, Options: tmdbExploreSortOptions},
			{Key: "genres", Label: "风格", Type: "multi", Options: genreOptions},
			{Key: "language", Label: "语言", Type: "single", AllLabel: "全部", Options: tmdbExploreLanguages},
			{Key: "minRating", Label: "评分", Type: "range", Min: &minRating, Max: &maxRating, Step: 0.5},
			{Key: "minVotes", Label: "人数", Type: "number", Min: &minVotes, Step: 1, Prefix: "≥"},
		},
		Defaults: map[string][]string{
			"mediaType": {"movie"},
			"sort":      {"popularity.desc"},
			"genres":    {},
			"language":  {},
			"minRating": {"0"},
			"minVotes":  {"10"},
		},
	}, nil
}
