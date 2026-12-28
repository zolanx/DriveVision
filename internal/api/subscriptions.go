package api

import (
	"net/http"
	"strings"

	"github.com/zolanx/drivevision/internal/domain"
)

type subscriptionRequest struct {
	MetadataSource       string                `json:"metadataSource"`
	ExternalID           string                `json:"externalId"`
	MediaType            string                `json:"mediaType"`
	SeasonNumbers        []int                 `json:"seasonNumbers"`
	Seasons              []domain.SeasonToggle `json:"seasons"`
	TargetCloudAccountID *int64                `json:"targetCloudAccountId"`
}

func (s *Server) handleListSubscriptions(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	entries, err := s.service.Catalog(r.Context(), domain.CatalogQuery{
		OnlySubscribed: true,
		Query:          strings.TrimSpace(r.URL.Query().Get("query")),
		MediaType:      r.URL.Query().Get("mediaType"),
		Limit:          queryInt(r, "limit", 200),
	})
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entries)
}

func (s *Server) handleCatalog(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	entries, err := s.service.Catalog(r.Context(), domain.CatalogQuery{
		OnlySubscribed: boolParam(r, "onlySubscribed"),
		Query:          strings.TrimSpace(r.URL.Query().Get("query")),
		MetadataSource: r.URL.Query().Get("metadataSource"),
		ExternalID:     r.URL.Query().Get("externalId"),
		MediaType:      r.URL.Query().Get("mediaType"),
		Limit:          queryInt(r, "limit", 200),
	})
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entries)
}

func (s *Server) handleCatalogEntry(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	identity := domain.Identity{
		MetadataSource: r.PathValue("source"),
		MediaType:      r.PathValue("mediaType"),
		ExternalID:     r.PathValue("externalId"),
	}
	entry, err := s.service.CatalogEntry(r.Context(), identity)
	if err != nil {
		writeAppError(w, err)
		return
	}
	if entry == nil {
		writeError(w, http.StatusNotFound, "MEDIA_NOT_FOUND", "媒体不存在。")
		return
	}
	writeJSON(w, http.StatusOK, entry)
}

func (s *Server) handleCreateSubscriptions(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input subscriptionRequest
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	identity, err := s.service.ResolveIdentity(domain.Identity{
		MetadataSource: input.MetadataSource,
		ExternalID:     input.ExternalID,
		MediaType:      input.MediaType,
	})
	if err != nil {
		writeAppError(w, err)
		return
	}
	actor := session.Username
	if actor == "" {
		actor = "管理员"
	}
	subscriberName := s.displayName(r.Context(), session)
	if len(input.Seasons) > 0 {
		result, err := s.service.ReconcileSeasons(r.Context(), identity, input.Seasons, "system", subscriberName, actor)
		if err != nil {
			writeAppError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, result)
		return
	}
	if len(input.SeasonNumbers) == 0 {
		if input.MediaType == "movie" {
			input.SeasonNumbers = []int{0}
		} else {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请提供 seasonNumbers 或 seasons。")
			return
		}
	}
	result, err := s.service.CreateSubscriptions(
		r.Context(), identity, input.SeasonNumbers, input.TargetCloudAccountID,
		"system", subscriberName, actor,
	)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleCancelSubscriptions(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input struct {
		MetadataSource string `json:"metadataSource"`
		ExternalID     string `json:"externalId"`
		MediaType      string `json:"mediaType"`
		SeasonNumber   *int   `json:"seasonNumber"`
		SeasonNumbers  []int  `json:"seasonNumbers"`
		CancelOffline  bool   `json:"cancelOffline"`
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
	seasons := input.SeasonNumbers
	if len(seasons) == 0 && input.SeasonNumber != nil {
		seasons = []int{*input.SeasonNumber}
	}
	deleted, err := s.service.CancelSubscriptionsWithOffline(r.Context(), identity, seasons, session.Username, input.CancelOffline)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deletedSeasons": deleted})
}

func (s *Server) handleUpdateSubscriptionTarget(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input struct {
		MetadataSource       string `json:"metadataSource"`
		ExternalID           string `json:"externalId"`
		MediaType            string `json:"mediaType"`
		TargetCloudAccountID *int64 `json:"targetCloudAccountId"`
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
	updated, err := s.service.UpdateSubscriptionTarget(r.Context(), identity, input.TargetCloudAccountID, session.Username)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"updatedSeasons": updated})
}

func (s *Server) handleIgnoreRemaining(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input struct {
		MetadataSource string `json:"metadataSource"`
		ExternalID     string `json:"externalId"`
		MediaType      string `json:"mediaType"`
		SeasonNumber   *int   `json:"seasonNumber"`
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
	seasons, err := s.service.IgnoreRemaining(r.Context(), identity, input.SeasonNumber, session.Username)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ignoredSeasons": seasons})
}

func (s *Server) handleRestoreIgnored(w http.ResponseWriter, r *http.Request) {
	session, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	if !s.requireCSRF(w, r, session) {
		return
	}
	var input struct {
		MetadataSource string `json:"metadataSource"`
		ExternalID     string `json:"externalId"`
		MediaType      string `json:"mediaType"`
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
	seasons, err := s.service.RestoreIgnored(r.Context(), identity, session.Username)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"restoredSeasons": seasons})
}

func (s *Server) handleSubscriptionOptions(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	identity := domain.Identity{
		MetadataSource: r.URL.Query().Get("metadataSource"),
		ExternalID:     r.URL.Query().Get("externalId"),
		MediaType:      r.URL.Query().Get("mediaType"),
	}
	options, err := s.service.SubscriptionOptions(r.Context(), identity)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, options)
}

func (s *Server) handleEpisodeStates(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	identity, err := s.service.ResolveIdentity(domain.Identity{
		MetadataSource: firstQuery(r, "metadataSource", "media_source", "source"),
		MediaType:      firstQuery(r, "mediaType", "media_type"),
		ExternalID:     firstQuery(r, "externalId", "media_id"),
	})
	if err != nil {
		writeAppError(w, err)
		return
	}
	if identity.MediaType != "tv" {
		writeJSON(w, http.StatusOK, []domain.EpisodeState{})
		return
	}
	episodes, err := s.service.EpisodeStates(r.Context(), identity)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, episodes)
}
