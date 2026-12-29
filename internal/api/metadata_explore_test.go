package api

import (
	"net/http/httptest"
	"testing"
)

func TestParseExploreQuery(t *testing.T) {
	request := httptest.NewRequest(
		"GET",
		"/api/metadata/explore?mediaType=tv&sort=rating.desc&genres=16,35&language=ja&minRating=7.5&minVotes=50&page=2",
		nil,
	)
	query, err := parseExploreQuery(request)
	if err != nil {
		t.Fatalf("parseExploreQuery returned error: %v", err)
	}
	if query.MediaType != "tv" || query.Sort != "rating.desc" || query.Language != "ja" ||
		query.MinRating != 7.5 || query.MinVotes != 50 || query.Page != 2 {
		t.Fatalf("unexpected query: %+v", query)
	}
	if len(query.GenreIDs) != 2 || query.GenreIDs[0] != 16 || query.GenreIDs[1] != 35 {
		t.Fatalf("unexpected genre IDs: %+v", query.GenreIDs)
	}
}

func TestParseExploreQueryUsesDefaults(t *testing.T) {
	request := httptest.NewRequest("GET", "/api/metadata/explore", nil)
	query, err := parseExploreQuery(request)
	if err != nil {
		t.Fatalf("parseExploreQuery returned error: %v", err)
	}
	if query.MinVotes != 10 || query.Page != 1 || query.MinRating != 0 {
		t.Fatalf("unexpected defaults: %+v", query)
	}
}

func TestParseExploreQueryRejectsMalformedNumbers(t *testing.T) {
	request := httptest.NewRequest("GET", "/api/metadata/explore?minRating=high", nil)
	if _, err := parseExploreQuery(request); err == nil {
		t.Fatal("expected malformed minRating to fail")
	}
}
