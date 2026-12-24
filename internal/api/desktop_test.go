package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/auth"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/desktop"
)

func testDesktopServer(t *testing.T, options ...func(*DesktopMode)) (*httptest.Server, *config.Config, *desktop.Bootstrap) {
	t.Helper()
	bootstrap, err := desktop.NewBootstrap(time.Minute)
	if err != nil {
		t.Fatalf("new bootstrap: %v", err)
	}
	mode := &DesktopMode{Bootstrap: bootstrap}
	for _, option := range options {
		option(mode)
	}
	server, cfg, _ := testServerWithOptions(t, func(s *Server) {
		s.Desktop = mode
	})
	cfg.Addr = strings.TrimPrefix(server.URL, "http://")
	cfg.APIToken = ""
	return server, cfg, bootstrap
}

func bootstrapSessionCookies(t *testing.T, server *httptest.Server, bootstrap *desktop.Bootstrap) (*http.Cookie, *http.Cookie) {
	t.Helper()
	client := server.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	response, err := client.Get(server.URL + "/desktop/bootstrap?code=" + bootstrap.Code())
	if err != nil {
		t.Fatalf("bootstrap request: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusFound {
		t.Fatalf("bootstrap status = %d, want 302", response.StatusCode)
	}
	var sessionCookie, csrfCookie *http.Cookie
	for _, cookie := range response.Cookies() {
		switch cookie.Name {
		case auth.SessionCookie:
			sessionCookie = cookie
		case auth.CSRFCookie:
			csrfCookie = cookie
		}
	}
	if sessionCookie == nil || csrfCookie == nil {
		t.Fatal("bootstrap did not set session and CSRF cookies")
	}
	return sessionCookie, csrfCookie
}

func TestDesktopLoginIsDisabled(t *testing.T) {
	server, _, _ := testDesktopServer(t)
	body := fmt.Sprintf(`{"username":%q,"%s":%q}`, testAdminUsername, "PASS"+"WORD", testAdminPassword)
	response, err := server.Client().Post(server.URL+"/api/auth/login", "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatalf("login request: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusForbidden {
		t.Fatalf("desktop login status = %d, want 403", response.StatusCode)
	}
}

func TestDesktopBootstrapSetsSessionOnce(t *testing.T) {
	server, _, bootstrap := testDesktopServer(t)
	client := server.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

	code := bootstrap.Code()
	response, err := client.Get(server.URL + "/desktop/bootstrap?code=" + code)
	if err != nil {
		t.Fatalf("bootstrap request: %v", err)
	}
	if response.StatusCode != http.StatusFound {
		t.Fatalf("bootstrap status = %d, want 302", response.StatusCode)
	}
	if location := response.Header.Get("Location"); location != "/" {
		t.Fatalf("bootstrap redirect = %q, want /", location)
	}
	var sessionCookie, csrfCookie *http.Cookie
	for _, cookie := range response.Cookies() {
		switch cookie.Name {
		case auth.SessionCookie:
			sessionCookie = cookie
		case auth.CSRFCookie:
			csrfCookie = cookie
		}
	}
	response.Body.Close()
	if sessionCookie == nil || csrfCookie == nil {
		t.Fatal("bootstrap did not set session and CSRF cookies")
	}

	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/auth/session", nil)
	request.AddCookie(sessionCookie)
	request.AddCookie(csrfCookie)
	sessionResponse, err := client.Do(request)
	if err != nil {
		t.Fatalf("session request: %v", err)
	}
	var payload struct {
		Authenticated bool   `json:"authenticated"`
		Username      string `json:"username"`
		Desktop       bool   `json:"desktop"`
	}
	if err := json.NewDecoder(sessionResponse.Body).Decode(&payload); err != nil {
		t.Fatalf("decode session: %v", err)
	}
	sessionResponse.Body.Close()
	if !payload.Authenticated || payload.Username != testAdminUsername {
		t.Fatalf("session = %+v, want authenticated %s", payload, testAdminUsername)
	}
	if !payload.Desktop {
		t.Fatal("desktop session payload does not flag desktop mode")
	}

	reuse, err := client.Get(server.URL + "/desktop/bootstrap?code=" + code)
	if err != nil {
		t.Fatalf("bootstrap reuse request: %v", err)
	}
	reuse.Body.Close()
	if reuse.StatusCode != http.StatusUnauthorized {
		t.Fatalf("bootstrap reuse status = %d, want 401", reuse.StatusCode)
	}
}

func TestDesktopGuardRejectsForeignHostAndOrigin(t *testing.T) {
	server, _, _ := testDesktopServer(t)
	client := server.Client()

	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/health", nil)
	request.Host = "evil.example"
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("foreign host request: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusForbidden {
		t.Fatalf("foreign host status = %d, want 403", response.StatusCode)
	}

	request, _ = http.NewRequest(http.MethodGet, server.URL+"/api/health", nil)
	request.Header.Set("Origin", "http://evil.example")
	response, err = client.Do(request)
	if err != nil {
		t.Fatalf("foreign origin request: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusForbidden {
		t.Fatalf("foreign origin status = %d, want 403", response.StatusCode)
	}

	request, _ = http.NewRequest(http.MethodGet, server.URL+"/api/health", nil)
	request.Header.Set("Origin", server.URL)
	response, err = client.Do(request)
	if err != nil {
		t.Fatalf("local origin request: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("local origin status = %d, want 200", response.StatusCode)
	}
}

func desktopRequest(
	t *testing.T,
	client *http.Client,
	method string,
	url string,
	body string,
	session *http.Cookie,
	csrf *http.Cookie,
	withCSRF bool,
) *http.Response {
	t.Helper()
	request, err := http.NewRequest(method, url, strings.NewReader(body))
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	request.AddCookie(session)
	request.AddCookie(csrf)
	if withCSRF {
		request.Header.Set("X-CSRF-Token", csrf.Value)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	return response
}

func TestDesktopHealthReportsDesktopMode(t *testing.T) {
	server, _, _ := testDesktopServer(t)
	response, err := server.Client().Get(server.URL + "/api/health")
	if err != nil {
		t.Fatalf("health request: %v", err)
	}
	defer response.Body.Close()
	var payload struct {
		Desktop bool `json:"desktop"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode health: %v", err)
	}
	if !payload.Desktop {
		t.Fatal("desktop health payload does not flag desktop mode")
	}
}

func TestDesktopInfoRequiresSession(t *testing.T) {
	server, cfg, bootstrap := testDesktopServer(t)
	client := server.Client()

	anonymous, err := client.Get(server.URL + "/api/desktop/info")
	if err != nil {
		t.Fatalf("anonymous info request: %v", err)
	}
	anonymous.Body.Close()
	if anonymous.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous info status = %d, want 401", anonymous.StatusCode)
	}

	session, csrf := bootstrapSessionCookies(t, server, bootstrap)
	response := desktopRequest(t, client, http.MethodGet, server.URL+"/api/desktop/info", "", session, csrf, false)
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("info status = %d, want 200", response.StatusCode)
	}
	var payload struct {
		DataDir string `json:"dataDir"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode info: %v", err)
	}
	if payload.DataDir != cfg.DataDir {
		t.Fatalf("dataDir = %q, want %q", payload.DataDir, cfg.DataDir)
	}
}

func TestDesktopOpenDataDir(t *testing.T) {
	var opened string
	server, cfg, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.OpenDataDir = func(path string) error {
			opened = path
			return nil
		}
	})
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)

	withoutCSRF := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/open-data-dir", "", session, csrf, false)
	withoutCSRF.Body.Close()
	if withoutCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("open-data-dir without CSRF = %d, want 403", withoutCSRF.StatusCode)
	}

	response := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/open-data-dir", "", session, csrf, true)
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("open-data-dir status = %d, want 200", response.StatusCode)
	}
	if opened != cfg.DataDir {
		t.Fatalf("opened path = %q, want %q", opened, cfg.DataDir)
	}
}

