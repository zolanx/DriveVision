package api

import (
	"net/http"
	"strings"

	"github.com/zolanx/drivevision/internal/domain"
)

func libraryIdentity(r *http.Request) domain.Identity {
	return domain.Identity{
		MetadataSource: strings.TrimSpace(r.URL.Query().Get("source")),
		MediaType:      r.PathValue("mediaType"),
		ExternalID:     r.PathValue("externalId"),
	}
}

func (s *Server) handleListLibrary(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	items, err := s.service.ListLibrary(r.Context(), r.URL.Query().Get("query"), queryInt(r, "limit", 200))
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleLibraryItem(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	item, err := s.service.LibraryItem(r.Context(), libraryIdentity(r))
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (s *Server) handleDeleteLibraryItem(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	if err := s.service.DeleteLibraryItem(r.Context(), libraryIdentity(r)); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (s *Server) handleLibraryStep(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	step := ""
	for _, candidate := range []string{"scan", "cleanup", "dedupe", "rename"} {
		if strings.HasSuffix(strings.TrimRight(r.URL.Path, "/"), "/"+candidate) {
			step = candidate
			break
		}
	}
	if step == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "未知整理步骤。")
		return
	}
	task, err := s.service.RunMediaStep(r.Context(), libraryIdentity(r), step)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, task)
}

func (s *Server) handleWorkOrganize(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		Steps []string `json:"steps"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	task, err := s.service.RunWorkOrganize(r.Context(), libraryIdentity(r), input.Steps)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, task)
}
