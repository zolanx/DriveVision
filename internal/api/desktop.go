package api

import (
	"context"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"

	"github.com/zolanx/drivevision/internal/desktop"
	"github.com/zolanx/drivevision/internal/update"
)

// BootstrapRedeemer validates and consumes a one-time desktop bootstrap code.
type BootstrapRedeemer interface {
	Redeem(code string) bool
}

// DesktopMode enables the Windows desktop security boundary on a Server.
type DesktopMode struct {
	Bootstrap       BootstrapRedeemer
	OpenDataDir     func(path string) error
	OpenURL         func(rawURL string) error
	OnPortChanged   func(port int)
	AutostartStatus func() (bool, error)
	SetAutostart    func(enabled bool) error
	PickFolder      func() (string, error)

	NotificationPrefs         func() (desktop.NotificationPrefs, error)
	SetNotificationPrefs      func(prefs desktop.NotificationPrefs) error
	ForegroundNotifications   func(after int64) ([]desktop.ForegroundNotification, int64)
	PickBackupDestination     func() (string, error)
	PickRestoreFile           func() (string, error)
	ApplyRestore              func(stagedDir string)
	PickDiagnosticDestination func() (string, error)
	DiagnosticSecrets         func() []string
	CheckUpdate               func(ctx context.Context) (update.Result, error)

	backupMu sync.Mutex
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
	http.Redirect(w, r, desktop.SafeLocalPath(r.URL.Query().Get("next"), "/"), http.StatusFound)
}

func (s *Server) handleDesktopInfo(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireSession(w, r); !ok {
		return
	}
	port, _ := desktop.PortFromAddr(s.cfg.Addr)
	dismissed := false
	if cfg, err := desktop.LoadConfig(s.cfg.DataDir); err == nil {
		dismissed = cfg.ChecklistDismissed
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"dataDir":            s.cfg.DataDir,
		"port":               port,
		"appBaseUrl":         desktop.BaseURL(port),
		"checklistDismissed": dismissed,
	})
}

type desktopSetPortRequest struct {
	Port int `json:"port"`
}

func (s *Server) handleDesktopSetPort(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input desktopSetPortRequest
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求内容无效。")
		return
	}
	if err := desktop.ValidatePort(input.Port); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error())
		return
	}
	current, _ := desktop.PortFromAddr(s.cfg.Addr)
	if input.Port == current {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "端口未变化。")
		return
	}
	if !desktop.PortAvailable(input.Port) {
		writeError(w, http.StatusConflict, "PORT_IN_USE", "端口已被占用，请更换端口。")
		return
	}
	if err := desktop.SavePort(s.cfg.DataDir, input.Port); err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "保存端口失败。")
		return
	}
	baseURL := desktop.BaseURL(input.Port)
	summary, err := s.service.UpdateAppBaseURL(r.Context(), baseURL)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "更新 STRM 失败。")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"port":       input.Port,
		"appBaseUrl": baseURL,
		"strm":       summary,
	})
	if s.Desktop.OnPortChanged != nil {
		go s.Desktop.OnPortChanged(input.Port)
	}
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

func (s *Server) handleDesktopAutostart(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireSession(w, r); !ok {
		return
	}
	enabled := false
	if s.Desktop.AutostartStatus != nil {
		value, err := s.Desktop.AutostartStatus()
		if err != nil {
			writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取开机自启状态失败。")
			return
		}
		enabled = value
	}
	writeJSON(w, http.StatusOK, map[string]any{"enabled": enabled})
}

type desktopAutostartRequest struct {
	Enabled bool `json:"enabled"`
}

func (s *Server) handleDesktopSetAutostart(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input desktopAutostartRequest
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求内容无效。")
		return
	}
	if s.Desktop.SetAutostart == nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "当前环境不支持开机自启。")
		return
	}
	if err := s.Desktop.SetAutostart(input.Enabled); err != nil {
		writeError(w, http.StatusInternalServerError, "AUTOSTART_FAILED", "设置开机自启失败："+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "enabled": input.Enabled})
}

func (s *Server) handleDesktopPickFolder(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	if s.Desktop.PickFolder == nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "当前环境不支持原生文件夹选择器。")
		return
	}
	path, err := s.Desktop.PickFolder()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "PICK_FOLDER_FAILED", "打开文件夹选择器失败。")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": path})
}

func (s *Server) handleDesktopDismissChecklist(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	if err := desktop.MarkChecklistDismissed(s.cfg.DataDir); err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "保存首次设置清单状态失败。")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDesktopNotificationPrefs(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireSession(w, r); !ok {
		return
	}
	prefs := desktop.DefaultNotificationPrefs()
	if s.Desktop.NotificationPrefs != nil {
		value, err := s.Desktop.NotificationPrefs()
		if err != nil {
			writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取桌面通知设置失败。")
			return
		}
		prefs = value
	}
	writeJSON(w, http.StatusOK, prefs)
}

func (s *Server) handleDesktopSetNotificationPrefs(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input desktop.NotificationPrefs
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求内容无效。")
		return
	}
	if s.Desktop.SetNotificationPrefs == nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "当前环境不支持桌面通知设置。")
		return
	}
	if err := s.Desktop.SetNotificationPrefs(input); err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "保存桌面通知设置失败。")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "preferences": input})
}

func (s *Server) handleDesktopForegroundNotifications(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireSession(w, r); !ok {
		return
	}
	after := int64(-1)
	if value := queryInt64(r, "after"); value != nil {
		after = *value
	}
	items := []desktop.ForegroundNotification{}
	var cursor int64
	if s.Desktop.ForegroundNotifications != nil {
		notifications, current := s.Desktop.ForegroundNotifications(after)
		if notifications != nil {
			items = notifications
		}
		cursor = current
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "cursor": cursor})
}