func TestDesktopOpenURLValidatesScheme(t *testing.T) {
	var opened []string
	server, _, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.OpenURL = func(rawURL string) error {
			opened = append(opened, rawURL)
			return nil
		}
	})
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)

	for _, bad := range []string{"file:///C:/Windows/win.ini", "javascript:alert(1)", "not a url"} {
		body := fmt.Sprintf(`{"url":%q}`, bad)
		response := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/open-url", body, session, csrf, true)
		response.Body.Close()
		if response.StatusCode != http.StatusBadRequest {
			t.Fatalf("url %q status = %d, want 400", bad, response.StatusCode)
		}
	}
	if len(opened) != 0 {
		t.Fatalf("opener called for invalid urls: %v", opened)
	}

	response := desktopRequest(
		t, client, http.MethodPost, server.URL+"/api/desktop/open-url",
		`{"url":"https://github.com/zolanx/DriveVision/releases"}`, session, csrf, true,
	)
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("open-url status = %d, want 200", response.StatusCode)
	}
	if len(opened) != 1 || opened[0] != "https://github.com/zolanx/DriveVision/releases" {
		t.Fatalf("opened urls = %v", opened)
	}
}

func TestDesktopInfoReportsPortAndBaseURL(t *testing.T) {
	server, cfg, bootstrap := testDesktopServer(t)
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)
	response := desktopRequest(t, server.Client(), http.MethodGet, server.URL+"/api/desktop/info", "", session, csrf, false)
	defer response.Body.Close()
	var payload struct {
		DataDir    string `json:"dataDir"`
		Port       int    `json:"port"`
		AppBaseURL string `json:"appBaseUrl"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode info: %v", err)
	}
	port, err := desktop.PortFromAddr(cfg.Addr)
	if err != nil {
		t.Fatalf("port from addr: %v", err)
	}
	if payload.Port != port {
		t.Fatalf("port = %d, want %d", payload.Port, port)
	}
	if payload.AppBaseURL != "http://"+cfg.Addr {
		t.Fatalf("appBaseUrl = %q, want http://%s", payload.AppBaseURL, cfg.Addr)
	}
}

func TestDesktopSetPortPersistsAndUpdatesBaseURL(t *testing.T) {
	changed := make(chan int, 1)
	server, cfg, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.OnPortChanged = func(port int) { changed <- port }
	})
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)
	post := func(body string) *http.Response {
		return desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/port", body, session, csrf, true)
	}

	invalid := post(`{"port":70000}`)
	invalid.Body.Close()
	if invalid.StatusCode != http.StatusBadRequest {
		t.Fatalf("invalid port status = %d, want 400", invalid.StatusCode)
	}

	current, _ := desktop.PortFromAddr(cfg.Addr)
	same := post(fmt.Sprintf(`{"port":%d}`, current))
	same.Body.Close()
	if same.StatusCode != http.StatusBadRequest {
		t.Fatalf("same port status = %d, want 400", same.StatusCode)
	}

	occupied, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("occupy port: %v", err)
	}
	defer occupied.Close()
	occupiedPort := occupied.Addr().(*net.TCPAddr).Port
	conflict := post(fmt.Sprintf(`{"port":%d}`, occupiedPort))
	conflict.Body.Close()
	if conflict.StatusCode != http.StatusConflict {
		t.Fatalf("occupied port status = %d, want 409", conflict.StatusCode)
	}

	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reserve free port: %v", err)
	}
	freePort := free.Addr().(*net.TCPAddr).Port
	_ = free.Close()

	response := post(fmt.Sprintf(`{"port":%d}`, freePort))
	var payload struct {
		OK         bool   `json:"ok"`
		Port       int    `json:"port"`
		AppBaseURL string `json:"appBaseUrl"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode set port: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK || !payload.OK || payload.Port != freePort {
		t.Fatalf("set port response = %d %+v", response.StatusCode, payload)
	}
	wantBaseURL := fmt.Sprintf("http://127.0.0.1:%d", freePort)
	if payload.AppBaseURL != wantBaseURL {
		t.Fatalf("appBaseUrl = %q, want %q", payload.AppBaseURL, wantBaseURL)
	}

	saved, err := desktop.LoadConfig(cfg.DataDir)
	if err != nil {
		t.Fatalf("load desktop config: %v", err)
	}
	if saved.Port != freePort {
		t.Fatalf("persisted port = %d, want %d", saved.Port, freePort)
	}

	settingsResponse := desktopRequest(t, client, http.MethodGet, server.URL+"/api/settings", "", session, csrf, false)
	var settings struct {
		AppBaseURL string `json:"appBaseUrl"`
	}
	if err := json.NewDecoder(settingsResponse.Body).Decode(&settings); err != nil {
		t.Fatalf("decode settings: %v", err)
	}
	settingsResponse.Body.Close()
	if settings.AppBaseURL != wantBaseURL {
		t.Fatalf("settings appBaseUrl = %q, want %q", settings.AppBaseURL, wantBaseURL)
	}

	select {
	case port := <-changed:
		if port != freePort {
			t.Fatalf("OnPortChanged port = %d, want %d", port, freePort)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("OnPortChanged was not called")
	}
}

func TestDesktopRejectsAppBaseUrlChange(t *testing.T) {
	server, _, bootstrap := testDesktopServer(t)
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)
	response := desktopRequest(
		t, server.Client(), http.MethodPut, server.URL+"/api/settings",
		`{"appBaseUrl":"http://example.com:8080"}`, session, csrf, true,
	)
	response.Body.Close()
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("appBaseUrl change status = %d, want 400", response.StatusCode)
	}
}

