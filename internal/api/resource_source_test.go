package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/zolanx/drivevision/internal/plugins"
)

func TestPluginListIncludesResourceSourceConfiguredState(t *testing.T) {
	server, token, _ := newSeededPluginTestServer(t)
	response, body := resourceSourceRequest(t, server.Client(), http.MethodGet, server.URL+"/api/plugins", token, nil)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/plugins = %d, body=%s", response.StatusCode, body)
	}
	var payload struct {
		Plugins []struct {
			ID         string `json:"id"`
			Enabled    bool   `json:"enabled"`
			Configured bool   `json:"configured"`
			Manifest   struct {
				Type string `json:"type"`
			} `json:"manifest"`
		} `json:"plugins"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("decode plugins: %v", err)
	}
	found := map[string]struct {
		enabled    bool
		configured bool
	}{
		"pansou": {enabled: true, configured: true},
		"juying": {enabled: false, configured: false},
	}
	for _, plugin := range payload.Plugins {
		want, ok := found[plugin.ID]
		if !ok {
			continue
		}
		if plugin.Manifest.Type != "resource-source" || plugin.Enabled != want.enabled || plugin.Configured != want.configured {
			t.Fatalf("plugin %s = enabled:%t configured:%t type:%s", plugin.ID, plugin.Enabled, plugin.Configured, plugin.Manifest.Type)
		}
		delete(found, plugin.ID)
	}
	if len(found) != 0 {
		t.Fatalf("missing builtin resource source plugins: %+v", found)
	}
}

func TestPluginConfigSavesAndClearsSecret(t *testing.T) {
	server, token, _ := newSeededPluginTestServer(t)
	client := server.Client()
	response, body := resourceSourceRequest(t, client, http.MethodPatch, server.URL+"/api/plugins/juying", token, map[string]any{
		"enabled": true,
	})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("enable juying = %d, body=%s", response.StatusCode, body)
	}
	const draftSecret = "juying-test-key"
	response, body = resourceSourceRequest(t, client, http.MethodPut, server.URL+"/api/plugins/juying", token, map[string]any{
		"values": map[string]any{"apiKey": draftSecret},
	})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("save juying key = %d, body=%s", response.StatusCode, body)
	}
	if strings.Contains(string(body), draftSecret) {
		t.Fatalf("save response leaked secret: %s", body)
	}
	var saved struct {
		Enabled    bool `json:"enabled"`
		Configured bool `json:"configured"`
	}
	if err := json.Unmarshal(body, &saved); err != nil {
		t.Fatalf("decode save response: %v", err)
	}
	if !saved.Enabled || !saved.Configured {
		t.Fatalf("saved plugin state = %+v", saved)
	}
	response, body = resourceSourceRequest(t, client, http.MethodGet, server.URL+"/api/plugins/juying", token, nil)
	if response.StatusCode != http.StatusOK || strings.Contains(string(body), draftSecret) {
		t.Fatalf("GET juying = %d, body=%s", response.StatusCode, body)
	}
	var detail struct {
		Configured bool `json:"configured"`
		Config     struct {
			SecretConfigured map[string]bool `json:"secretConfigured"`
		} `json:"config"`
	}
	if err := json.Unmarshal(body, &detail); err != nil {
		t.Fatalf("decode juying detail: %v", err)
	}
	if !detail.Configured || !detail.Config.SecretConfigured["apiKey"] {
		t.Fatalf("juying detail = %+v", detail)
	}

	response, body = resourceSourceRequest(t, client, http.MethodPut, server.URL+"/api/plugins/juying", token, map[string]any{
		"values":       map[string]any{},
		"clearSecrets": []string{"apiKey"},
	})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("clear juying key = %d, body=%s", response.StatusCode, body)
	}
	if err := json.Unmarshal(body, &saved); err != nil {
		t.Fatalf("decode clear response: %v", err)
	}
	if !saved.Enabled || saved.Configured {
		t.Fatalf("cleared plugin state = %+v", saved)
	}
	response, body = resourceSourceRequest(t, client, http.MethodGet, server.URL+"/api/plugins/juying", token, nil)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("GET cleared juying = %d, body=%s", response.StatusCode, body)
	}
	if err := json.Unmarshal(body, &detail); err != nil {
		t.Fatalf("decode cleared juying detail: %v", err)
	}
	if detail.Configured || detail.Config.SecretConfigured["apiKey"] {
		t.Fatalf("cleared juying detail = %+v", detail)
	}
}

func TestPluginResourceTestUsesDraftConfigWithoutSaving(t *testing.T) {
	server, token, _ := newSeededPluginTestServer(t)
	client := server.Client()
	var savedCalls, draftCalls atomic.Int32
	savedHealth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		savedCalls.Add(1)
		_, _ = w.Write([]byte(`{"status":"ok","plugins":[1],"channels":[1,2]}`))
	}))
	defer savedHealth.Close()
	draftHealth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		draftCalls.Add(1)
		_, _ = w.Write([]byte(`{"status":"ok","plugins":[1,2,3],"channels":[1,2,3,4]}`))
	}))
	defer draftHealth.Close()
	response, body := resourceSourceRequest(t, client, http.MethodPut, server.URL+"/api/plugins/pansou", token, map[string]any{
		"values": map[string]any{"baseUrl": savedHealth.URL},
	})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("save pansou URL = %d, body=%s", response.StatusCode, body)
	}
	response, body = resourceSourceRequest(t, client, http.MethodPost, server.URL+"/api/plugins/pansou/action", token, map[string]any{
		"action": "test",
		"params": map[string]any{
			"config": map[string]any{"baseUrl": draftHealth.URL},
		},
	})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("test pansou action = %d, body=%s", response.StatusCode, body)
	}
	var action struct {
		ActionID string `json:"actionId"`
		Result   struct {
			OK      bool           `json:"ok"`
			Message string         `json:"message"`
			Details map[string]any `json:"details"`
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &action); err != nil {
		t.Fatalf("decode action response: %v", err)
	}
	if action.ActionID != "test" || !action.Result.OK || action.Result.Details["plugins"] != float64(3) ||
		action.Result.Details["channels"] != float64(4) {
		t.Fatalf("action response = %+v", action)
	}
	if savedCalls.Load() != 0 || draftCalls.Load() != 1 {
		t.Fatalf("health calls saved=%d draft=%d", savedCalls.Load(), draftCalls.Load())
	}
	response, body = resourceSourceRequest(t, client, http.MethodGet, server.URL+"/api/plugins/pansou", token, nil)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("GET pansou = %d, body=%s", response.StatusCode, body)
	}
	var detail struct {
		Config struct {
			Values map[string]any `json:"values"`
		} `json:"config"`
	}
	if err := json.Unmarshal(body, &detail); err != nil {
		t.Fatalf("decode pansou detail: %v", err)
	}
	if detail.Config.Values["baseUrl"] != savedHealth.URL {
		t.Fatalf("draft URL was persisted: %#v", detail.Config.Values["baseUrl"])
	}
}

func TestSettingsExcludeLegacyResourceFields(t *testing.T) {
	server, cfg := testServer(t)
	client := server.Client()
	legacyKeys := []string{
		"panSouEnabled",
		"panSouBaseUrl",
		"jyingEnabled",
		"jyingApiKey",
		"jyingApiKeyConfigured",
		"jyingApiKeyEncrypted",
	}
	response, body := resourceSourceRequest(t, client, http.MethodGet, server.URL+"/api/settings", cfg.APIToken, nil)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("GET settings = %d, body=%s", response.StatusCode, body)
	}
	assertLegacySettingsAbsent(t, body, legacyKeys)
	response, body = resourceSourceRequest(t, client, http.MethodPut, server.URL+"/api/settings", cfg.APIToken, map[string]any{
		"panSouEnabled":         false,
		"panSouBaseUrl":         "https://legacy.example",
		"jyingEnabled":          true,
		"jyingApiKey":           "legacy-key",
		"jyingApiKeyConfigured": true,
		"jyingApiKeyEncrypted":  "legacy-encrypted",
	})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("PUT settings = %d, body=%s", response.StatusCode, body)
	}
	assertLegacySettingsAbsent(t, body, legacyKeys)
}

func newSeededPluginTestServer(t *testing.T) (*httptest.Server, string, *plugins.Manager) {
	t.Helper()
	server, cfg, manager := testServerWithManager(t)
	if err := manager.SeedBuiltins(context.Background()); err != nil {
		t.Fatalf("seed builtins: %v", err)
	}
	return server, cfg.APIToken, manager
}

func resourceSourceRequest(
	t *testing.T,
	client *http.Client,
	method, url, token string,
	payload any,
) (*http.Response, []byte) {
	t.Helper()
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			t.Fatalf("encode request: %v", err)
		}
		body = bytes.NewReader(encoded)
	}
	request, err := http.NewRequest(method, url, body)
	if err != nil {
		t.Fatalf("create request: %v", err)
	}
	request.Header.Set("Authorization", "Bearer "+token)
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	responseBody, err := io.ReadAll(response.Body)
	response.Body.Close()
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	return response, responseBody
}

func assertLegacySettingsAbsent(t *testing.T, body []byte, keys []string) {
	t.Helper()
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("decode settings: %v", err)
	}
	for _, key := range keys {
		if _, exists := payload[key]; exists {
			t.Fatalf("settings response still contains %s: %s", key, body)
		}
	}
}
