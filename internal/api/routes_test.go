package api

import (
	"net/http"
	"testing"
)

type routeContract struct {
	method string
	path   string
	status int
}

var apiRouteContracts = []routeContract{
	{http.MethodGet, "/api/health", http.StatusOK},
	{http.MethodPost, "/api/auth/login", http.StatusBadRequest},
	{http.MethodPost, "/api/auth/logout", http.StatusOK},
	{http.MethodGet, "/api/auth/session", http.StatusOK},
	{http.MethodGet, "/api/profile", http.StatusUnauthorized},
	{http.MethodPut, "/api/profile", http.StatusUnauthorized},
	{http.MethodGet, "/api/profile/avatar", http.StatusUnauthorized},
	{http.MethodPost, profilePasswordPath, http.StatusUnauthorized},
	{http.MethodGet, "/api/dashboard", http.StatusUnauthorized},
	{http.MethodGet, "/api/logs", http.StatusUnauthorized},
	{http.MethodGet, "/api/logs/stream", http.StatusUnauthorized},
	{http.MethodGet, "/api/settings", http.StatusUnauthorized},
	{http.MethodPut, "/api/settings", http.StatusUnauthorized},
	{http.MethodPut, "/api/settings/models", http.StatusUnauthorized},
	{http.MethodPost, "/api/settings/models/test", http.StatusUnauthorized},
	{http.MethodDelete, "/api/settings/models/1", http.StatusUnauthorized},
	{http.MethodDelete, "/api/settings/metadata-cache", http.StatusUnauthorized},
	{http.MethodGet, "/api/settings/notifications", http.StatusUnauthorized},
	{http.MethodGet, "/api/settings/notifications/channels", http.StatusUnauthorized},
	{http.MethodPost, "/api/settings/notifications/channels", http.StatusUnauthorized},
	{http.MethodPatch, "/api/settings/notifications/channels/order", http.StatusUnauthorized},
	{http.MethodPatch, "/api/settings/notifications/channels/1", http.StatusUnauthorized},
	{http.MethodDelete, "/api/settings/notifications/channels/1", http.StatusUnauthorized},
	{http.MethodPost, "/api/settings/notifications/channels/1/test", http.StatusUnauthorized},
	{http.MethodGet, "/api/subscriptions", http.StatusUnauthorized},
	{http.MethodPost, "/api/subscriptions", http.StatusUnauthorized},
	{http.MethodPost, "/api/subscriptions/cancel", http.StatusUnauthorized},
	{http.MethodPost, "/api/subscriptions/ignore-remaining", http.StatusUnauthorized},
	{http.MethodPost, "/api/subscriptions/restore-ignored", http.StatusUnauthorized},
	{http.MethodPatch, "/api/subscriptions/target", http.StatusUnauthorized},
	{http.MethodGet, "/api/subscriptions/options", http.StatusUnauthorized},
	{http.MethodGet, "/api/episodes", http.StatusUnauthorized},
	{http.MethodGet, "/api/catalog", http.StatusUnauthorized},
	{http.MethodGet, "/api/catalog/tmdb/tv/1", http.StatusUnauthorized},
	{http.MethodGet, "/api/metadata/search", http.StatusUnauthorized},
	{http.MethodGet, "/api/metadata/discover", http.StatusUnauthorized},
	{http.MethodGet, "/api/metadata/explore", http.StatusUnauthorized},
	{http.MethodGet, "/api/metadata/explore/options", http.StatusUnauthorized},
	{http.MethodGet, "/api/metadata/explore/sources", http.StatusUnauthorized},
	{http.MethodGet, "/api/metadata/detail", http.StatusUnauthorized},
	{http.MethodGet, "/api/metadata/season", http.StatusUnauthorized},
	{http.MethodGet, "/api/metadata/image", http.StatusUnauthorized},
	{http.MethodGet, "/api/calendar", http.StatusUnauthorized},
	{http.MethodGet, "/api/cloud-clients", http.StatusUnauthorized},
	{http.MethodPatch, "/api/cloud-clients/1", http.StatusUnauthorized},
	{http.MethodGet, "/api/cloud-clients/order", http.StatusUnauthorized},
	{http.MethodPut, "/api/cloud-clients/order", http.StatusUnauthorized},
	{http.MethodGet, "/api/cloud-accounts", http.StatusUnauthorized},
	{http.MethodPost, "/api/cloud-accounts", http.StatusUnauthorized},
	{http.MethodPatch, "/api/cloud-accounts/1", http.StatusUnauthorized},
	{http.MethodDelete, "/api/cloud-accounts/1", http.StatusUnauthorized},
	{http.MethodPost, "/api/cloud-accounts/1/refresh", http.StatusUnauthorized},
	{http.MethodPost, "/api/cloud-accounts/qr/start", http.StatusUnauthorized},
	{http.MethodPost, "/api/cloud-accounts/qr/poll", http.StatusUnauthorized},
	{http.MethodGet, "/api/library", http.StatusUnauthorized},
	{http.MethodGet, "/api/library/tv/1", http.StatusUnauthorized},
	{http.MethodDelete, "/api/library/tv/1", http.StatusUnauthorized},
	{http.MethodPost, "/api/library/tv/1/scan", http.StatusUnauthorized},
	{http.MethodPost, "/api/library/tv/1/cleanup", http.StatusUnauthorized},
	{http.MethodPost, "/api/library/tv/1/dedupe", http.StatusUnauthorized},
	{http.MethodPost, "/api/library/tv/1/rename", http.StatusUnauthorized},
	{http.MethodPost, "/api/library/tv/1/work-organize", http.StatusUnauthorized},
	{http.MethodGet, "/api/library/imports/folders", http.StatusUnauthorized},
	{http.MethodPost, "/api/library/imports", http.StatusUnauthorized},
	{http.MethodGet, "/api/library/imports/1", http.StatusUnauthorized},
	{http.MethodPost, "/api/library/imports/1/retry", http.StatusUnauthorized},
	{http.MethodPost, "/api/library/imports/1/items/1/match", http.StatusUnauthorized},
	{http.MethodPost, "/api/library/imports/1/items/1/ignore", http.StatusUnauthorized},
	{http.MethodGet, "/api/media-links/options", http.StatusUnauthorized},
	{http.MethodGet, "/api/media-links/status", http.StatusUnauthorized},
	{http.MethodGet, "/api/media-status", http.StatusUnauthorized},
	{http.MethodPost, "/api/media-status/batch", http.StatusUnauthorized},
	{http.MethodPost, "/api/media-links/rematch", http.StatusUnauthorized},
	{http.MethodGet, "/api/media-links/conflicts", http.StatusUnauthorized},
	{http.MethodPost, "/api/media-links/conflicts/1/resolve", http.StatusUnauthorized},
	{http.MethodGet, "/api/media-organize", http.StatusUnauthorized},
	{http.MethodDelete, "/api/media-organize/1", http.StatusUnauthorized},
	{http.MethodPost, "/api/media-organize/1/organize", http.StatusUnauthorized},
	{http.MethodPost, "/api/media-organize/1/strm", http.StatusUnauthorized},
	{http.MethodPost, "/api/strm/rebuild", http.StatusUnauthorized},
	{http.MethodGet, "/api/strm/1", http.StatusForbidden},
	{http.MethodGet, "/api/inspections", http.StatusUnauthorized},
	{http.MethodPost, "/api/inspections", http.StatusUnauthorized},
	{http.MethodGet, "/api/inspections/1", http.StatusUnauthorized},
	{http.MethodGet, "/api/tasks", http.StatusUnauthorized},
	{http.MethodGet, "/api/tasks/inspection/1", http.StatusUnauthorized},
	{http.MethodPost, "/api/tasks/inspection/1/stop", http.StatusUnauthorized},
	{http.MethodGet, "/api/notifications", http.StatusUnauthorized},
	{http.MethodDelete, "/api/notifications", http.StatusUnauthorized},
	{http.MethodPost, "/api/notifications/read", http.StatusUnauthorized},
	{http.MethodGet, "/api/notifications/unread-count", http.StatusUnauthorized},
	{http.MethodGet, "/api/plugins", http.StatusUnauthorized},
	{http.MethodPost, "/api/plugins/install", http.StatusUnauthorized},
	{http.MethodPost, "/api/plugins/upload", http.StatusUnauthorized},
	{http.MethodGet, "/api/plugins/developer-mode", http.StatusUnauthorized},
	{http.MethodPatch, "/api/plugins/developer-mode", http.StatusUnauthorized},
	{http.MethodGet, "/api/plugins/install-progress?id=test", http.StatusUnauthorized},
	{http.MethodGet, "/api/plugins/repositories", http.StatusUnauthorized},
	{http.MethodPut, "/api/plugins/market-settings", http.StatusUnauthorized},
	{http.MethodPost, "/api/plugins/repositories", http.StatusUnauthorized},
	{http.MethodPost, "/api/plugins/repositories/install", http.StatusUnauthorized},
	{http.MethodPost, "/api/plugins/repositories/1", http.StatusUnauthorized},
	{http.MethodDelete, "/api/plugins/repositories/1", http.StatusUnauthorized},
	{http.MethodGet, "/api/plugins/repositories/1/icon", http.StatusUnauthorized},
	{http.MethodGet, "/api/plugins/sample-wasm", http.StatusUnauthorized},
	{http.MethodGet, "/api/plugins/sample-wasm/export", http.StatusUnauthorized},
	{http.MethodPost, "/api/plugins/sample-wasm/import", http.StatusUnauthorized},
}

