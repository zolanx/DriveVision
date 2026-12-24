package api

import (
	"context"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/zolanx/drivevision/internal/desktop"
	"github.com/zolanx/drivevision/internal/diagnostics"
)

func (s *Server) handleDesktopPickDiagnosticsDestination(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	if s.Desktop.PickDiagnosticDestination == nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "当前环境不支持原生保存对话框。")
		return
	}
	path, err := s.Desktop.PickDiagnosticDestination()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "PICK_DESTINATION_FAILED", "打开保存对话框失败。")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": path})
}

type desktopDiagnosticsRequest struct {
	Path string `json:"path"`
}

func (s *Server) handleDesktopExportDiagnostics(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input desktopDiagnosticsRequest
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求内容无效。")
		return
	}
	destination := strings.TrimSpace(input.Path)
	if destination == "" || !filepath.IsAbs(destination) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请选择有效的诊断包保存位置。")
		return
	}
	sensitive := []string{
		s.cfg.APIToken,
		s.cfg.CredentialEncryptionKey,
		s.cfg.BootstrapAdminPassword,
		s.cfg.LegacyCredentialEncryptionKey,
		s.cfg.DatabaseURL,
	}
	if s.Desktop.DiagnosticSecrets != nil {
		sensitive = append(sensitive, s.Desktop.DiagnosticSecrets()...)
	}
	logDir := s.cfg.LogDir
	if strings.TrimSpace(logDir) == "" {
		logDir = filepath.Join(s.cfg.DataDir, "logs")
	}
	result, err := diagnostics.Create(r.Context(), diagnostics.Options{
		Destination: destination,
		LogDir:      logDir,
		Summary:     s.diagnosticsSummary(r.Context()),
		Sensitive:   sensitive,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "DIAGNOSTICS_FAILED", "导出诊断包失败。")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"path":      result.Path,
		"size":      result.Size,
		"createdAt": result.CreatedAt,
	})
}

func (s *Server) diagnosticsSummary(ctx context.Context) map[string]any {
	counts := map[string]int64{}
	for _, table := range []string{
		"cloud_account", "media_item", "subscription", "plugin_installation",
		"notification", "notification_channel", "inspection_run", "library_import",
	} {
		var count int64
		if err := s.store.DB.WithContext(ctx).Table(table).Count(&count).Error; err == nil {
			counts[table] = count
		}
	}
	summary := map[string]any{
		"desktop":         s.Desktop != nil,
		"databaseDialect": s.store.Dialect,
		"counts":          counts,
	}
	if settings, err := s.service.GetSettings(ctx); err == nil {
		summary["settings"] = map[string]any{
			"timeZone":              settings.TimeZoneName,
			"strmEnabled":           settings.StrmEnabled,
			"inspectionConcurrency": settings.InspectionConcurrency,
			"inspectionTimeCount":   len(settings.InspectionTimes),
		}
	}
	var plugins []struct {
		PluginID string
		Version  string
		Enabled  bool
		Status   string
	}
	if err := s.store.DB.WithContext(ctx).
		Table("plugin_installation").
		Select("plugin_id, version, enabled, status").
		Scan(&plugins).Error; err == nil {
		items := make([]map[string]any, 0, len(plugins))
		for _, plugin := range plugins {
			items = append(items, map[string]any{
				"id": plugin.PluginID, "version": plugin.Version,
				"enabled": plugin.Enabled, "status": plugin.Status,
			})
		}
		summary["plugins"] = items
	}
	if s.Desktop != nil {
		if port, err := desktop.PortFromAddr(s.cfg.Addr); err == nil {
			summary["port"] = port
		}
	}
	return summary
}
