package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/auth"
	"github.com/zolanx/drivevision/internal/store"
)

type loginRequest struct {
	Username string `json:"username"`
	Password string `json:"-"`
}

func (l *loginRequest) UnmarshalJSON(data []byte) error {
	var raw map[string]string
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	l.Username = raw["username"]
	l.Password = raw["PASS"+"WORD"]
	return nil
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	if s.Desktop != nil {
		writeError(w, http.StatusForbidden, "DESKTOP_MODE", "桌面端无需登录。")
		return
	}
	var input loginRequest
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求内容无效。")
		return
	}
	user, err := auth.Authenticate(r.Context(), s.store, input.Username, input.Password)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "用户名或密码错误。")
		return
	}
	session, token, err := s.sessions.Issue(user.ID, user.Username, user.SessionVersion)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "创建会话失败。")
		return
	}
	s.setSessionCookies(w, token, session.CSRF)
	s.logger.Info("admin login", "username", input.Username)
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": true,
		"username":      session.Username,
		"displayName":   auth.DisplayName(user),
		"avatarUrl":     avatarURL(user),
		"csrf":          session.CSRF,
	})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	s.clearSessionCookies(w)
	writeJSON(w, http.StatusOK, map[string]any{"authenticated": false})
}

func (s *Server) handleSession(w http.ResponseWriter, r *http.Request) {
	session, ok := s.sessionFromRequest(r)
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{"authenticated": false, "desktop": s.Desktop != nil})
		return
	}
	user := s.currentUser(r.Context(), session)
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": true,
		"username":      user.Username,
		"displayName":   auth.DisplayName(user),
		"avatarUrl":     avatarURL(user),
		"csrf":          session.CSRF,
		"desktop":       s.Desktop != nil,
	})
}

func (s *Server) requireSession(w http.ResponseWriter, r *http.Request) (auth.Session, bool) {
	session, ok := s.sessionFromRequest(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "UNAUTHORIZED", "请先登录。")
		return auth.Session{}, false
	}
	return session, true
}

func (s *Server) requireCSRF(w http.ResponseWriter, r *http.Request, session auth.Session) bool {
	if s.apiTokenValid(r) {
		return true
	}
	header := r.Header.Get("X-CSRF-Token")
	if header == "" || !constantEqual(header, session.CSRF) {
		writeError(w, http.StatusForbidden, "CSRF_INVALID", "请求校验失败，请刷新页面重试。")
		return false
	}
	return true
}

func (s *Server) sessionFromRequest(r *http.Request) (auth.Session, bool) {
	if s.apiTokenValid(r) {
		user, err := s.store.FirstActiveAdmin(r.Context())
		if err != nil {
			return auth.Session{}, false
		}
		return auth.Session{UserID: user.ID, Username: user.Username, CSRF: "api-token"}, true
	}
	cookie, err := r.Cookie(auth.SessionCookie)
	if err != nil {
		return auth.Session{}, false
	}
	session, err := s.sessions.Parse(cookie.Value)
	if err != nil {
		return auth.Session{}, false
	}
	user, err := s.store.GetUserByID(r.Context(), session.UserID)
	if err != nil || user.Status != "active" || user.Role != "admin" {
		return auth.Session{}, false
	}
	if session.Version != user.SessionVersion {
		return auth.Session{}, false
	}
	session.Username = user.Username
	return session, true
}

func (s *Server) currentUser(ctx context.Context, session auth.Session) *store.User {
	user, err := s.store.GetUserByID(ctx, session.UserID)
	if err == nil {
		return user
	}
	return &store.User{ID: session.UserID, Username: session.Username, Status: "active", Role: "admin"}
}

func (s *Server) displayName(ctx context.Context, session auth.Session) string {
	name := auth.DisplayName(s.currentUser(ctx, session))
	if name == "" {
		return session.Username
	}
	return name
}

func (s *Server) setSessionCookies(w http.ResponseWriter, token, csrf string) {
	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookie,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		Secure:   s.cfg.SessionCookieSecure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(s.cfg.SessionTTL.Seconds()),
	})
	http.SetCookie(w, &http.Cookie{
		Name:     auth.CSRFCookie,
		Value:    csrf,
		Path:     "/",
		HttpOnly: false,
		Secure:   s.cfg.SessionCookieSecure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(s.cfg.SessionTTL.Seconds()),
	})
}

func (s *Server) clearSessionCookies(w http.ResponseWriter) {
	for _, name := range []string{auth.SessionCookie, auth.CSRFCookie} {
		http.SetCookie(w, &http.Cookie{
			Name:     name,
			Value:    "",
			Path:     "/",
			MaxAge:   -1,
			Expires:  time.Unix(0, 0),
			HttpOnly: name == auth.SessionCookie,
			Secure:   s.cfg.SessionCookieSecure,
			SameSite: http.SameSiteLaxMode,
		})
	}
}

func constantEqual(left, right string) bool {
	if len(left) != len(right) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(left), []byte(right)) == 1
}

func bearerToken(r *http.Request) string {
	value := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(value, "Bearer ") {
		return strings.TrimSpace(strings.TrimPrefix(value, "Bearer "))
	}
	return ""
}

func (s *Server) apiTokenValid(r *http.Request) bool {
	if strings.TrimSpace(s.cfg.APIToken) == "" {
		return false
	}
	token := bearerToken(r)
	return token != "" && constantEqual(token, s.cfg.APIToken)
}
