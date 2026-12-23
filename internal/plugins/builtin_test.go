package plugins

import (
	"testing"

	"github.com/zolanx/drivevision/internal/cloudprovider"
	"github.com/zolanx/drivevision/internal/domain"
)

func TestBuiltinTMDBManifestIncludesSettings(t *testing.T) {
	for _, item := range builtinPlugins {
		if item.id != "tmdb" {
			continue
		}
		manifest := builtinManifest(item)
		fields := map[string]bool{}
		for _, field := range manifest.ConfigFields {
			fields[field.Key] = true
		}
		for _, key := range []string{"apiKey", "apiServer", "imageBaseUrl", "language", "cacheTtlHours"} {
			if !fields[key] {
				t.Fatalf("TMDB manifest is missing config field %q", key)
			}
		}
		return
	}
	t.Fatal("TMDB builtin plugin not found")
}

func TestNormalizeEndpointURL(t *testing.T) {
	tests := map[string]string{
		"api.tmdb.org":             "https://api.tmdb.org",
		"https://api.tmdb.org/":    "https://api.tmdb.org",
		" http://localhost:8080/ ": "http://localhost:8080",
		"":                         "",
	}
	for input, want := range tests {
		if got := normalizeEndpointURL(input); got != want {
			t.Fatalf("normalizeEndpointURL(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestProviderErrorConvertsToAppError(t *testing.T) {
	if err := providerError(nil); err != nil {
		t.Fatalf("providerError(nil) = %v, want nil", err)
	}
	err := providerError(&cloudprovider.Error{Code: "CLOUD_CLIENT_AUTH_EXPIRED", Message: "115 登录已失效，请重新登录。"})
	appErr := domain.AsAppError(err)
	if appErr == nil || appErr.Code != "CLOUD_CLIENT_AUTH_EXPIRED" || appErr.Message != "115 登录已失效，请重新登录。" {
		t.Fatalf("providerError = %#v, want AppError", err)
	}
}
