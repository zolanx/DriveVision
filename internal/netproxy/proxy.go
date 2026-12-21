package netproxy

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"time"
	"unicode"
)

const (
	GitHubModeGlobal = "global"
	GitHubModeDirect = "direct"
	GitHubModeCustom = "custom"

	RouteGlobal = "global"
	RouteGitHub = "github"
	RouteDirect = "direct"
)

type Endpoint struct {
	URL      string
	Username string
	Password string
}

type Config struct {
	Global     Endpoint
	GitHub     Endpoint
	GitHubMode string
	Bypass     string
}

type Resolved struct {
	Proxy *url.URL
	Route string
}

type ProbeError struct {
	Stage string
	Err   error
}

func (e *ProbeError) Error() string {
	if e.Err == nil {
		return e.Stage
	}
	return fmt.Sprintf("%s: %v", e.Stage, e.Err)
}

func (e *ProbeError) Unwrap() error { return e.Err }

type ProbeResult struct {
	Latency  time.Duration
	ViaProxy bool
	Route    string
}

var current atomic.Pointer[Config]

func init() {
	current.Store(&Config{})
}

func Configure(cfg Config) {
	current.Store(&cfg)
}

func Current() Config {
	cfg := current.Load()
	if cfg == nil {
		return Config{}
	}
	return *cfg
}

func Proxy(request *http.Request) (*url.URL, error) {
	cfg := current.Load()
	if cfg == nil || request == nil || request.URL == nil {
		return nil, nil
	}
	resolved, err := Resolve(*cfg, request.URL)
	if err != nil {
		return nil, err
	}
	return resolved.Proxy, nil
}

func Resolve(cfg Config, target *url.URL) (Resolved, error) {
	if target == nil {
		return Resolved{Route: RouteDirect}, nil
	}
	host := normalizeHost(target.Hostname())
	if bypass(host, cfg.Bypass) {
		return Resolved{Route: RouteDirect}, nil
	}
	if isLocalOrPrivate(host) {
		return Resolved{Route: RouteDirect}, nil
	}
	endpoint := cfg.Global
	route := RouteGlobal
	if isGitHubHost(host) {
		switch strings.ToLower(strings.TrimSpace(cfg.GitHubMode)) {
		case GitHubModeDirect:
			return Resolved{Route: RouteDirect}, nil
		case GitHubModeCustom:
			if strings.TrimSpace(cfg.GitHub.URL) == "" {
				return Resolved{}, errors.New("github proxy URL is empty")
			}
			endpoint = cfg.GitHub
			route = RouteGitHub
		default:
			route = RouteGlobal
		}
	}
	proxyURL, err := endpointURL(endpoint)
	if err != nil {
		return Resolved{}, err
	}
	if proxyURL == nil {
		return Resolved{Route: RouteDirect}, nil
	}
	return Resolved{Proxy: proxyURL, Route: route}, nil
}

func endpointURL(endpoint Endpoint) (*url.URL, error) {
	raw := strings.TrimSpace(endpoint.URL)
	if raw == "" {
		return nil, nil
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return nil, err
	}
	if !strings.EqualFold(parsed.Scheme, "http") && !strings.EqualFold(parsed.Scheme, "https") {
		return nil, errors.New("proxy URL must use http or https")
	}
	if parsed.Hostname() == "" {
		return nil, errors.New("proxy URL host is empty")
	}
	if parsed.User != nil {
		return nil, errors.New("proxy URL must not contain credentials")
	}
	username := strings.TrimSpace(endpoint.Username)
	secret := endpoint.Password
	if username == "" && secret != "" {
		return nil, errors.New("proxy username is required when a credential is set")
	}
	if username != "" && secret == "" {
		return nil, errors.New("proxy credential is required when username is set")
	}
	if username != "" {
		parsed.User = url.UserPassword(username, secret)
	}
	return parsed, nil
}

func InstallDefaultTransport() {
	base, ok := http.DefaultTransport.(*http.Transport)
	var transport *http.Transport
	if ok {
		transport = base.Clone()
	} else {
		transport = &http.Transport{}
	}
	transport.Proxy = Proxy
	http.DefaultTransport = transport
}

