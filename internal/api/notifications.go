package api

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/zolanx/drivevision/internal/domain"
)

func (s *Server) handleListNotifications(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	severity := strings.TrimSpace(r.URL.Query().Get("severity"))
	if severity != "" && severity != "info" && severity != "warning" && severity != "error" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "通知级别不合法。")
		return
	}
	result, err := s.service.ListNotifications(r.Context(), domain.NotificationListQuery{
		Limit:      queryInt(r, "limit", 30),
		Cursor:     queryInt64(r, "cursor"),
		UnreadOnly: boolParam(r, "unread"),
		Severity:   severity,
	})
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleUnreadNotificationCount(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	count, err := s.service.UnreadNotificationCount(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"count": count})
}

func (s *Server) handleMarkNotificationsRead(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		IDs []int64 `json:"ids"`
		All bool    `json:"all"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	if !input.All && len(input.IDs) == 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请提供通知 ID 或全部已读标记。")
		return
	}
	if err := s.service.MarkNotificationsRead(r.Context(), input.IDs, input.All); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDeleteNotifications(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	rawIDs := strings.TrimSpace(r.URL.Query().Get("ids"))
	var ids []int64
	for _, value := range strings.Split(rawIDs, ",") {
		if value == "" {
			continue
		}
		if id, err := strconv.ParseInt(value, 10, 64); err == nil && id > 0 {
			ids = append(ids, id)
		}
	}
	if rawIDs != "" && len(ids) == 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "通知 ID 不合法。")
		return
	}
	deleted, err := s.service.DeleteNotifications(r.Context(), ids)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": deleted})
}
