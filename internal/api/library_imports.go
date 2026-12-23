package api

import (
	"net/http"

	"github.com/zolanx/drivevision/internal/domain"
)

func (s *Server) handleListLibraryImportFolders(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	accountID := queryInt64(r, "accountId")
	if accountID == nil || *accountID <= 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请选择网盘账号。")
		return
	}
	view, err := s.service.BrowseLibraryImportFolders(
		r.Context(), *accountID, r.URL.Query().Get("parentId"), r.URL.Query().Get("name"),
	)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleCreateLibraryImport(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input domain.CreateLibraryImportInput
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	view, err := s.service.CreateLibraryImport(r.Context(), input)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleGetLibraryImport(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	view, err := s.service.LibraryImport(r.Context(), id)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleRetryLibraryImport(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	view, err := s.service.RetryLibraryImport(r.Context(), id)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleMatchLibraryImportItem(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	importID, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	itemID, err := pathInt64(r, "itemId")
	if err != nil {
		writeAppError(w, err)
		return
	}
	var input domain.ManualMatchImportItemInput
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	view, err := s.service.ManualMatchLibraryImportItem(r.Context(), importID, itemID, input)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleIgnoreLibraryImportItem(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	importID, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	itemID, err := pathInt64(r, "itemId")
	if err != nil {
		writeAppError(w, err)
		return
	}
	view, err := s.service.IgnoreLibraryImportItem(r.Context(), importID, itemID)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}
