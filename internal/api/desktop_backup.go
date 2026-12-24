package api

import (
	"fmt"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/zolanx/drivevision/internal/backup"
)

func (s *Server) handleDesktopPickBackupDestination(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	if s.Desktop.PickBackupDestination == nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "当前环境不支持原生保存对话框。")
		return
	}
	path, err := s.Desktop.PickBackupDestination()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "PICK_DESTINATION_FAILED", "打开保存对话框失败。")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": path})
}

type desktopBackupRequest struct {
	Path     string `json:"path"`
	Password string `json:"password"`
}

func (s *Server) handleDesktopCreateBackup(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input desktopBackupRequest
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求内容无效。")
		return
	}
	destination := strings.TrimSpace(input.Path)
	if destination == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请选择备份保存位置。")
		return
	}
	if !filepath.IsAbs(destination) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "备份保存位置必须是绝对路径。")
		return
	}
	if len([]rune(input.Password)) < backup.MinPasswordLen {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			fmt.Sprintf("备份密码至少需要 %d 个字符。", backup.MinPasswordLen))
		return
	}
	if s.store.IsPostgres() {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "加密备份仅支持桌面端 SQLite 数据目录。")
		return
	}
	if !s.Desktop.backupMu.TryLock() {
		writeError(w, http.StatusConflict, "BACKUP_IN_PROGRESS", "已有备份任务正在进行。")
		return
	}
	defer s.Desktop.backupMu.Unlock()
	sqlDB, err := s.store.DB.DB()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "BACKUP_FAILED", "生成备份失败：无法读取数据库连接。")
		return
	}
	result, err := backup.Create(r.Context(), sqlDB, backup.Options{
		DataDir:       s.cfg.DataDir,
		SQLitePath:    s.cfg.SQLitePath,
		SecretKeyPath: s.cfg.SecretKeyPath,
		AvatarDir:     s.cfg.AvatarDir,
		PluginDir:     s.cfg.PluginDir,
		Destination:   destination,
		Password:      input.Password,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "BACKUP_FAILED", "生成备份失败："+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"path":      result.Path,
		"size":      result.Size,
		"createdAt": result.CreatedAt,
	})
}
