package plugins

import "testing"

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
