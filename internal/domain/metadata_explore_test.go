package domain

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
	"time"
)

func TestExploreSourcesIncludeTMDBAndDouban(t *testing.T) {
	sources := ExploreSources()
	if sources.DefaultSource != "tmdb" {
		t.Fatalf("default source = %q, want tmdb", sources.DefaultSource)
	}
	if len(sources.Sources) != 2 || sources.Sources[0].ID != "tmdb" || sources.Sources[1].ID != "douban" {
		t.Fatalf("unexpected explore sources: %+v", sources.Sources)
	}
	if sources.Sources[0].Label != "TMDB" || sources.Sources[1].Label != "豆瓣" {
		t.Fatalf("unexpected source labels: %+v", sources.Sources)
	}
}

func TestNormalizeTMDBExploreQuery(t *testing.T) {
	query, err := normalizeTMDBExploreQuery(map[string][]string{
		"mediaType": {" TV "},
		"sort":      {"releaseDate.desc"},
		"genres":    {"16", "35", "16"},
		"language":  {"ZH"},
		"minRating": {"7.5"},
		"minVotes":  {"25"},
	}, 1)
	if err != nil {
		t.Fatalf("normalizeTMDBExploreQuery returned error: %v", err)
	}
	if query.MediaType != "tv" || query.Language != "zh" || query.Page != 1 {
		t.Fatalf("unexpected normalized query: %+v", query)
	}
	if len(query.GenreIDs) != 2 || query.GenreIDs[0] != 16 || query.GenreIDs[1] != 35 {
		t.Fatalf("genre IDs were not deduplicated and sorted: %+v", query.GenreIDs)
	}
}

func TestNormalizeTMDBExploreQueryRejectsInvalidValues(t *testing.T) {
	tests := []map[string][]string{
		{"mediaType": {"person"}},
		{"mediaType": {"movie", "tv"}},
		{"sort": {"created_at.desc"}},
		{"language": {"zh-CN"}},
		{"minRating": {"10.5"}},
		{"minRating": {"high"}},
		{"minVotes": {"-1"}},
		{"genres": {"0"}},
		{"unknown": {"value"}},
	}
	for _, filters := range tests {
		if _, err := normalizeTMDBExploreQuery(filters, 1); err == nil {
			t.Fatalf("expected validation error for %+v", filters)
		}
	}
	if _, err := normalizeTMDBExploreQuery(nil, 501); err == nil {
		t.Fatal("expected page limit validation error")
	}
}

func TestTMDBExploreParamsMapsLogicalFilters(t *testing.T) {
	query, err := normalizeTMDBExploreQuery(map[string][]string{
		"mediaType": {"tv"},
		"sort":      {"releaseDate.desc"},
		"genres":    {"16", "35"},
		"language":  {"ja"},
		"minRating": {"7.5"},
		"minVotes":  {"50"},
	}, 3)
	if err != nil {
		t.Fatalf("normalizeTMDBExploreQuery returned error: %v", err)
	}
	params := tmdbExploreParams(query)
	expected := map[string]string{
		"sort_by":                "first_air_date.desc",
		"include_adult":          "false",
		"page":                   "3",
		"with_genres":            "16,35",
		"with_original_language": "ja",
		"vote_average.gte":       "7.5",
		"vote_count.gte":         "50",
	}
	for key, value := range expected {
		if params.Get(key) != value {
			t.Fatalf("expected %s=%q, got %q", key, value, params.Get(key))
		}
	}
}

func TestExploreMetadataRejectsUnsupportedSource(t *testing.T) {
	service := &Service{}
	_, err := service.ExploreMetadata(context.Background(), "unknown", ExploreQuery{Filters: map[string][]string{"mediaType": {"movie"}}})
	appErr := AsAppError(err)
	if appErr == nil || appErr.Code != "PROVIDER_NOT_SUPPORTED" {
		t.Fatalf("expected PROVIDER_NOT_SUPPORTED, got %v", err)
	}
}

