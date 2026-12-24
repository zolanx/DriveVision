package api

import (
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/backup"
)

func (s *Server) handleDesktopPickRestoreFile(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	if s.Desktop.PickRestoreFile == nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "当前环境不支持原生文件选择器。")
		return
	}
	path, err := s.Desktop.PickRestoreFile()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "PICK_FILE_FAILED", "打开文件选择器失败。")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": path})
}

type desktopRestoreRequest struct {
	Path     string `json:"path"`
	Password string `json:"password"`
}

func (s *Server) handleDesktopRestore(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input desktopRestoreRequest
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求内容无效。")
		return
	}
	source := strings.TrimSpace(input.Path)
	if source == "" || !filepath.IsAbs(source) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请选择有效的备份文件。")
		return
	}
	if !strings.EqualFold(filepath.Ext(source), backup.BackupExtension) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请选择 .dvbackup 备份文件。")
		return
	}
	if len([]rune(input.Password)) < backup.MinPasswordLen {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请输入正确的备份密码。")
		return
	}
	if s.Desktop.ApplyRestore == nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "当前环境不支持恢复备份。")
		return
	}
	if s.store.IsPostgres() {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "恢复仅支持桌面端 SQLite 数据目录。")
		return
	}
	if !s.Desktop.backupMu.TryLock() {
		writeError(w, http.StatusConflict, "RESTORE_IN_PROGRESS", "已有备份或恢复任务正在进行。")
		return
	}
	locked := true
	defer func() {
		if locked {
			s.Desktop.backupMu.Unlock()
		}
	}()
	staged, err := backup.Stage(r.Context(), source, input.Password, filepath.Join(s.cfg.DataDir, "backups"))
	if err != nil {
		status, message := restoreStageError(err)
		writeError(w, status, "RESTORE_INVALID", message)
		return
	}
	apply := s.Desktop.ApplyRestore
	locked = false
	go func() {
		defer s.Desktop.backupMu.Unlock()
		time.Sleep(150 * time.Millisecond)
		apply(staged.Dir)
	}()
	writeJSON(w, http.StatusAccepted, map[string]any{"ok": true, "status": "restoring"})
}

func restoreStageError(err error) (int, string) {
	switch {
	case errors.Is(err, backup.ErrInvalidPassword):
		return http.StatusBadRequest, "备份密码错误或备份文件已损坏。"
	case errors.Is(err, backup.ErrUnsupportedVersion):
		return http.StatusBadRequest, "不支持的备份文件版本。"
	case errors.Is(err, backup.ErrNotBackup):
		return http.StatusBadRequest, "不是盘影加密备份文件。"
	case errors.Is(err, backup.ErrCorrupt):
		return http.StatusBadRequest, "备份文件已损坏。"
	default:
		return http.StatusBadRequest, "无法恢复：" + err.Error()
	}
}
