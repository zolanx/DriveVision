package api

import (
	"net/http"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

type logEntry struct {
	ID         int64     `json:"id"`
	Source     string    `json:"source"`
	EntityType string    `json:"entityType"`
	EntityID   string    `json:"entityId"`
	Action     string    `json:"action"`
	Actor      string    `json:"actor"`
	Detail     string    `json:"detail"`
	CreatedAt  time.Time `json:"createdAt"`
}

func (s *Server) handleLogs(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	limit := queryInt(r, "limit", 100)
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	var audits []store.AuditLog
	if err := s.store.DB.WithContext(r.Context()).Order("created_at desc").Limit(limit).Find(&audits).Error; err != nil {
		writeAppError(w, err)
		return
	}
	var pluginAudits []store.PluginAudit
	_ = s.store.DB.WithContext(r.Context()).Order("created_at desc").Limit(limit).Find(&pluginAudits).Error
	entries := make([]logEntry, 0, len(audits)+len(pluginAudits))
	for _, row := range audits {
		entries = append(entries, logEntry{
			ID: row.ID, Source: "system", EntityType: row.EntityType, EntityID: row.EntityID,
			Action: row.Action, Actor: row.Actor, Detail: row.Detail, CreatedAt: row.CreatedAt,
		})
	}
	for _, row := range pluginAudits {
		entries = append(entries, logEntry{
			ID: row.ID, Source: "plugin", EntityType: "plugin", EntityID: row.PluginID,
			Action: row.Action, Actor: row.Actor, Detail: row.Detail, CreatedAt: row.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, entries)
}
