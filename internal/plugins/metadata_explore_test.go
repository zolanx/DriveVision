package plugins

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/zolanx/drivevision/internal/domain"
)

func TestMetadataExploreFlowsThroughMetadataPlugins(t *testing.T) {
	manager, _, _ := testManager(t)
	ctx := context.Background()
	if err := manager.service.EnsureDefaults(ctx); err != nil {
		t.Fatalf("ensure defaults: %v", err)
	}
	if err := manager.SeedBuiltins(ctx); err != nil {
		t.Fatalf("seed builtins: %v", err)
	}

	options, err := manager.service.ExploreOptions(ctx, "douban", map[string][]string{"mediaType": {"movie"}})
	if err != nil {
		t.Fatalf("douban explore options: %v", err)
	}
	if len(options.Filters) != 5 || options.Filters[2].Label != "风格" || options.Filters[3].Label != "地区" || options.Filters[4].Label != "年代" {
		t.Fatalf("unexpected douban filter definition: %+v", options.Filters)
	}

	var receivedPath string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/3/genre/movie/list" {
			_, _ = w.Write([]byte(`{"genres":[{"id":35,"name":"喜剧"}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"page":1,"total_pages":2,"total_results":21,"results":[{"id":42,"title":"示例电影","release_date":"2025-01-01","vote_average":8.1}]}`))
	}))
	defer server.Close()
	if _, err := manager.service.SaveSettings(ctx, map[string]any{
		"metadataProviderConfigs": map[string]any{"tmdb": map[string]any{"apiServer": server.URL}},
		"metadataProviderSecrets": map[string]any{"tmdb": map[string]any{"apiKey": "test-key"}},
	}); err != nil {
		t.Fatalf("save tmdb config: %v", err)
	}

	tmdbOptions, err := manager.service.ExploreOptions(ctx, "tmdb", map[string][]string{"mediaType": {"movie"}})
	if err != nil {
		t.Fatalf("tmdb explore options: %v", err)
	}
	if receivedPath != "/3/genre/movie/list" || len(tmdbOptions.Filters) != 6 {
		t.Fatalf("tmdb options did not use plugin path: path=%q options=%+v", receivedPath, tmdbOptions.Filters)
	}
	page, err := manager.service.ExploreMetadata(ctx, "tmdb", domain.ExploreQuery{
		Filters: map[string][]string{"mediaType": {"movie"}, "genres": {"35"}},
		Page:    1,
	})
	if err != nil {
		t.Fatalf("tmdb explore metadata: %v", err)
	}
	if receivedPath != "/3/discover/movie" || len(page.Items) != 1 || page.Items[0].Title != "示例电影" {
		t.Fatalf("unexpected tmdb explore page: path=%q page=%+v", receivedPath, page)
	}
}

func TestExploreRejectsSourceWithoutMetadataProviderCapability(t *testing.T) {
	manager, _, _ := testManager(t)
	ctx := context.Background()
	if err := manager.SeedBuiltins(ctx); err != nil {
		t.Fatalf("seed builtins: %v", err)
	}
	_, err := manager.service.ExploreOptions(ctx, "pansou", nil)
	appErr := domain.AsAppError(err)
	if appErr == nil || appErr.Code != "PROVIDER_NOT_SUPPORTED" {
		t.Fatalf("expected PROVIDER_NOT_SUPPORTED, got %v", err)
	}
}
