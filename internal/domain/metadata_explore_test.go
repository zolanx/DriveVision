package domain

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestNormalizeExploreQuery(t *testing.T) {
	query, err := normalizeExploreQuery(ExploreQuery{
		MediaType: " TV ",
		Sort:      "releaseDate.desc",
		GenreIDs:  []int{16, 35, 16},
		Language:  "ZH",
		MinRating: 7.5,
		MinVotes:  25,
	})
	if err != nil {
		t.Fatalf("normalizeExploreQuery returned error: %v", err)
	}
	if query.MediaType != "tv" || query.Language != "zh" || query.Page != 1 {
		t.Fatalf("unexpected normalized query: %+v", query)
	}
	if len(query.GenreIDs) != 2 || query.GenreIDs[0] != 16 || query.GenreIDs[1] != 35 {
		t.Fatalf("genre IDs were not deduplicated and sorted: %+v", query.GenreIDs)
	}
}

func TestNormalizeExploreQueryRejectsInvalidValues(t *testing.T) {
	tests := []ExploreQuery{
		{MediaType: "person"},
		{MediaType: "movie", Sort: "created_at.desc"},
		{MediaType: "movie", Language: "zh-CN"},
		{MediaType: "movie", MinRating: 10.5},
		{MediaType: "movie", MinVotes: -1},
		{MediaType: "movie", Page: 501},
		{MediaType: "movie", GenreIDs: []int{0}},
	}
	for _, test := range tests {
		if _, err := normalizeExploreQuery(test); err == nil {
			t.Fatalf("expected validation error for %+v", test)
		}
	}
}

func TestTMDBExploreParamsMapsLogicalFilters(t *testing.T) {
	query, err := normalizeExploreQuery(ExploreQuery{
		MediaType: "tv",
		Sort:      "releaseDate.desc",
		GenreIDs:  []int{16, 35},
		Language:  "ja",
		MinRating: 7.5,
		MinVotes:  50,
		Page:      3,
	})
	if err != nil {
		t.Fatalf("normalizeExploreQuery returned error: %v", err)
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
	_, err := service.ExploreMetadata(context.Background(), "douban", ExploreQuery{MediaType: "movie"})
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
		MediaType: "tv",
		Sort:      "releaseDate.desc",
		GenreIDs:  []int{16, 35},
		Language:  "ja",
		MinRating: 7.5,
		MinVotes:  50,
		Page:      2,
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
