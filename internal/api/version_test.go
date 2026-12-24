package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/zolanx/drivevision/internal/version"
)

func TestHealthReportsSharedVersion(t *testing.T) {
	server, _ := testServer(t)
	response, err := server.Client().Get(server.URL + "/api/health")
	if err != nil {
		t.Fatalf("health request: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("health status = %d, want 200", response.StatusCode)
	}
	var payload struct {
		Version           string `json:"version"`
		BuildChannel      string `json:"buildChannel"`
		BuildChannelLabel string `json:"buildChannelLabel"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode health: %v", err)
	}
	if payload.Version != version.Version {
		t.Fatalf("health version = %q, want %q", payload.Version, version.Version)
	}
	if payload.BuildChannel != version.BuildChannel || payload.BuildChannelLabel != version.ChannelLabel() {
		t.Fatalf("health channel = %q/%q, want %q/%q", payload.BuildChannel, payload.BuildChannelLabel, version.BuildChannel, version.ChannelLabel())
	}
}