func Probe(ctx context.Context, cfg Config, targetRaw string, timeout time.Duration) (ProbeResult, error) {
	started := time.Now()
	target, err := url.Parse(targetRaw)
	if err != nil || target.Host == "" {
		return ProbeResult{}, &ProbeError{Stage: "target", Err: errors.New("invalid probe target")}
	}
	if timeout <= 0 {
		timeout = 12 * time.Second
	}
	probeCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	resolved, err := Resolve(cfg, target)
	if err != nil {
		return ProbeResult{}, &ProbeError{Stage: "proxy", Err: err}
	}
	if resolved.Proxy != nil {
		if err := checkProxyReachable(probeCtx, resolved.Proxy); err != nil {
			return ProbeResult{}, &ProbeError{Stage: "proxy", Err: err}
		}
	}
	base, ok := http.DefaultTransport.(*http.Transport)
	var transport *http.Transport
	if ok {
		transport = base.Clone()
	} else {
		transport = &http.Transport{}
	}
	resolvedProxy := resolved.Proxy
	transport.Proxy = func(*http.Request) (*url.URL, error) {
		if resolvedProxy == nil {
			return nil, nil
		}
		clone := *resolvedProxy
		return &clone, nil
	}
	defer transport.CloseIdleConnections()

	request, err := http.NewRequestWithContext(probeCtx, http.MethodGet, target.String(), nil)
	if err != nil {
		return ProbeResult{}, &ProbeError{Stage: "target", Err: err}
	}
	request.Header.Set("User-Agent", "DriveVision-Proxy-Test")
	client := &http.Client{Transport: transport, Timeout: timeout}
	response, err := client.Do(request)
	if err != nil {
		stage := "target"
		if resolved.Proxy != nil && isProxyTunnelError(err) {
			stage = "proxy"
		}
		return ProbeResult{}, &ProbeError{Stage: stage, Err: err}
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusProxyAuthRequired {
		return ProbeResult{}, &ProbeError{Stage: "proxy", Err: errors.New("proxy authentication failed")}
	}
	if response.StatusCode < 200 || response.StatusCode >= 400 {
		return ProbeResult{}, &ProbeError{Stage: "target", Err: fmt.Errorf("upstream HTTP %d", response.StatusCode)}
	}
	return ProbeResult{
		Latency:  time.Since(started),
		ViaProxy: resolved.Proxy != nil,
		Route:    resolved.Route,
	}, nil
}

func checkProxyReachable(ctx context.Context, proxyURL *url.URL) error {
	host := proxyURL.Hostname()
	if host == "" {
		return errors.New("proxy host is empty")
	}
	port := proxyURL.Port()
	if port == "" {
		if strings.EqualFold(proxyURL.Scheme, "https") {
			port = "443"
		} else {
			port = "80"
		}
	}
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(host, port))
	if err != nil {
		return err
	}
	defer conn.Close()
	if !strings.EqualFold(proxyURL.Scheme, "https") {
		return nil
	}
	tlsConn := tls.Client(conn, &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
	if err := tlsConn.HandshakeContext(ctx); err != nil {
		return err
	}
	return tlsConn.Close()
}

func isProxyTunnelError(err error) bool {
	if err == nil {
		return false
	}
	text := strings.ToLower(err.Error())
	return strings.Contains(text, "proxyconnect") ||
		strings.Contains(text, "proxy authentication") ||
		strings.Contains(text, "status code 407")
}

func isGitHubHost(host string) bool {
	return host == "github.com" ||
		strings.HasSuffix(host, ".github.com") ||
		host == "githubusercontent.com" ||
		strings.HasSuffix(host, ".githubusercontent.com")
}

func ValidateURL(raw string) (string, error) {
	text := strings.TrimSpace(raw)
	if text == "" {
		return "", nil
	}
	parsed, err := url.Parse(text)
	if err != nil {
		return "", errors.New("必须是有效的 http(s) 地址")
	}
	if !strings.EqualFold(parsed.Scheme, "http") && !strings.EqualFold(parsed.Scheme, "https") {
		return "", errors.New("只支持 http:// 或 https:// 代理")
	}
	if parsed.Hostname() == "" {
		return "", errors.New("缺少代理服务器地址")
	}
	if parsed.User != nil {
		return "", errors.New("用户名和密码请填写到独立字段")
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return "", errors.New("代理地址不能包含路径")
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", errors.New("代理地址不能包含查询参数或片段")
	}
	return text, nil
}

func ValidateBypass(raw string) error {
	for _, item := range splitBypassEntries(raw) {
		entry := strings.TrimSpace(item)
		if entry == "" || entry == "*" {
			continue
		}
		if strings.Contains(entry, "://") || strings.ContainsAny(entry, "/?#@") {
			if _, _, err := net.ParseCIDR(entry); err == nil {
				continue
			}
			return fmt.Errorf("%s 请填写主机名、IP 或 CIDR", entry)
		}
		host := entry
		if strings.Contains(host, ":") {
			if _, _, err := net.ParseCIDR(host); err != nil {
				return fmt.Errorf("%s 不支持端口；请填写主机名、IP 或 CIDR", entry)
			}
		}
		if net.ParseIP(host) == nil {
			host = strings.TrimPrefix(strings.TrimPrefix(host, "*."), ".")
			if host == "" || strings.ContainsAny(host, " :") || !validHostname(host) {
				return fmt.Errorf("%s 不是有效的主机名、IP 或 CIDR", entry)
			}
		}
	}
	return nil
}

func validHostname(host string) bool {
	labels := strings.Split(strings.TrimSuffix(host, "."), ".")
	for _, label := range labels {
		if label == "" || len(label) > 63 || strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
			return false
		}
		for _, char := range label {
			if (char < 'a' || char > 'z') && (char < '0' || char > '9') && char != '-' {
				return false
			}
		}
	}
	return true
}

func bypass(host, bypassList string) bool {
	host = normalizeHost(host)
	if host == "" {
		return true
	}
	for _, raw := range splitBypassEntries(bypassList) {
		entry := strings.ToLower(strings.TrimSpace(raw))
		if entry == "" {
			continue
		}
		if entry == "*" {
			return true
		}
		if _, network, err := net.ParseCIDR(entry); err == nil {
			if ip := net.ParseIP(host); ip != nil && network.Contains(ip) {
				return true
			}
			continue
		}
		if ip := net.ParseIP(entry); ip != nil {
			if parsed := net.ParseIP(host); parsed != nil && parsed.Equal(ip) {
				return true
			}
			continue
		}
		entry = strings.TrimPrefix(entry, "*.")
		entry = strings.TrimPrefix(entry, ".")
		entry = strings.TrimSuffix(entry, ".")
		if entry != "" && (host == entry || strings.HasSuffix(host, "."+entry)) {
			return true
		}
	}
	return false
}

func splitBypassEntries(raw string) []string {
	return strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || unicode.IsSpace(r)
	})
}

func isLocalOrPrivate(host string) bool {
	host = normalizeHost(host)
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return true
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified()
}

func normalizeHost(host string) string {
	return strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
}