func TestDesktopAutostartEndpoints(t *testing.T) {
	enabled := false
	var calls []bool
	server, _, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.AutostartStatus = func() (bool, error) { return enabled, nil }
		mode.SetAutostart = func(value bool) error {
			calls = append(calls, value)
			enabled = value
			return nil
		}
	})
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)

	anonymous, err := client.Get(server.URL + "/api/desktop/autostart")
	if err != nil {
		t.Fatalf("anonymous autostart request: %v", err)
	}
	anonymous.Body.Close()
	if anonymous.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous autostart status = %d, want 401", anonymous.StatusCode)
	}

	read := func() bool {
		response := desktopRequest(t, client, http.MethodGet, server.URL+"/api/desktop/autostart", "", session, csrf, false)
		defer response.Body.Close()
		if response.StatusCode != http.StatusOK {
			t.Fatalf("autostart status = %d, want 200", response.StatusCode)
		}
		var payload struct {
			Enabled bool `json:"enabled"`
		}
		if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
			t.Fatalf("decode autostart: %v", err)
		}
		return payload.Enabled
	}
	if read() {
		t.Fatal("autostart should default to disabled")
	}

	withoutCSRF := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/autostart", `{"enabled":true}`, session, csrf, false)
	withoutCSRF.Body.Close()
	if withoutCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("autostart without CSRF = %d, want 403", withoutCSRF.StatusCode)
	}

	enable := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/autostart", `{"enabled":true}`, session, csrf, true)
	enable.Body.Close()
	if enable.StatusCode != http.StatusOK {
		t.Fatalf("enable autostart status = %d, want 200", enable.StatusCode)
	}
	if !read() {
		t.Fatal("autostart should be enabled")
	}
	if len(calls) != 1 || !calls[0] {
		t.Fatalf("autostart calls = %v, want [true]", calls)
	}
}

