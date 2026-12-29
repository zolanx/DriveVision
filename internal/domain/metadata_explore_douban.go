package domain

import (
	"context"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"time"
)

var doubanExploreGenres = []string{
	"喜剧", "爱情", "动作", "科幻", "动画", "悬疑", "犯罪", "惊悚", "冒险", "音乐",
	"历史", "奇幻", "恐怖", "战争", "传记", "歌舞", "武侠", "情色", "灾难", "西部",
	"纪录片", "短片",
}

var doubanExploreRegions = []string{
	"华语", "欧美", "韩国", "日本", "中国大陆", "美国", "中国香港", "中国台湾",
	"英国", "法国", "德国", "意大利", "西班牙", "印度", "泰国", "俄罗斯",
	"加拿大", "澳大利亚", "爱尔兰", "瑞典", "巴西", "丹麦",
}

var doubanExploreSortOptions = []ExploreOption{
	{Value: "U", Label: "综合排序"},
	{Value: "R", Label: "首播时间"},
	{Value: "T", Label: "近期热度"},
	{Value: "S", Label: "高分优先"},
}

var doubanExploreMediaTypes = []ExploreOption{
	{Value: "movie", Label: "电影"},
	{Value: "tv", Label: "电视剧"},
}

type doubanExploreQuery struct {
	MediaType string
	Sort      string
	Genre     string
	Region    string
	Year      string
	Page      int
}

func doubanExploreYears(now time.Time) []string {
	years := make([]string, 0, 13)
	for offset := 0; offset < 6; offset++ {
		years = append(years, strconv.Itoa(now.Year()-offset))
	}
	years = append(years, "2020年代", "2010年代", "2000年代", "90年代", "80年代", "70年代", "60年代")
	return years
}

func doubanExploreLabelOptions(values []string) []ExploreOption {
	options := make([]ExploreOption, 0, len(values))
	for _, value := range values {
		options = append(options, ExploreOption{Value: value, Label: value})
	}
	return options
}

func (s *Service) doubanExploreOptions(filters map[string][]string) (ExploreOptions, error) {
	if _, err := normalizeDoubanExploreQuery(filters, 1); err != nil {
		return ExploreOptions{}, err
	}
	return ExploreOptions{
		Filters: []ExploreFilter{
			{Key: "mediaType", Label: "类型", Type: "single", Required: true, Options: doubanExploreMediaTypes},
			{Key: "sort", Label: "排序", Type: "single", Required: true, Options: doubanExploreSortOptions},
			{Key: "genres", Label: "风格", Type: "single", Options: doubanExploreLabelOptions(doubanExploreGenres)},
			{Key: "regions", Label: "地区", Type: "single", Options: doubanExploreLabelOptions(doubanExploreRegions)},
			{Key: "years", Label: "年代", Type: "single", Options: doubanExploreLabelOptions(doubanExploreYears(time.Now()))},
		},
		Defaults: map[string][]string{
			"mediaType": {"movie"},
			"sort":      {"U"},
			"genres":    {},
			"regions":   {},
			"years":     {},
		},
	}, nil
}

