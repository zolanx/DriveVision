package api

import "net/http"

func (s *Server) handleListTasks(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	result, err := s.service.ListTasks(
		r.Context(), r.URL.Query().Get("kind"), r.URL.Query().Get("status"),
		queryInt(r, "page", 1), queryInt(r, "pageSize", 20),
	)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleGetTask(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	detail, err := s.service.GetTask(r.Context(), r.PathValue("kind"), id)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleStopTask(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	result, err := s.service.CancelTask(r.Context(), r.PathValue("kind"), id)
	if err != nil {
		writeAppError(w, err)
		return
	}
	if r.PathValue("kind") == "inspection" && boolParam(r, "cancelOffline") {
		if cancelErr := s.service.CancelRelatedOffline(r.Context(), id, nil); cancelErr != nil {
			writeAppError(w, cancelErr)
			return
		}
	}
	writeJSON(w, http.StatusOK, result)
}
