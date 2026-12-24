package api

import (
	"net"
	"net/http"
	"net/url"
	"strings"
)

// BootstrapRedeemer validates and consumes a one-time desktop bootstrap code.
type BootstrapRedeemer interface {
	Redeem(code string) bool
}

// DesktopMode enables the Windows desktop security boundary on a Server.
type DesktopMode struct {
	Bootstrap   BootstrapRedeemer
	OpenDataDir func(path string) error
	OpenURL     func(rawURL string) error
}

func (s *Server) desktopGuard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		allowed := desktopAllowedHosts(s.cfg.Addr)
		if !allowed[strings.ToLower(strings.TrimSpace(r.Host))] {
			writeError(w, http.StatusForbidden, "DESKTOP_FORBIDDEN", "仅允许本机访问。")
			return
		}
		if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
			parsed, err := url.Parse(origin)
			if err != nil || parsed.Scheme != "http" || !allowed[strings.ToLower(parsed.Host)] {
				writeError(w, http.StatusForbidden, "DESKTOP_FORBIDDEN", "仅允许本机访问。")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func desktopAllowedHosts(addr string) map[string]bool {
	hosts := map[string]bool{}
	_, port, err := net.SplitHostPort(addr)
	if err != nil || port == "" {
		return hosts
	}
	hosts[net.JoinHostPort("127.0.0.1", port)] = true
	hosts[net.JoinHostPort("localhost", port)] = true
	return hosts
}

func (s *Server) handleDesktopBootstrap(w http.ResponseWriter, r *http.Request) {
	if s.Desktop == nil || s.Desktop.Bootstrap == nil || !s.Desktop.Bootstrap.Redeem(r.URL.Query().Get("code")) {
		writeError(w, http.StatusUnauthorized, "BOOTSTRAP_INVALID", "引导已失效，请重新启动应用。")
		return
	}
	user, err := s.store.FirstActiveAdmin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "未找到可用的管理员。")
		return
	}
	session, token, err := s.sessions.Issue(user.ID, user.Username, user.SessionVersion)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "创建会话失败。")
		return
	}
	s.setSessionCookies(w, token, session.CSRF)
	http.Redirect(w, r, "/", http.StatusFound)
}

func (s *Server) handleDesktopInfo(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireSession(w, r); !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"dataDir": s.cfg.DataDir})
}

func (s *Server) handleDesktopOpenDataDir(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	open := s.Desktop.OpenDataDir
	if open == nil {
		open = openLocalPath
	}
	if err := open(s.cfg.DataDir); err != nil {
		writeError(w, http.StatusInternalServerError, "DESKTOP_OPEN_FAILED", "无法打开数据目录。")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type desktopOpenURLRequest struct {
	URL string `json:"url"`
}

func (s *Server) handleDesktopOpenURL(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input desktopOpenURLRequest
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求内容无效。")
		return
	}
	parsed, err := url.Parse(strings.TrimSpace(input.URL))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "只允许打开 http 或 https 链接。")
		return
	}
	open := s.Desktop.OpenURL
	if open == nil {
		open = openExternalURL
	}
	if err := open(parsed.String()); err != nil {
		writeError(w, http.StatusInternalServerError, "DESKTOP_OPEN_FAILED", "无法打开链接。")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
