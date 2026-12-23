package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/plugins"
	"github.com/zolanx/drivevision/internal/store"
)

func (s *Server) handleListPlugins(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireSession(w, r); !ok {
		return
	}
	rows, err := s.plugins.List(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取插件失败。")
		return
	}
	views := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		views = append(views, s.pluginView(row))
	}
	writeJSON(w, http.StatusOK, map[string]any{"plugins": views})
}

func (s *Server) handleInstallPlugin(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请上传插件 zip 包。")
		return
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请上传插件 zip 包。")
		return
	}
	defer file.Close()
	row, err := s.plugins.Install(r.Context(), file, header.Size, "upload")
	if err != nil {
		writeError(w, http.StatusBadRequest, "PLUGIN_INSTALL_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, s.pluginView(*row))
}

func (s *Server) handleEnablePlugin(w http.ResponseWriter, r *http.Request) {
	s.changePluginEnabled(w, r, true)
}

func (s *Server) handleDisablePlugin(w http.ResponseWriter, r *http.Request) {
	s.changePluginEnabled(w, r, false)
}

func (s *Server) changePluginEnabled(w http.ResponseWriter, r *http.Request, enabled bool) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	pluginID := r.PathValue("id")
	if err := s.plugins.SetEnabled(r.Context(), pluginID, enabled); err != nil {
		writeError(w, http.StatusBadRequest, "PLUGIN_STATE_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": pluginID, "enabled": enabled})
}

func (s *Server) handleUninstallPlugin(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	purge := r.URL.Query().Get("purge") == "true"
	pluginID := r.PathValue("id")
	if err := s.plugins.Uninstall(r.Context(), pluginID, purge); err != nil {
		writeError(w, http.StatusBadRequest, "PLUGIN_UNINSTALL_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": pluginID, "uninstalled": true})
}

func (s *Server) handleRunPlugin(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	ctx, cancel := contextWithTimeout(r, 2*time.Minute)
	defer cancel()
	pluginID := r.PathValue("id")
	result, err := s.plugins.Run(ctx, pluginID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "PLUGIN_RUN_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": pluginID, "result": result})
}

func (s *Server) pluginView(row store.PluginInstallation) map[string]any {
	var manifest plugins.Manifest
	_ = json.Unmarshal([]byte(row.Manifest), &manifest)
	homepage := manifest.Homepage
	if homepage == "" && strings.HasPrefix(row.Source, "https://") {
		homepage = row.Source
	}
	view := map[string]any{
		"id":             row.PluginID,
		"enabled":        row.Enabled,
		"status":         row.Status,
		"version":        row.Version,
		"source":         row.Source,
		"installedAt":    row.InstalledAt,
		"manifest":       manifest,
		"configured":     s.plugins.Configured(row, manifest),
		"homepage":       homepage,
		"hasReadme":      plugins.HasReadme(row),
		"lastRunAt":      row.LastRunAt,
		"lastRunStatus":  row.LastRunStatus,
		"lastRunMessage": row.LastRunMessage,
	}
	return view
}
