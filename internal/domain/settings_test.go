package domain

import (
	"context"
	"testing"

	"github.com/zolanx/drivevision/internal/netproxy"
)

func TestSaveSettingsModelAPIKeyClearAndPreserve(t *testing.T) {
	service, _, _ := notificationTestService(t)
	ctx := context.Background()
	modelID := "custom-model"

	save := func(apiKey string, clear bool) *Settings {
		t.Helper()
		updated, err := service.SaveSettings(ctx, map[string]any{
			"modelConfigs": []map[string]any{{
				"id": modelID, "name": "Custom", "baseUrl": "https://example.com/v1",
				"modelId": "custom-1", "apiKey": apiKey, "clearApiKey": clear,
			}},
		})
		if err != nil {
			t.Fatalf("save settings: %v", err)
		}
		return updated
	}

	updated := save("secret-key", false)
	model := findModelConfig(updated.ModelConfigs, modelID)
	if model == nil || model.APIKey != "secret-key" || !model.APIKeyConfigured {
		t.Fatalf("api key was not saved: %+v", model)
	}

	updated = save("", false)
	model = findModelConfig(updated.ModelConfigs, modelID)
	if model == nil || model.APIKey != "secret-key" || !model.APIKeyConfigured {
		t.Fatalf("api key was not preserved: %+v", model)
	}

	updated = save("", true)
	model = findModelConfig(updated.ModelConfigs, modelID)
	if model == nil || model.APIKey != "" || model.APIKeyConfigured {
		t.Fatalf("api key was not cleared: %+v", model)
	}
}

func findModelConfig(models []ModelConfig, id string) *ModelConfig {
	for index := range models {
		if models[index].ID == id {
			return &models[index]
		}
	}
	return nil
}

func TestSaveProxySettingsPersistsPlainPasswordAndMasks(t *testing.T) {
	service, _, _ := notificationTestService(t)
	ctx := context.Background()
	updated, err := service.SaveSettings(ctx, map[string]any{
		"proxyUrl":            "http://proxy.example:8080",
		"proxyUsername":       "alice",
		"proxyPassword":       "s3cret",
		"githubProxyMode":     netproxy.GitHubModeCustom,
		"githubProxyUrl":      "https://github.proxy.example:8443",
		"githubProxyUsername": "bob",
		"githubProxyPassword": "github-secret",
		"proxyNoProxy":        "localhost, .corp.example, 10.0.0.0/8",
	})
	if err != nil {
		t.Fatalf("save proxy settings: %v", err)
	}
	if updated.ProxyURL != "http://proxy.example:8080" || updated.ProxyUsername != "alice" || !updated.ProxyPasswordSet {
		t.Fatalf("unexpected global proxy: %+v", updated)
	}
	if updated.ProxyPassword != "s3cret" {
		t.Fatalf("plain password not returned to service: %q", updated.ProxyPassword)
	}
	if updated.GitHubProxyMode != netproxy.GitHubModeCustom || !updated.GitHubProxyPasswordSet || updated.GitHubProxyPassword != "github-secret" {
		t.Fatalf("unexpected github proxy: %+v", updated)
	}

	raw, err := service.Store.GetSetting(ctx, "proxyPassword")
	if err != nil {
		t.Fatalf("read stored password: %v", err)
	}
	if raw != `"s3cret"` {
		t.Fatalf("expected plaintext stored setting, got %s", raw)
	}

	updated, err = service.SaveSettings(ctx, map[string]any{"proxyUrl": "http://proxy2.example:8080"})
	if err != nil {
		t.Fatalf("preserve password: %v", err)
	}
	if !updated.ProxyPasswordSet || updated.ProxyPassword != "s3cret" {
		t.Fatalf("password should be preserved: %+v", updated)
	}

	updated, err = service.SaveSettings(ctx, map[string]any{"clearProxyPassword": true, "proxyUsername": ""})
	if err != nil {
		t.Fatalf("clear password: %v", err)
	}
	if updated.ProxyPasswordSet || updated.ProxyPassword != "" {
		t.Fatalf("password should be cleared: %+v", updated)
	}
}

func TestSaveProxySettingsValidation(t *testing.T) {
	service, _, _ := notificationTestService(t)
	ctx := context.Background()
	invalid := []map[string]any{
		{"proxyUrl": "socks5://127.0.0.1:1080"},
		{"proxyUrl": "http://user:pass@127.0.0.1:7890"},
		{"proxyUrl": "http://proxy.example:8080", "proxyUsername": "alice"},
		{"proxyUrl": "http://proxy.example:8080", "proxyPassword": "secret"},
		{"githubProxyMode": netproxy.GitHubModeCustom, "githubProxyUrl": ""},
		{"proxyNoProxy": "localhost:8080"},
	}
	for _, patch := range invalid {
		if _, err := service.SaveSettings(ctx, patch); err == nil {
			t.Fatalf("patch %#v should fail validation", patch)
		}
	}
	if _, err := service.SaveSettings(ctx, map[string]any{
		"proxyUrl": "http://proxy.example:8080", "proxyUsername": "alice", "proxyPassword": "secret",
	}); err != nil {
		t.Fatalf("valid credentials rejected: %v", err)
	}
}

func TestProxyConfigUsesNewFieldsAndIgnoresLegacy(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	if err := db.PutSettingValue(ctx, "proxyHttp", "http://legacy-http:8080"); err != nil {
		t.Fatalf("legacy proxyHttp: %v", err)
	}
	if err := db.PutSettingValue(ctx, "proxyHttps", "http://legacy-https:8080"); err != nil {
		t.Fatalf("legacy proxyHttps: %v", err)
	}
	settings, err := service.GetSettings(ctx)
	if err != nil {
		t.Fatalf("get settings: %v", err)
	}
	if settings.ProxyURL != "" || settings.GitHubProxyMode != netproxy.GitHubModeGlobal {
		t.Fatalf("legacy proxy fields should be ignored: %+v", settings)
	}
	netproxy.Configure(ProxyConfig(*settings))
	if netproxy.Current().Global.URL != "" {
		t.Fatalf("unexpected configured proxy: %+v", netproxy.Current())
	}
}
