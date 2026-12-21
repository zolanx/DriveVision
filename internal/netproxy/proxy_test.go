package netproxy

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

func TestResolveProxyRoutes(t *testing.T) {
	cfg := Config{
		Global:     Endpoint{URL: "http://global.proxy:8080"},
		GitHub:     Endpoint{URL: "http://github.proxy:8080"},
		GitHubMode: GitHubModeCustom,
		Bypass:     "example.org, github.com, 10.0.0.0/8",
	}
	cases := []struct {
		target  string
		route   string
		proxy   string
		wantErr bool
	}{
		{"https://api.themoviedb.org/3", RouteGlobal, "http://global.proxy:8080", false},
		{"https://github.com/o/r/releases", RouteDirect, "", false},
		{"https://raw.githubusercontent.com/o/r/HEAD/plugins.json", RouteGitHub, "http://github.proxy:8080", false},
		{"https://objects.githubusercontent.com/file", RouteGitHub, "http://github.proxy:8080", false},
		{"https://api.github.com/zen", RouteDirect, "", false},
		{"https://example.org/a", RouteDirect, "", false},
		{"http://localhost:8080", RouteDirect, "", false},
		{"http://127.0.0.1:8080", RouteDirect, "", false},
		{"http://192.168.1.2:8080", RouteDirect, "", false},
		{"http://10.1.2.3", RouteDirect, "", false},
		{"http://nas:8080", RouteGlobal, "http://global.proxy:8080", false},
		{"http://[fd00::1]:8080", RouteDirect, "", false},
	}
	for _, tc := range cases {
		t.Run(tc.target, func(t *testing.T) {
			target, _ := url.Parse(tc.target)
			resolved, err := Resolve(cfg, target)
			if tc.wantErr != (err != nil) {
				t.Fatalf("err = %v, wantErr = %v", err, tc.wantErr)
			}
			if resolved.Route != tc.route {
				t.Fatalf("route = %q, want %q", resolved.Route, tc.route)
			}
			gotProxy := ""
			if resolved.Proxy != nil {
				gotProxy = resolved.Proxy.String()
			}
			if gotProxy != tc.proxy {
				t.Fatalf("proxy = %q, want %q", gotProxy, tc.proxy)
			}
		})
	}
}

func TestResolveBypassWinsOverGitHubCustomProxy(t *testing.T) {
	cfg := Config{
		Global:     Endpoint{URL: "http://global.proxy:8080"},
		GitHub:     Endpoint{URL: "http://github.proxy:8080"},
		GitHubMode: GitHubModeCustom,
		Bypass:     "github.com",
	}
	target, _ := url.Parse("https://github.com/o/r")
	resolved, err := Resolve(cfg, target)
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if resolved.Proxy != nil || resolved.Route != RouteDirect {
		t.Fatalf("expected direct route, got %+v", resolved)
	}
}

func TestResolveBypassAcceptsOneEntryPerLine(t *testing.T) {
	cfg := Config{
		Global: Endpoint{URL: "http://global.proxy:8080"},
		Bypass: "localhost\n.example.org\n192.168.0.0/16",
	}
	target, _ := url.Parse("https://api.example.org/file")
	resolved, err := Resolve(cfg, target)
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if resolved.Proxy != nil || resolved.Route != RouteDirect {
		t.Fatalf("expected newline-separated bypass to route directly, got %+v", resolved)
	}
}

func TestResolveGitHubDirectMode(t *testing.T) {
	cfg := Config{Global: Endpoint{URL: "http://global.proxy:8080"}, GitHubMode: GitHubModeDirect}
	for _, raw := range []string{"https://github.com", "https://raw.githubusercontent.com", "https://objects.githubusercontent.com"} {
		target, _ := url.Parse(raw)
		resolved, err := Resolve(cfg, target)
		if err != nil || resolved.Proxy != nil || resolved.Route != RouteDirect {
			t.Fatalf("%s: resolved = %+v, err = %v", raw, resolved, err)
		}
	}
	target, _ := url.Parse("https://api.themoviedb.org")
	resolved, err := Resolve(cfg, target)
	if err != nil || resolved.Proxy == nil || resolved.Route != RouteGlobal {
		t.Fatalf("non-github should use global proxy: %+v, %v", resolved, err)
	}
}