func normalizeDoubanExploreQuery(filters map[string][]string, page int) (doubanExploreQuery, error) {
	allowed := map[string]bool{
		"mediaType": true, "sort": true, "genres": true, "regions": true, "years": true,
	}
	if err := rejectUnknownExploreFilters(filters, allowed); err != nil {
		return doubanExploreQuery{}, err
	}
	mediaType, err := singleExploreValue(filters, "mediaType")
	if err != nil {
		return doubanExploreQuery{}, err
	}
	if mediaType == "" {
		mediaType = "movie"
	}
	if mediaType != "movie" && mediaType != "tv" {
		return doubanExploreQuery{}, NewError("VALIDATION_ERROR", "媒体类型只能是 movie 或 tv。")
	}
	sortValue, err := singleExploreValue(filters, "sort")
	if err != nil {
		return doubanExploreQuery{}, err
	}
	if sortValue == "" {
		sortValue = "U"
	}
	if !exploreOptionExists(doubanExploreSortOptions, sortValue) {
		return doubanExploreQuery{}, NewError("VALIDATION_ERROR", "不支持的豆瓣排序方式。")
	}
	genre, err := singleExploreValue(filters, "genres")
	if err != nil {
		return doubanExploreQuery{}, err
	}
	if genre != "" && !containsString(doubanExploreGenres, genre) {
		return doubanExploreQuery{}, NewError("VALIDATION_ERROR", "不支持的豆瓣风格。")
	}
	region, err := singleExploreValue(filters, "regions")
	if err != nil {
		return doubanExploreQuery{}, err
	}
	if region != "" && !containsString(doubanExploreRegions, region) {
		return doubanExploreQuery{}, NewError("VALIDATION_ERROR", "不支持的豆瓣地区。")
	}
	year, err := singleExploreValue(filters, "years")
	if err != nil {
		return doubanExploreQuery{}, err
	}
	if year != "" && !containsString(doubanExploreYears(time.Now()), year) {
		return doubanExploreQuery{}, NewError("VALIDATION_ERROR", "不支持的豆瓣年代。")
	}
	if page <= 0 {
		page = 1
	}
	if page > 500 {
		return doubanExploreQuery{}, NewError("VALIDATION_ERROR", "探索结果最多查询前 500 页。")
	}
	return doubanExploreQuery{
		MediaType: mediaType, Sort: sortValue, Genre: genre, Region: region, Year: year, Page: page,
	}, nil
}

func exploreOptionExists(options []ExploreOption, value string) bool {
	for _, option := range options {
		if option.Value == value {
			return true
		}
	}
	return false
}

func containsString(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func doubanExploreParams(query doubanExploreQuery) (url.Values, error) {
	selected := map[string]string{}
	tags := make([]string, 0, 3)
	if query.Genre != "" {
		selected["类型"] = query.Genre
		tags = append(tags, query.Genre)
	}
	if query.Region != "" {
		selected["地区"] = query.Region
		tags = append(tags, query.Region)
	}
	if query.Year != "" {
		selected["年代"] = query.Year
		tags = append(tags, query.Year)
	}
	categories, err := json.Marshal(selected)
	if err != nil {
		return nil, err
	}
	params := url.Values{}
	params.Set("refresh", "0")
	params.Set("start", strconv.Itoa((query.Page-1)*20))
	params.Set("count", "20")
	params.Set("selected_categories", string(categories))
	params.Set("uncollect", "false")
	params.Set("tags", strings.Join(tags, ","))
	params.Set("sort", query.Sort)
	params.Set("score_range", "0,10")
	return params, nil
}

func (s *Service) doubanExplore(ctx context.Context, query doubanExploreQuery) (ExplorePage, error) {
	params, err := doubanExploreParams(query)
	if err != nil {
		return ExplorePage{}, NewError("VALIDATION_ERROR", "豆瓣探索条件无法编码。")
	}
	var payload struct {
		Total int             `json:"total"`
		Items []doubanSubject `json:"items"`
	}
	if err := s.doubanRequest(ctx, "/rexxar/api/v2/"+query.MediaType+"/recommend", params, &payload); err != nil {
		return ExplorePage{}, err
	}
	items := make([]MetadataSummary, 0, len(payload.Items))
	seen := make(map[string]struct{}, len(payload.Items))
	for _, item := range payload.Items {
		if strings.ToLower(strings.TrimSpace(item.Type)) != query.MediaType {
			continue
		}
		externalID := item.id()
		if externalID == "" {
			continue
		}
		if _, ok := seen[externalID]; ok {
			continue
		}
		seen[externalID] = struct{}{}
		items = append(items, doubanSummary(item, query.MediaType))
	}
	totalResults := payload.Total
	if totalResults < 0 {
		totalResults = 0
	}
	totalPages := (totalResults + 19) / 20
	if totalPages > 500 {
		totalPages = 500
	}
	return ExplorePage{
		Items:        normalizeMetadataSummaries(items),
		Page:         query.Page,
		TotalPages:   totalPages,
		TotalResults: totalResults,
	}, nil
}
