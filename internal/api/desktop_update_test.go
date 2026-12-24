package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/zolanx/drivevision/internal/update"
)

func TestDesktopCheckUpdateEndpoint(t *testing.T) {
	server, _, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.CheckUpdate = func(context.Context) (update.Result, error) {
			return update.Result{
				CurrentVersion:  "1.10.0",
				LatestVersion:   "1.11.0",
				UpdateAvailable: true,
				ReleaseName:     "DriveVision 1.11.0",
				ReleaseURL:      "https://github.com/zolanx/DriveVision/releases/tag/v1.11.0",
			}, nil
		}
	})
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)

	anonymous, err := client.Post(server.URL+"/api/desktop/check-update", "application/json", nil)
	if err != nil {
		t.Fatalf("anonymous update check: %v", err)
	}
	anonymous.Body.Close()
	if anonymous.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous update check status = %d, want 401", anonymous.StatusCode)
	}
	withoutCSRF := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/check-update", "", session, csrf, false)
	withoutCSRF.Body.Close()
	if withoutCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("update check without CSRF = %d, want 403", withoutCSRF.StatusCode)
	}
	response := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/check-update", "", session, csrf, true)
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("update check status = %d, want 200", response.StatusCode)
	}
	var payload update.Result
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode update check: %v", err)
	}
	if !payload.UpdateAvailable || payload.LatestVersion != "1.11.0" ||
		payload.ReleaseURL != "https://github.com/zolanx/DriveVision/releases/tag/v1.11.0" ||
		payload.CurrentVersion != "1.10.0" {
		t.Fatalf("update payload = %+v", payload)
	}
}

func TestDesktopCheckUpdateFailureDoesNotLeakDetails(t *testing.T) {
	server, _, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.CheckUpdate = func(context.Context) (update.Result, error) {
			return update.Result{}, errors.New("proxy http://agent:proxy-secret@proxy.internal failed")
		}
	})
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)
	response := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/check-update", "", session, csrf, true)
	defer response.Body.Close()
	if response.StatusCode != http.StatusBadGateway {
		t.Fatalf("update check failure status = %d, want 502", response.StatusCode)
	}
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatalf("read update error body: %v", err)
	}
	for _, forbidden := range []string{"proxy-secret", "agent", "proxy.internal"} {
		if strings.Contains(strings.ToLower(string(body)), forbidden) {
			t.Fatalf("update failure leaked %q: %s", forbidden, body)
		}
	}
	if !strings.Contains(string(body), "检查更新失败") {
		t.Fatalf("update failure message = %s", body)
	}
}
