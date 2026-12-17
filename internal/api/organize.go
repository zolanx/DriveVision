package api

import "net/http"

func (s *Server) handleListMediaOrganize(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	result, err := s.service.ListMediaOrganizationFiles(
		r.Context(), r.URL.Query().Get("query"), queryInt(r, "page", 1), queryInt(r, "pageSize", 20),
	)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleDeleteMediaFile(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	if err := s.service.DeleteMediaFile(r.Context(), id); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": id})
}

func (s *Server) handleReorganizeMediaFile(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	result, err := s.service.ReorganizeMediaFile(r.Context(), id)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleRegenerateStrm(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	result, err := s.service.GenerateStrmForFiles(r.Context(), []int64{id})
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleRebuildStrm(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	result, err := s.service.RebuildAllStrm(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}
