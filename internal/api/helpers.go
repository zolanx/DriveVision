package api

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/plugins"
)

func (s *Server) authenticate(w http.ResponseWriter, r *http.Request) bool {
	_, ok := s.requireSession(w, r)
	return ok
}

func (s *Server) authenticateMutation(w http.ResponseWriter, r *http.Request) bool {
	session, ok := s.requireSession(w, r)
	if !ok {
		return false
	}
	return s.requireCSRF(w, r, session)
}

func writeAppError(w http.ResponseWriter, err error) {
	var appErr *domain.AppError
	if errors.As(err, &appErr) {
		status := appErr.Status
		if status == 0 {
			status = http.StatusInternalServerError
		}
		writeJSON(w, status, map[string]any{
			"error": map[string]any{
				"code": appErr.Code, "message": appErr.Message, "details": appErr.Details,
			},
		})
		return
	}
	var hostErr *plugins.HostError
	if errors.As(err, &hostErr) {
		appErr := domain.NewError(hostErr.Code, hostErr.Message)
		writeJSON(w, appErr.Status, map[string]any{
			"error": map[string]any{
				"code": appErr.Code, "message": appErr.Message, "details": nil,
			},
		})
		return
	}
	writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "服务端暂时无法处理该请求。")
}

func queryInt(r *http.Request, key string, fallback int) int {
	value, err := strconv.Atoi(r.URL.Query().Get(key))
	if err != nil {
		return fallback
	}
	return value
}

func queryInt64(r *http.Request, key string) *int64 {
	value := r.URL.Query().Get(key)
	if value == "" {
		return nil
	}
	parsed, err := strconv.ParseInt(value, 10, 64)
	if err != nil {
		return nil
	}
	return &parsed
}

func pathInt64(r *http.Request, key string) (int64, error) {
	parsed, err := strconv.ParseInt(r.PathValue(key), 10, 64)
	if err != nil || parsed <= 0 {
		return 0, domain.NewError("VALIDATION_ERROR", "资源 ID 不合法。")
	}
	return parsed, nil
}

func boolParam(r *http.Request, key string) bool {
	value := r.URL.Query().Get(key)
	return value == "1" || value == "true" || value == "yes"
}