func TestResolveEndpointCredentials(t *testing.T) {
	cfg := Config{
		Global: Endpoint{URL: "https://proxy.example:8443", Username: "alice", Password: "s3cret"},
	}
	target, _ := url.Parse("https://example.com")
	resolved, err := Resolve(cfg, target)
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if resolved.Proxy.User == nil {
		t.Fatal("proxy credentials missing")
	}
	password, _ := resolved.Proxy.User.Password()
	if resolved.Proxy.User.Username() != "alice" || password != "s3cret" {
		t.Fatalf("unexpected credentials: %v", resolved.Proxy.User)
	}
}

func TestValidateProxyInputs(t *testing.T) {
	for _, raw := range []string{
		"http://127.0.0.1:7890", "https://proxy.example:8443", "",
	} {
		if _, err := ValidateURL(raw); err != nil {
			t.Fatalf("ValidateURL(%q): %v", raw, err)
		}
	}
	for _, raw := range []string{
		"socks5://127.0.0.1:1080", "http://user:pass@127.0.0.1:7890", "http://127.0.0.1:7890/path", "127.0.0.1:7890",
	} {
		if _, err := ValidateURL(raw); err == nil {
			t.Fatalf("ValidateURL(%q) should fail", raw)
		}
	}
	if err := ValidateBypass("localhost, .example.com, 10.0.0.0/8, 192.168.1.10"); err != nil {
		t.Fatalf("valid bypass rejected: %v", err)
	}
	if err := ValidateBypass("localhost 127.0.0.0/8\n10.0.0.0/8\t172.16.0.0/12"); err != nil {
		t.Fatalf("whitespace-separated bypass rejected: %v", err)
	}
	for _, raw := range []string{"localhost:8080", "http://example.com", "bad_host"} {
		if err := ValidateBypass(raw); err == nil {
			t.Fatalf("ValidateBypass(%q) should fail", raw)
		}
	}
}

func TestProbeDirectAndThroughProxy(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("ok"))
	}))
	defer target.Close()

	direct, err := Probe(context.Background(), Config{}, target.URL, 3*time.Second)
	if err != nil {
		t.Fatalf("direct probe: %v", err)
	}
	if direct.ViaProxy || direct.Route != RouteDirect {
		t.Fatalf("unexpected direct result: %+v", direct)
	}

	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("via proxy"))
	}))
	defer proxy.Close()
	through, err := Probe(context.Background(), Config{Global: Endpoint{URL: proxy.URL}}, "http://example.test/resource", 3*time.Second)
	if err != nil {
		t.Fatalf("proxy probe: %v", err)
	}
	if !through.ViaProxy || through.Route != RouteGlobal {
		t.Fatalf("unexpected proxied result: %+v", through)
	}
}

func TestProbeProxyAuthenticationFailure(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer target.Close()
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusProxyAuthRequired)
	}))
	defer proxy.Close()
	_, err := Probe(context.Background(), Config{Global: Endpoint{URL: proxy.URL}}, "http://example.test/resource", 3*time.Second)
	if err == nil {
		t.Fatal("expected proxy authentication error")
	}
	probeErr, ok := err.(*ProbeError)
	if !ok || probeErr.Stage != "proxy" {
		t.Fatalf("expected proxy-stage error, got %#v", err)
	}
}

func TestInstalledDefaultTransportUsesProxy(t *testing.T) {
	original := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = original })

	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("proxied"))
	}))
	defer proxy.Close()
	Configure(Config{Global: Endpoint{URL: proxy.URL}})
	t.Cleanup(func() { Configure(Config{}) })
	InstallDefaultTransport()

	client := &http.Client{Timeout: 3 * time.Second}
	response, err := client.Get("http://example.invalid/through-proxy")
	if err != nil {
		t.Fatalf("request through installed transport: %v", err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)
	if string(body) != "proxied" {
		t.Fatalf("body = %q, want proxied", body)
	}
}
