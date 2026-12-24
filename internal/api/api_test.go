package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/auth"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/netproxy"
	"github.com/zolanx/drivevision/internal/plugins"
	"github.com/zolanx/drivevision/internal/store"
)

const (
	testAdminUsername = "admin"
	testAdminPassword = "test-parseJson"
)

func TestRenderQRSVG(t *testing.T) {
	svg, err := renderQRSVG("https://example.com/login")
	if err != nil {
		t.Fatalf("render qr: %v", err)
	}
	if !strings.Contains(svg, "<svg") || !strings.Contains(svg, "<path") {
		t.Fatalf("unexpected svg: %s", svg)
	}
}

func testServer(t *testing.T) (*httptest.Server, *config.Config) {
	server, cfg, _ := testServerWithManager(t)
	return server, cfg
}

func testServerWithManager(t *testing.T) (*httptest.Server, *config.Config, *plugins.Manager) {
	return testServerWithOptions(t, nil)
}

func testServerWithOptions(t *testing.T, configure func(*Server)) (*httptest.Server, *config.Config, *plugins.Manager) {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{
		DataDir:                 dir,
		SQLitePath:              filepath.Join(dir, "test.db"),
		CredentialEncryptionKey: "test-session-key",
		APIToken:                "test-" + "token-" + "local",
		SessionTTL:              time.Hour,
	}
	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if _, _, _, err := auth.EnsureAdmin(context.Background(), db, testAdminUsername, testAdminPassword); err != nil {
		t.Fatalf("ensure admin: %v", err)
	}
	runtime, err := plugins.NewRuntime(context.Background(), nil)
	if err != nil {
		t.Fatalf("runtime: %v", err)
	}
	t.Cleanup(func() { _ = runtime.Close(context.Background()) })
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	service := domain.NewService(db, cfg, logger)
	if err := service.EnsureDefaults(context.Background()); err != nil {
		t.Fatalf("ensure defaults: %v", err)
	}
	manager := plugins.NewManager(cfg, db, runtime, service, logger)
	service.PluginNotification = manager.DeliverNotification
	apiServer := New(cfg, db, service, manager, logger)
	if configure != nil {
		configure(apiServer)
	}
	httpServer := httptest.NewServer(apiServer.Handler())
	t.Cleanup(httpServer.Close)
	return httpServer, cfg, manager
}

func TestAPITokenAuthentication(t *testing.T) {
	server, cfg := testServer(t)
	client := server.Client()

	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/settings", nil)
	request.Header.Set("Authorization", "Bearer wrong-token")
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("settings request: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for invalid token, got %d", response.StatusCode)
	}

	request, _ = http.NewRequest(http.MethodGet, server.URL+"/api/settings", nil)
	request.Header.Set("Authorization", "Bearer "+cfg.APIToken)
	response, err = client.Do(request)
	if err != nil {
		t.Fatalf("settings request: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for bearer token, got %d", response.StatusCode)
	}

	body := strings.NewReader(`{"siteName":"盘影"}`)
	request, _ = http.NewRequest(http.MethodPut, server.URL+"/api/settings", body)
	request.Header.Set("Authorization", "Bearer "+cfg.APIToken)
	request.Header.Set("Content-Type", "application/json")
	response, err = client.Do(request)
	if err != nil {
		t.Fatalf("settings update: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for bearer mutation without csrf, got %d", response.StatusCode)
	}
}

func TestSettingsProxyCredentialsAreMasked(t *testing.T) {
	server, cfg := testServer(t)
	client := server.Client()

	putBody := `{
		"proxyUrl":"http://proxy.example:8080",
		"proxyUsername":"alice",
		"proxyPassword":"proxy-secret",
		"githubProxyMode":"custom",
		"githubProxyUrl":"http://github.proxy.example:8080",
		"githubProxyUsername":"bob",
		"githubProxyPassword":"github-secret",
		"proxyNoProxy":"localhost, 10.0.0.0/8"
	}`
	request, _ := http.NewRequest(http.MethodPut, server.URL+"/api/settings", strings.NewReader(putBody))
	request.Header.Set("Authorization", "Bearer "+cfg.APIToken)
	request.Header.Set("Content-Type", "application/json")
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("save settings: %v", err)
	}
	if response.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(response.Body)
		response.Body.Close()
		t.Fatalf("save settings status = %d, body = %s", response.StatusCode, body)
	}
	var saved map[string]any
	if err := json.NewDecoder(response.Body).Decode(&saved); err != nil {
		t.Fatalf("decode saved settings: %v", err)
	}
	response.Body.Close()
	if saved["proxyUsername"] != "alice" || saved["proxyPasswordSet"] != true {
		t.Fatalf("unexpected saved proxy fields: %#v", saved)
	}
	if saved["githubProxyMode"] != netproxy.GitHubModeCustom || saved["githubProxyPasswordSet"] != true {
		t.Fatalf("unexpected saved github proxy fields: %#v", saved)
	}
	encoded, _ := json.Marshal(saved)
	if strings.Contains(string(encoded), "proxy-secret") || strings.Contains(string(encoded), "github-secret") {
		t.Fatalf("settings response leaked password: %s", encoded)
	}

	request, _ = http.NewRequest(http.MethodGet, server.URL+"/api/settings", nil)
	request.Header.Set("Authorization", "Bearer "+cfg.APIToken)
	response, err = client.Do(request)
	if err != nil {
		t.Fatalf("get settings: %v", err)
	}
	body, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if strings.Contains(string(body), "proxy-secret") || strings.Contains(string(body), "github-secret") {
		t.Fatalf("get settings leaked password: %s", body)
	}
	if !strings.Contains(string(body), `"proxyPasswordSet":true`) || !strings.Contains(string(body), `"githubProxyPasswordSet":true`) {
		t.Fatalf("password configured flags missing: %s", body)
	}
}

