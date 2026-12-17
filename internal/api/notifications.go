package api

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/zolanx/drivevision/internal/store"
)

func (s *Server) handleListNotifications(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	items, err := s.service.ListNotifications(
		r.Context(), queryInt(r, "limit", 50), queryInt(r, "offset", 0), boolParam(r, "unread"),
	)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, items)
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
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	if err := s.service.MarkNotificationsRead(r.Context(), input.IDs); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDeleteNotifications(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var ids []int64
	for _, value := range strings.Split(r.URL.Query().Get("ids"), ",") {
		if value == "" {
			continue
		}
		if id, err := strconv.ParseInt(value, 10, 64); err == nil && id > 0 {
			ids = append(ids, id)
		}
	}
	query := s.store.DB.WithContext(r.Context())
	if len(ids) > 0 {
		query = query.Where("id IN ?", ids)
	}
	if err := query.Delete(&store.Notification{}).Error; err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
