package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/auth"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/desktop"
)

func testDesktopServer(t *testing.T) (*httptest.Server, *config.Config, *desktop.Bootstrap) {
	t.Helper()
	bootstrap, err := desktop.NewBootstrap(time.Minute)
	if err != nil {
		t.Fatalf("new bootstrap: %v", err)
	}
	server, cfg, _ := testServerWithOptions(t, func(s *Server) {
		s.Desktop = &DesktopMode{Bootstrap: bootstrap}
	})
	cfg.Addr = strings.TrimPrefix(server.URL, "http://")
	cfg.APIToken = ""
	return server, cfg, bootstrap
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
	}
	if err := json.NewDecoder(sessionResponse.Body).Decode(&payload); err != nil {
		t.Fatalf("decode session: %v", err)
	}
	sessionResponse.Body.Close()
	if !payload.Authenticated || payload.Username != testAdminUsername {
		t.Fatalf("session = %+v, want authenticated %s", payload, testAdminUsername)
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