func TestExploreMetadataQueriesTMDB(t *testing.T) {
	var receivedPath string
	var receivedQuery url.Values
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedPath = r.URL.Path
		receivedQuery = r.URL.Query()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"page": 2,
			"total_pages": 600,
			"total_results": 12001,
			"results": [{
				"id": 42,
				"name": "示例剧集",
				"original_name": "Sample Show",
				"first_air_date": "2025-03-01",
				"overview": "简介",
				"poster_path": "/poster.jpg",
				"genre_ids": [16, 35],
				"popularity": 88.5,
				"vote_average": 8.4
			}]
		}`))
	}))
	defer server.Close()

	service, _ := catalogTestService(t)
	ctx := context.Background()
	if _, err := service.SaveSettings(ctx, map[string]any{
		"metadataProviderConfigs": map[string]any{
			"tmdb": map[string]any{"apiServer": server.URL, "language": "zh-CN"},
		},
		"metadataProviderSecrets": map[string]any{
			"tmdb": map[string]any{"apiKey": "test-key"},
		},
	}); err != nil {
		t.Fatalf("save metadata config: %v", err)
	}

	page, err := service.ExploreMetadata(ctx, "tmdb", ExploreQuery{
		Filters: map[string][]string{
			"mediaType": {"tv"},
			"sort":      {"releaseDate.desc"},
			"genres":    {"16", "35"},
			"language":  {"ja"},
			"minRating": {"7.5"},
			"minVotes":  {"50"},
		},
		Page: 2,
	})
	if err != nil {
		t.Fatalf("ExploreMetadata returned error: %v", err)
	}
	if receivedPath != "/3/discover/tv" {
		t.Fatalf("unexpected TMDB path: %s", receivedPath)
	}
	expected := map[string]string{
		"sort_by":                "first_air_date.desc",
		"with_genres":            "16,35",
		"with_original_language": "ja",
		"vote_average.gte":       "7.5",
		"vote_count.gte":         "50",
		"page":                   "2",
		"api_key":                "test-key",
	}
	for key, value := range expected {
		if receivedQuery.Get(key) != value {
			t.Fatalf("expected TMDB query %s=%q, got %q", key, value, receivedQuery.Get(key))
		}
	}
	if page.Page != 2 || page.TotalPages != 500 || page.TotalResults != 12001 {
		t.Fatalf("unexpected page metadata: %+v", page)
	}
	if len(page.Items) != 1 || page.Items[0].Title != "示例剧集" || page.Items[0].MediaType != "tv" {
		t.Fatalf("unexpected items: %+v", page.Items)
	}
}

func TestTMDBExploreOptionsAreDefinedByProvider(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/3/genre/tv/list" {
			t.Fatalf("unexpected TMDB path: %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"genres":[{"id":35,"name":"喜剧"},{"id":18,"name":"剧情"}]}`))
	}))
	defer server.Close()
	service, _ := catalogTestService(t)
	ctx := context.Background()
	if _, err := service.SaveSettings(ctx, map[string]any{
		"metadataProviderConfigs": map[string]any{"tmdb": map[string]any{"apiServer": server.URL}},
		"metadataProviderSecrets": map[string]any{"tmdb": map[string]any{"apiKey": "test-key"}},
	}); err != nil {
		t.Fatalf("save metadata config: %v", err)
	}
	options, err := service.ExploreOptions(ctx, "tmdb", map[string][]string{"mediaType": {"tv"}})
	if err != nil {
		t.Fatalf("ExploreOptions returned error: %v", err)
	}
	keys := make([]string, 0, len(options.Filters))
	for _, group := range options.Filters {
		keys = append(keys, group.Key)
		if group.Key == "genres" && (len(group.Options) != 2 || group.Options[0].Value != "35") {
			t.Fatalf("unexpected genre options: %+v", group.Options)
		}
	}
	if len(keys) != 6 || keys[0] != "mediaType" || keys[5] != "minVotes" {
		t.Fatalf("unexpected TMDB filter groups: %v", keys)
	}
	if len(options.Defaults["mediaType"]) != 1 || options.Defaults["mediaType"][0] != "movie" {
		t.Fatalf("unexpected defaults: %+v", options.Defaults)
	}
}