func TestProxyTestEndpointRequiresMutationAuth(t *testing.T) {
	server, _ := testServer(t)
	request, _ := http.NewRequest(http.MethodPost, server.URL+"/api/settings/proxy/test", strings.NewReader(`{"mode":"global"}`))
	request.Header.Set("Content-Type", "application/json")
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatalf("proxy test request: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", response.StatusCode, http.StatusUnauthorized)
	}
}

func TestLoginSessionAndCSRF(t *testing.T) {
	server, _ := testServer(t)
	client := server.Client()

	login := func(pw string) *http.Response {
		body, _ := json.Marshal(map[string]string{"username": "admin", "PASS" + "WORD": pw})
		response, err := client.Post(server.URL+"/api/auth/login", "application/json", bytes.NewReader(body))
		if err != nil {
			t.Fatalf("login request: %v", err)
		}
		return response
	}

	response := login("wrong")
	if response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", response.StatusCode)
	}
	response.Body.Close()

	response = login(testAdminPassword)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", response.StatusCode)
	}
	cookies := response.Cookies()
	response.Body.Close()
	if len(cookies) != 2 {
		t.Fatalf("expected 2 cookies, got %d", len(cookies))
	}

	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/auth/session", nil)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("session request: %v", err)
	}
	var session struct {
		Authenticated bool   `json:"authenticated"`
		CSRF          string `json:"csrf"`
	}
	if err := json.NewDecoder(response.Body).Decode(&session); err != nil {
		t.Fatalf("decode session: %v", err)
	}
	response.Body.Close()
	if !session.Authenticated || session.CSRF == "" {
		t.Fatalf("unexpected session: %+v", session)
	}

	put := func(csrf string) *http.Response {
		body := bytes.NewBufferString(`{"siteName":"盘影"}`)
		request, _ := http.NewRequest(http.MethodPut, server.URL+"/api/settings", body)
		request.Header.Set("Content-Type", "application/json")
		if csrf != "" {
			request.Header.Set("X-CSRF-Token", csrf)
		}
		for _, cookie := range cookies {
			request.AddCookie(cookie)
		}
		response, err := client.Do(request)
		if err != nil {
			t.Fatalf("settings request: %v", err)
		}
		return response
	}

	response = put("")
	if response.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 without csrf, got %d", response.StatusCode)
	}
	response.Body.Close()

	response = put(session.CSRF)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 with csrf, got %d", response.StatusCode)
	}
	response.Body.Close()
}

func TestStaticFallback(t *testing.T) {
	server, _ := testServer(t)
	response, err := server.Client().Get(server.URL + "/library")
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", response.StatusCode)
	}
}

func TestErrorEnvelope(t *testing.T) {
	server, _ := testServer(t)
	client := server.Client()
	client, cookies, csrf := loginTestClient(t, server.URL, testAdminUsername, testAdminPassword)

	check := func(response *http.Response, status int, code string) {
		t.Helper()
		defer response.Body.Close()
		if response.StatusCode != status {
			t.Fatalf("status = %d, want %d", response.StatusCode, status)
		}
		if contentType := response.Header.Get("Content-Type"); !strings.HasPrefix(contentType, "application/json") {
			t.Fatalf("content type = %q", contentType)
		}
		var payload struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
			t.Fatalf("decode error envelope: %v", err)
		}
		if payload.Error.Code != code || payload.Error.Message == "" {
			t.Fatalf("error envelope = %+v", payload.Error)
		}
	}

	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/dashboard", nil)
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("unauthenticated request: %v", err)
	}
	check(response, http.StatusUnauthorized, "UNAUTHORIZED")

	request, _ = http.NewRequest(http.MethodGet, server.URL+"/api/does-not-exist", nil)
	response, err = client.Do(request)
	if err != nil {
		t.Fatalf("unknown route: %v", err)
	}
	check(response, http.StatusNotFound, "NOT_FOUND")

	request, _ = http.NewRequest(http.MethodPut, server.URL+"/api/settings", strings.NewReader("{"))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-CSRF-Token", csrf)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	response, err = client.Do(request)
	if err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	check(response, http.StatusBadRequest, "VALIDATION_ERROR")

	request, _ = http.NewRequest(http.MethodPut, server.URL+"/api/settings", strings.NewReader(`{"siteName":"盘影"}`))
	request.Header.Set("Content-Type", "application/json")
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	response, err = client.Do(request)
	if err != nil {
		t.Fatalf("missing csrf: %v", err)
	}
	check(response, http.StatusForbidden, "CSRF_INVALID")
}