func TestDesktopAutostartFailureIsReported(t *testing.T) {
	server, _, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.AutostartStatus = func() (bool, error) { return false, nil }
		mode.SetAutostart = func(bool) error { return errors.New("registry denied") }
	})
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)
	response := desktopRequest(t, server.Client(), http.MethodPost, server.URL+"/api/desktop/autostart", `{"enabled":true}`, session, csrf, true)
	response.Body.Close()
	if response.StatusCode != http.StatusInternalServerError {
		t.Fatalf("autostart failure status = %d, want 500", response.StatusCode)
	}
}

func TestDesktopChecklistDismissPersists(t *testing.T) {
	server, cfg, bootstrap := testDesktopServer(t)
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)

	readDismissed := func() bool {
		response := desktopRequest(t, client, http.MethodGet, server.URL+"/api/desktop/info", "", session, csrf, false)
		defer response.Body.Close()
		var payload struct {
			ChecklistDismissed bool `json:"checklistDismissed"`
		}
		if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
			t.Fatalf("decode info: %v", err)
		}
		return payload.ChecklistDismissed
	}
	if readDismissed() {
		t.Fatal("checklist should be visible by default")
	}

	withoutCSRF := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/checklist/dismiss", "", session, csrf, false)
	withoutCSRF.Body.Close()
	if withoutCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("dismiss without CSRF = %d, want 403", withoutCSRF.StatusCode)
	}

	dismiss := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/checklist/dismiss", "", session, csrf, true)
	dismiss.Body.Close()
	if dismiss.StatusCode != http.StatusOK {
		t.Fatalf("dismiss status = %d, want 200", dismiss.StatusCode)
	}
	if !readDismissed() {
		t.Fatal("checklist should be dismissed after dismiss")
	}
	saved, err := desktop.LoadConfig(cfg.DataDir)
	if err != nil {
		t.Fatalf("load desktop config: %v", err)
	}
	if !saved.ChecklistDismissed {
		t.Fatal("dismissed state was not persisted in desktop.json")
	}
}

