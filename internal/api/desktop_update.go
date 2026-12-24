package api

import (
	"net/http"

	"github.com/zolanx/drivevision/internal/update"
	"github.com/zolanx/drivevision/internal/version"
)

func (s *Server) handleDesktopCheckUpdate(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var result update.Result
	var err error
	if s.Desktop.CheckUpdate != nil {
		result, err = s.Desktop.CheckUpdate(r.Context())
	} else {
		result, err = update.Check(r.Context(), nil, version.Version)
	}
	if err != nil {
		writeError(w, http.StatusBadGateway, "UPDATE_CHECK_FAILED", "检查更新失败，请稍后重试。")
		return
	}
	writeJSON(w, http.StatusOK, result)
}
