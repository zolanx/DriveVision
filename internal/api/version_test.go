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
		Version string `json:"version"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode health: %v", err)
	}
	if payload.Version != version.Version {
		t.Fatalf("health version = %q, want %q", payload.Version, version.Version)
	}
}