func TestAPIRouteContracts(t *testing.T) {
	server, _ := testServer(t)
	client := server.Client()
	if len(apiRouteContracts) != 107 {
		t.Fatalf("route contract count = %d, want 107", len(apiRouteContracts))
	}
	for _, route := range apiRouteContracts {
		request, err := http.NewRequest(route.method, server.URL+route.path, nil)
		if err != nil {
			t.Fatalf("build request %s %s: %v", route.method, route.path, err)
		}
		response, err := client.Do(request)
		if err != nil {
			t.Fatalf("%s %s: %v", route.method, route.path, err)
		}
		response.Body.Close()
		if response.StatusCode != route.status {
			t.Fatalf("%s %s = %d, want %d", route.method, route.path, response.StatusCode, route.status)
		}
	}
}

func TestLegacyResourceTestRoutesRemoved(t *testing.T) {
	server, _ := testServer(t)
	for _, path := range []string{"/api/settings/pansou/test", "/api/settings/jying/test"} {
		response, err := server.Client().Post(server.URL+path, "application/json", nil)
		if err != nil {
			t.Fatalf("POST %s: %v", path, err)
		}
		response.Body.Close()
		if response.StatusCode != http.StatusNotFound {
			t.Fatalf("POST %s = %d, want %d", path, response.StatusCode, http.StatusNotFound)
		}
	}
}