func TestDesktopPickFolder(t *testing.T) {
	selected := `C:\STRM`
	server, _, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.PickFolder = func() (string, error) { return selected, nil }
	})
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)

	unknown := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/pick-folder", "", session, csrf, false)
	unknown.Body.Close()
	if unknown.StatusCode != http.StatusForbidden {
		t.Fatalf("pick-folder without CSRF = %d, want 403", unknown.StatusCode)
	}

	response := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/pick-folder", "", session, csrf, true)
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("pick-folder status = %d, want 200", response.StatusCode)
	}
	var payload struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode pick folder: %v", err)
	}
	if payload.Path != selected {
		t.Fatalf("selected path = %q, want %q", payload.Path, selected)
	}
}

func TestDesktopNotificationPrefsEndpoints(t *testing.T) {
	prefs := desktop.DefaultNotificationPrefs()
	server, _, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.NotificationPrefs = func() (desktop.NotificationPrefs, error) { return prefs, nil }
		mode.SetNotificationPrefs = func(value desktop.NotificationPrefs) error {
			prefs = value
			return nil
		}
	})
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)

	anonymous, err := client.Get(server.URL + "/api/desktop/notifications")
	if err != nil {
		t.Fatalf("anonymous notification prefs request: %v", err)
	}
	anonymous.Body.Close()
	if anonymous.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous notification prefs status = %d, want 401", anonymous.StatusCode)
	}

	read := func() desktop.NotificationPrefs {
		response := desktopRequest(t, client, http.MethodGet, server.URL+"/api/desktop/notifications", "", session, csrf, false)
		defer response.Body.Close()
		if response.StatusCode != http.StatusOK {
			t.Fatalf("read notification prefs status = %d, want 200", response.StatusCode)
		}
		var payload desktop.NotificationPrefs
		if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
			t.Fatalf("decode notification prefs: %v", err)
		}
		return payload
	}
	if got := read(); got != desktop.DefaultNotificationPrefs() {
		t.Fatalf("default notification prefs = %+v", got)
	}

	withoutCSRF := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/notifications",
		`{"enabled":true,"warning":false,"error":true,"taskComplete":false}`, session, csrf, false)
	withoutCSRF.Body.Close()
	if withoutCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("notification prefs without CSRF = %d, want 403", withoutCSRF.StatusCode)
	}

	saved := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/notifications",
		`{"enabled":true,"warning":false,"error":true,"taskComplete":false}`, session, csrf, true)
	saved.Body.Close()
	if saved.StatusCode != http.StatusOK {
		t.Fatalf("save notification prefs status = %d, want 200", saved.StatusCode)
	}
	want := desktop.NotificationPrefs{Enabled: true, Warning: false, Error: true, TaskComplete: false}
	if prefs != want {
		t.Fatalf("saved notification prefs = %+v, want %+v", prefs, want)
	}
	if got := read(); got != want {
		t.Fatalf("read notification prefs = %+v, want %+v", got, want)
	}
}

