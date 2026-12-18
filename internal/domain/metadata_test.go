package domain

import (
	"encoding/json"
	"net/http"
	"testing"
)

func TestMetadataBaseURL(t *testing.T) {
	tests := map[string]string{
		"api.tmdb.org":           "https://api.tmdb.org",
		"https://api.tmdb.org":   "https://api.tmdb.org",
		"https://api.tmdb.org/":  "https://api.tmdb.org",
		"http://127.0.0.1:9000/": "http://127.0.0.1:9000",
	}
	for input, want := range tests {
		if got := metadataBaseURL(input); got != want {
			t.Fatalf("metadataBaseURL(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestErrorStatusMapping(t *testing.T) {
	tests := []struct {
		code   string
		status int
	}{
		{code: "VALIDATION_ERROR", status: http.StatusBadRequest},
		{code: "TMDB_NOT_CONFIGURED", status: http.StatusBadRequest},
		{code: "MEDIA_FILE_NOT_FOUND", status: http.StatusNotFound},
		{code: "DUPLICATE_SUBSCRIPTION", status: http.StatusConflict},
		{code: "TMDB_UPSTREAM_ERROR", status: http.StatusBadGateway},
		{code: "PROVIDER_NOT_SUPPORTED", status: http.StatusUnprocessableEntity},
	}
	for _, test := range tests {
		t.Run(test.code, func(t *testing.T) {
			if got := NewError(test.code, "test").Status; got != test.status {
				t.Fatalf("got status %d, want %d", got, test.status)
			}
		})
	}
}

func TestNormalizeMetadataDetailCollections(t *testing.T) {
	detail := normalizeMetadataDetail(&MetadataDetail{
		MetadataSummary: MetadataSummary{GenreIDs: nil},
		Genres:          []Genre{{ID: 16, Name: "动画"}},
		Credits:         &Credits{},
	})
	payload, err := json.Marshal(detail)
	if err != nil {
		t.Fatalf("marshal detail: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(payload, &decoded); err != nil {
		t.Fatalf("unmarshal detail: %v", err)
	}
	for _, field := range []string{"genreIds", "genres", "seasons", "countries", "certifications"} {
		if _, ok := decoded[field].([]any); !ok {
			t.Fatalf("%s = %#v, want array", field, decoded[field])
		}
	}
	genreIDs := decoded["genreIds"].([]any)
	if len(genreIDs) != 1 || genreIDs[0] != float64(16) {
		t.Fatalf("genreIds = %#v, want [16]", genreIDs)
	}
	credits, ok := decoded["credits"].(map[string]any)
	if !ok {
		t.Fatalf("credits = %#v, want object", decoded["credits"])
	}
	for _, field := range []string{"directors", "writers", "cast"} {
		if _, ok := credits[field].([]any); !ok {
			t.Fatalf("credits.%s = %#v, want array", field, credits[field])
		}
	}
}

func TestDoubanMetadataCapabilitiesExposeSubscriptionActions(t *testing.T) {
	for _, provider := range MetadataProviderDefinitions() {
		if provider.ID != "douban" {
			continue
		}
		for _, capability := range []string{"season", "discover", "discoverAll"} {
			if !provider.Capabilities[capability] {
				t.Fatalf("douban capability %q is disabled", capability)
			}
		}
		return
	}
	t.Fatal("douban metadata provider is not defined")
}
