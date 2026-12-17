package netproxy

import (
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
)

type Config struct {
	HTTP    string
	HTTPS   string
	NoProxy string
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
	if bypass(request.URL.Hostname(), cfg.NoProxy) {
		return nil, nil
	}
	raw := cfg.HTTPS
	if strings.EqualFold(request.URL.Scheme, "http") {
		raw = cfg.HTTP
	}
	if strings.TrimSpace(raw) == "" {
		raw = cfg.HTTP
	}
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	raw = strings.TrimSpace(raw)
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	return url.Parse(raw)
}

func InstallDefaultTransport() {
	base, ok := http.DefaultTransport.(*http.Transport)
	var transport *http.Transport
	if ok {
		transport = base.Clone()
	} else {
		transport = &http.Transport{}
	}
	if transport.Proxy == nil {
		transport.Proxy = http.ProxyFromEnvironment
	}
	transport.Proxy = Proxy
	http.DefaultTransport = transport
}

func bypass(host, noProxy string) bool {
	host = strings.ToLower(strings.TrimSpace(host))
	if host == "" {
		return false
	}
	for _, raw := range strings.Split(noProxy, ",") {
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
		entry = strings.TrimPrefix(entry, ".")
		if host == entry || strings.HasSuffix(host, "."+entry) {
			return true
		}
	}
	return false
}
