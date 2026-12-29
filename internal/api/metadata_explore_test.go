package api

import (
	"net/http/httptest"
	"testing"
)

func TestParseExploreQuery(t *testing.T) {
	request := httptest.NewRequest(
		"GET",
		"/api/metadata/explore?source=douban&mediaType=tv&sort=R&genres=%E5%8A%A8%E4%BD%9C&regions=%E9%9F%A9%E5%9B%BD&years=2020%E5%B9%B4%E4%BB%A3&page=2",
		nil,
	)
	query, err := parseExploreQuery(request)
	if err != nil {
		t.Fatalf("parseExploreQuery returned error: %v", err)
	}
	if query.Page != 2 {
		t.Fatalf("unexpected page: %+v", query)
	}
	if query.Filters["mediaType"][0] != "tv" || query.Filters["sort"][0] != "R" ||
		query.Filters["genres"][0] != "动作" || query.Filters["regions"][0] != "韩国" ||
		query.Filters["years"][0] != "2020年代" {
		t.Fatalf("unexpected filters: %+v", query.Filters)
	}
	if _, exists := query.Filters["source"]; exists {
		t.Fatalf("source must not be treated as a filter: %+v", query.Filters)
	}
}

func TestParseExploreQuerySplitsCommaSeparatedValues(t *testing.T) {
	request := httptest.NewRequest(
		"GET",
		"/api/metadata/explore?source=tmdb&genres=16,35,16&minRating=7.5&minVotes=50",
		nil,
	)
	query, err := parseExploreQuery(request)
	if err != nil {
		t.Fatalf("parseExploreQuery returned error: %v", err)
	}
	if query.Page != 1 || len(query.Filters["genres"]) != 2 || query.Filters["genres"][0] != "16" || query.Filters["genres"][1] != "35" {
		t.Fatalf("unexpected query: %+v", query)
	}
	if query.Filters["minRating"][0] != "7.5" || query.Filters["minVotes"][0] != "50" {
		t.Fatalf("unexpected numeric filters: %+v", query.Filters)
	}
}

func TestParseExploreQueryUsesDefaults(t *testing.T) {
	request := httptest.NewRequest("GET", "/api/metadata/explore", nil)
	query, err := parseExploreQuery(request)
	if err != nil {
		t.Fatalf("parseExploreQuery returned error: %v", err)
	}
	if query.Page != 1 || len(query.Filters) != 0 {
		t.Fatalf("unexpected defaults: %+v", query)
	}
}

func TestParseExploreQueryRejectsMalformedPage(t *testing.T) {
	request := httptest.NewRequest("GET", "/api/metadata/explore?page=second", nil)
	if _, err := parseExploreQuery(request); err == nil {
		t.Fatal("expected malformed page to fail")
	}
}
