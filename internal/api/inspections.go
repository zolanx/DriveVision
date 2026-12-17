package api

import (
	"net/http"

	"github.com/zolanx/drivevision/internal/domain"
)

func (s *Server) handleListInspections(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	runs, err := s.service.ListInspectionRuns(r.Context(), queryInt(r, "limit", 20))
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, runs)
}

func (s *Server) handleTriggerInspection(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		Trigger string `json:"trigger"`
		Target  *struct {
			MetadataSource string `json:"metadataSource"`
			ExternalID     string `json:"externalId"`
			MediaType      string `json:"mediaType"`
		} `json:"target"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	if input.Trigger == "" {
		input.Trigger = "manual"
	}
	var target *domain.Identity
	if input.Target != nil {
		value, err := s.service.ResolveIdentity(domain.Identity{
			MetadataSource: input.Target.MetadataSource,
			ExternalID:     input.Target.ExternalID,
			MediaType:      input.Target.MediaType,
		})
		if err != nil {
			writeAppError(w, err)
			return
		}
		target = &value
	}
	run, err := s.service.TriggerInspection(r.Context(), input.Trigger, target)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, run)
}

func (s *Server) handleInspectionRun(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	run, err := s.service.InspectionRun(r.Context(), id)
	if err != nil {
		writeAppError(w, err)
		return
	}
	tasks, err := s.service.InspectionTasks(r.Context(), id)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"run": run, "tasks": tasks})
}
