package api

import (
	"net/http"

	"github.com/zolanx/drivevision/internal/domain"
)

func firstQuery(r *http.Request, keys ...string) string {
	for _, key := range keys {
		if value := r.URL.Query().Get(key); value != "" {
			return value
		}
	}
	return ""
}

func (s *Server) handleMediaLinkOptions(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	identity := domain.Identity{
		MetadataSource: firstQuery(r, "media_source", "metadataSource", "source"),
		MediaType:      firstQuery(r, "media_type", "mediaType"),
		ExternalID:     firstQuery(r, "media_id", "externalId"),
	}
	resolved, err := s.service.ResolveIdentity(identity)
	if err != nil {
		writeAppError(w, err)
		return
	}
	options, err := s.service.RematchOptions(r.Context(), resolved, r.URL.Query().Get("query"))
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, options)
}

func (s *Server) handleRematch(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input struct {
		MetadataSource      string                 `json:"metadataSource"`
		ExternalID          string                 `json:"externalId"`
		MediaType           string                 `json:"mediaType"`
		CanonicalExternalID string                 `json:"canonicalExternalId"`
		SeasonMappings      []domain.SeasonMapping `json:"seasonMappings"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	identity, err := s.service.ResolveIdentity(domain.Identity{
		MetadataSource: input.MetadataSource, ExternalID: input.ExternalID, MediaType: input.MediaType,
	})
	if err != nil {
		writeAppError(w, err)
		return
	}
	result, err := s.service.RematchIdentity(r.Context(), identity, input.CanonicalExternalID, input.SeasonMappings, session.Username)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleResolveConflict(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	var input map[string]any
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	result, err := s.service.ResolveLinkConflict(r.Context(), id, input, session.Username)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleListConflicts(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	items, err := s.service.ListLinkConflicts(r.Context(), queryInt(r, "limit", 50))
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, items)
}