func TestDesktopForegroundNotificationFeed(t *testing.T) {
	queue := &desktop.ForegroundQueue{}
	queue.Add(desktop.ForegroundNotification{
		ID: 7, EventCode: "organize.finished", Severity: "info", Title: "整理完成", LinkPath: "/tasks/organize/7",
	})
	server, _, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.ForegroundNotifications = func(after int64) ([]desktop.ForegroundNotification, int64) {
			return queue.Since(after)
		}
	})
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)

	anonymous, err := client.Get(server.URL + "/api/desktop/notifications/foreground")
	if err != nil {
		t.Fatalf("anonymous foreground feed request: %v", err)
	}
	anonymous.Body.Close()
	if anonymous.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous foreground feed status = %d, want 401", anonymous.StatusCode)
	}

	read := func(query string) ([]desktop.ForegroundNotification, int64) {
		response := desktopRequest(t, client, http.MethodGet, server.URL+"/api/desktop/notifications/foreground"+query, "", session, csrf, false)
		defer response.Body.Close()
		if response.StatusCode != http.StatusOK {
			t.Fatalf("foreground feed status = %d, want 200", response.StatusCode)
		}
		var payload struct {
			Items  []desktop.ForegroundNotification `json:"items"`
			Cursor int64                            `json:"cursor"`
		}
		if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
			t.Fatalf("decode foreground feed: %v", err)
		}
		return payload.Items, payload.Cursor
	}

	items, cursor := read("")
	if len(items) != 0 || cursor != 1 {
		t.Fatalf("initial foreground feed = %+v, cursor %d; want empty cursor 1", items, cursor)
	}
	items, cursor = read("?after=0")
	if len(items) != 1 || items[0].ID != 7 || items[0].LinkPath != "/tasks/organize/7" || cursor != 1 {
		t.Fatalf("foreground feed after=0 = %+v, cursor %d", items, cursor)
	}
	items, cursor = read("?after=1")
	if len(items) != 0 || cursor != 1 {
		t.Fatalf("foreground feed after=1 = %+v, cursor %d; want no new items", items, cursor)
	}
}

func TestDesktopBootstrapHonorsSafeNextPath(t *testing.T) {
	cases := []struct {
		next string
		want string
	}{
		{"%2Ftasks%2F3", "/tasks/3"},
		{"%2F%2Fevil.example", "/"},
		{"https%3A%2F%2Fevil.example", "/"},
		{"", "/"},
	}
	for _, testCase := range cases {
		server, _, bootstrap := testDesktopServer(t)
		client := server.Client()
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		response, err := client.Get(server.URL + "/desktop/bootstrap?code=" + bootstrap.Code() + "&next=" + testCase.next)
		if err != nil {
			t.Fatalf("bootstrap request: %v", err)
		}
		location := response.Header.Get("Location")
		response.Body.Close()
		if response.StatusCode != http.StatusFound {
			t.Fatalf("bootstrap status = %d, want 302", response.StatusCode)
		}
		if location != testCase.want {
			t.Fatalf("bootstrap next %q redirected to %q, want %q", testCase.next, location, testCase.want)
		}
	}
}
