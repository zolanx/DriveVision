package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/applog"
)

func (s *Server) logQuery(r *http.Request) (applog.Query, error) {
	values := r.URL.Query()
	query := applog.Query{
		TaskType: strings.TrimSpace(values.Get("taskType")),
		TaskID:   int64(queryInt(r, "taskId", 0)),
		Scope:    strings.TrimSpace(values.Get("scope")),
		Keyword:  strings.TrimSpace(values.Get("q")),
		Limit:    queryInt(r, "limit", applog.MaxEntries),
	}
	if levelText := strings.TrimSpace(values.Get("level")); levelText != "" {
		level, ok := applog.ParseLevel(levelText)
		if !ok {
			return query, fmt.Errorf("invalid log level")
		}
		query.Level = level
	}
	if query.TaskType != "" || query.TaskID > 0 {
		if !applog.ValidTaskKind(query.TaskType) || query.TaskID <= 0 {
			return query, fmt.Errorf("invalid task reference")
		}
	}
	return query, nil
}

func (s *Server) handleLogs(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	query, err := s.logQuery(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "日志查询参数不合法。")
		return
	}
	if s.logs == nil {
		writeJSON(w, http.StatusOK, applog.Snapshot{Entries: []applog.Entry{}, Scopes: []applog.ScopeCount{}, Cursor: "0"})
		return
	}
	snapshot, err := s.logs.Snapshot(query)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, snapshot)
}

func (s *Server) handleLogStream(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	query, err := s.logQuery(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "日志查询参数不合法。")
		return
	}
	if s.logs == nil {
		writeError(w, http.StatusServiceUnavailable, "INTERNAL_ERROR", "日志系统不可用。")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "当前服务不支持流式日志。")
		return
	}
	controller := http.NewResponseController(w)
	_ = controller.SetWriteDeadline(time.Time{})
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(": connected\n\n"))
	flusher.Flush()

	writeBatch := func(entries []applog.Entry, cursor string) error {
		payload, err := json.Marshal(map[string]any{"entries": entries, "cursor": cursor})
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(w, "data: %s\n\n", payload); err != nil {
			return err
		}
		flusher.Flush()
		return nil
	}
	heartbeat := func() error {
		if _, err := w.Write([]byte(": heartbeat\n\n")); err != nil {
			return err
		}
		flusher.Flush()
		return nil
	}
	_ = s.logs.Follow(r.Context(), query, r.URL.Query().Get("cursor"), writeBatch, heartbeat)
}
