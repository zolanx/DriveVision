package domain

import (
	"context"
	"encoding/json"
)

type ResourceSearchRequest struct {
	TMDBID         int64    `json:"tmdbId,omitempty"`
	Year           *int     `json:"year,omitempty"`
	OfflineOnly    bool     `json:"offlineOnly,omitempty"`
	Query          string   `json:"query"`
	CloudClientIDs []string `json:"cloudClientIds"`
	MediaType      string   `json:"mediaType"`
	SeasonNumber   int      `json:"seasonNumber"`
	EpisodeNumbers []int    `json:"episodeNumbers"`
}

type ResourceSearchCandidate struct {
	Deferred      *DeferredResource `json:"deferred,omitempty"`
	Type          string            `json:"type,omitempty"`
	URL           string            `json:"url,omitempty"`
	Sources       []string          `json:"sources,omitempty"`
	CloudClientID string            `json:"cloudClientId"`
	ShareURL      string            `json:"shareUrl"`
	Title         string            `json:"title"`
	Size          string            `json:"size"`
	EpisodeRange  string            `json:"episodeRange"`
	Raw           json.RawMessage   `json:"raw,omitempty"`
	Source        string            `json:"source"`
}

type ResourceSourceReport struct {
	PluginID     string `json:"pluginId"`
	CapabilityID string `json:"capabilityId"`
	Status       string `json:"status"`
	Reason       string `json:"reason,omitempty"`
	Count        int    `json:"count"`
	DurationMs   int64  `json:"durationMs"`
	ErrorCode    string `json:"errorCode,omitempty"`
	ErrorMessage string `json:"errorMessage,omitempty"`
}

type ResourceSearchResponse struct {
	Candidates       []ResourceSearchCandidate `json:"candidates"`
	Reports          []ResourceSourceReport    `json:"reports"`
	AvailableSources int                       `json:"availableSources"`
}

type ResourceSearchFunc func(context.Context, ResourceSearchRequest) (ResourceSearchResponse, error)
