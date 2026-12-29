package domain

import (
	"context"
	"math"
	"net/url"
	"sort"
	"strconv"
	"strings"
)

var exploreMediaTypes = []ExploreOption{
	{Value: "movie", Label: "电影"},
	{Value: "tv", Label: "电视剧"},
}

var exploreSorts = []ExploreOption{
	{Value: "popularity.desc", Label: "热度降序"},
	{Value: "popularity.asc", Label: "热度升序"},
	{Value: "releaseDate.desc", Label: "上映日期降序"},
	{Value: "releaseDate.asc", Label: "上映日期升序"},
	{Value: "rating.desc", Label: "评分降序"},
	{Value: "rating.asc", Label: "评分升序"},
}

var exploreLanguages = []ExploreOption{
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

func (s *Service) ExploreMetadata(ctx context.Context, source string, query ExploreQuery) (ExplorePage, error) {
	normalized, err := normalizeExploreQuery(query)
	if err != nil {
		return ExplorePage{}, err
	}
	switch source {
	case "tmdb":
		return s.tmdbExplore(ctx, normalized)
	default:
		return ExplorePage{}, NewError("PROVIDER_NOT_SUPPORTED", "未找到支持条件探索的元数据源："+source+"。")
	}
}

func (s *Service) ExploreOptions(ctx context.Context, source, mediaType string) (ExploreOptions, error) {
	query, err := normalizeExploreQuery(ExploreQuery{MediaType: mediaType})
	if err != nil {
		return ExploreOptions{}, err
	}
	var genres []Genre
	switch source {
	case "tmdb":
		genres, err = s.tmdbExploreGenres(ctx, query.MediaType)
	default:
		return ExploreOptions{}, NewError("PROVIDER_NOT_SUPPORTED", "未找到支持条件探索的元数据源："+source+"。")
	}
	if err != nil {
		return ExploreOptions{}, err
	}
	if genres == nil {
		genres = []Genre{}
	}
	return ExploreOptions{
		MediaTypes: exploreMediaTypes,
		Sorts:      exploreSorts,
		Languages:  exploreLanguages,
		Genres:     genres,
		Defaults: ExploreDefaults{
			MediaType: query.MediaType,
			Sort:      query.Sort,
			MinRating: 0,
			MinVotes:  10,
		},
	}, nil
}

func normalizeExploreQuery(query ExploreQuery) (ExploreQuery, error) {
	query.MediaType = strings.ToLower(strings.TrimSpace(query.MediaType))
	if query.MediaType == "" {
		query.MediaType = "movie"
	}
	if _, ok := tmdbExploreSorts[query.MediaType]; !ok {
		return ExploreQuery{}, NewError("VALIDATION_ERROR", "媒体类型只能是 movie 或 tv。")
	}

	query.Sort = strings.TrimSpace(query.Sort)
	if query.Sort == "" {
		query.Sort = "popularity.desc"
	}
	if _, ok := tmdbExploreSorts[query.MediaType][query.Sort]; !ok {
		return ExploreQuery{}, NewError("VALIDATION_ERROR", "不支持的排序方式。")
	}

	query.Language = strings.ToLower(strings.TrimSpace(query.Language))
	if query.Language != "" && !isLanguageCode(query.Language) {
		return ExploreQuery{}, NewError("VALIDATION_ERROR", "语言代码必须是两个英文字母。")
	}
	if math.IsNaN(query.MinRating) || math.IsInf(query.MinRating, 0) || query.MinRating < 0 || query.MinRating > 10 {
		return ExploreQuery{}, NewError("VALIDATION_ERROR", "最低评分必须在 0 到 10 之间。")
	}
	if query.MinVotes < 0 {
		return ExploreQuery{}, NewError("VALIDATION_ERROR", "最低评价人数不能小于 0。")
	}
	if query.Page <= 0 {
		query.Page = 1
	}
	if query.Page > 500 {
		return ExploreQuery{}, NewError("VALIDATION_ERROR", "探索结果最多查询前 500 页。")
	}

	seen := make(map[int]struct{}, len(query.GenreIDs))
	genres := make([]int, 0, len(query.GenreIDs))
	for _, id := range query.GenreIDs {
		if id <= 0 {
			return ExploreQuery{}, NewError("VALIDATION_ERROR", "风格 ID 必须是正整数。")
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		genres = append(genres, id)
	}
	if len(genres) > 20 {
		return ExploreQuery{}, NewError("VALIDATION_ERROR", "最多选择 20 个风格。")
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

func tmdbExploreParams(query ExploreQuery) url.Values {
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

func (s *Service) tmdbExplore(ctx context.Context, query ExploreQuery) (ExplorePage, error) {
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