func TestDoubanExploreOptionsCoverReferenceRows(t *testing.T) {
	service := &Service{}
	options, err := service.BuiltinExploreOptions(context.Background(), "douban", nil)
	if err != nil {
		t.Fatalf("BuiltinExploreOptions returned error: %v", err)
	}
	if len(options.Filters) != 5 {
		t.Fatalf("expected five filter rows, got %+v", options.Filters)
	}
	labels := []string{"类型", "排序", "风格", "地区", "年代"}
	counts := []int{2, 4, 22, 22, 13}
	for index, group := range options.Filters {
		if group.Label != labels[index] || len(group.Options) != counts[index] {
			t.Fatalf("unexpected filter %d: %+v", index, group)
		}
	}
	if options.Filters[3].Options[6].Value != "中国香港" || options.Filters[4].Options[0].Value != strconv.Itoa(time.Now().Year()) {
		t.Fatalf("unexpected Douban options: %+v", options.Filters)
	}
	if options.Defaults["sort"][0] != "U" || options.Defaults["mediaType"][0] != "movie" {
		t.Fatalf("unexpected defaults: %+v", options.Defaults)
	}
}

func TestNormalizeDoubanExploreQueryRejectsInvalidValues(t *testing.T) {
	tests := []map[string][]string{
		{"mediaType": {"music"}},
		{"sort": {"popularity.desc"}},
		{"genres": {"不存在的风格"}},
		{"regions": {"火星"}},
		{"years": {"1900"}},
		{"genres": {"动作", "喜剧"}},
		{"language": {"zh"}},
	}
	for _, filters := range tests {
		if _, err := normalizeDoubanExploreQuery(filters, 1); err == nil {
			t.Fatalf("expected validation error for %+v", filters)
		}
	}
}

func TestDoubanExploreQueriesDoubanAndFiltersSubjects(t *testing.T) {
	var receivedPath string
	var received url.Values
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedPath = r.URL.Path
		received = r.URL.Query()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"total": 41,
			"items": [
				{"id":"1001","type":"movie","title":"示例电影","year":"2025","pic":{"large":"https://img.example/poster.jpg"},"rating":{"value":8.4,"count":12345}},
				{"id":"chart-1","type":"chart","title":"榜单","year":"2025"},
				{"id":"1001","type":"movie","title":"重复电影","year":"2025"},
				{"id":"2002","type":"tv","title":"另一类型","year":"2025"}
			]
		}`))
	}))
	defer server.Close()
	service := &Service{doubanBaseURL: server.URL}
	page, err := service.BuiltinExploreMetadata(context.Background(), "douban", ExploreQuery{
		Filters: map[string][]string{
			"mediaType": {"movie"},
			"sort":      {"S"},
			"genres":    {"动作"},
			"regions":   {"韩国"},
			"years":     {"2020年代"},
		},
		Page: 2,
	})
	if err != nil {
		t.Fatalf("BuiltinExploreMetadata returned error: %v", err)
	}
	if receivedPath != "/rexxar/api/v2/movie/recommend" {
		t.Fatalf("unexpected Douban path: %s", receivedPath)
	}
	var selected map[string]string
	if err := json.Unmarshal([]byte(received.Get("selected_categories")), &selected); err != nil {
		t.Fatalf("decode selected_categories: %v", err)
	}
	if selected["类型"] != "动作" || selected["地区"] != "韩国" || selected["年代"] != "2020年代" {
		t.Fatalf("unexpected selected categories: %+v", selected)
	}
	expected := map[string]string{
		"start": "20", "count": "20", "sort": "S", "tags": "动作,韩国,2020年代", "uncollect": "false",
	}
	for key, value := range expected {
		if received.Get(key) != value {
			t.Fatalf("expected Douban query %s=%q, got %q", key, value, received.Get(key))
		}
	}
	if page.Page != 2 || page.TotalResults != 41 || page.TotalPages != 3 {
		t.Fatalf("unexpected page metadata: %+v", page)
	}
	if len(page.Items) != 1 {
		t.Fatalf("expected one movie subject, got %+v", page.Items)
	}
	item := page.Items[0]
	if item.Source != "douban" || item.ExternalID != "1001" || item.Title != "示例电影" || item.Year == nil || *item.Year != 2025 {
		t.Fatalf("unexpected item: %+v", item)
	}
	if item.VoteAverage != 8.4 || item.PosterPath == nil || *item.PosterPath != "https://img.example/poster.jpg" {
		t.Fatalf("unexpected item rating or poster: %+v", item)
	}
}
