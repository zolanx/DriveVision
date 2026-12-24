package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/zolanx/drivevision/internal/backup"
)

func TestDesktopCreateBackup(t *testing.T) {
	picked := filepath.Join(t.TempDir(), "my-backup")
	server, cfg, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.PickBackupDestination = func() (string, error) { return picked, nil }
	})
	cfg.SecretKeyPath = filepath.Join(cfg.DataDir, "secret.key")
	cfg.AvatarDir = filepath.Join(cfg.DataDir, "avatars")
	cfg.PluginDir = filepath.Join(cfg.DataDir, "plugins")
	if err := os.WriteFile(cfg.SecretKeyPath, []byte("secret-key-content\n"), 0o600); err != nil {
		t.Fatalf("write secret key: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(cfg.AvatarDir, "nested"), 0o755); err != nil {
		t.Fatalf("create avatar dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(cfg.AvatarDir, "nested", "avatar.png"), []byte("avatar"), 0o600); err != nil {
		t.Fatalf("write avatar: %v", err)
	}
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)

	anonymous, err := client.Post(server.URL+"/api/desktop/backup", "application/json", nil)
	if err != nil {
		t.Fatalf("anonymous backup request: %v", err)
	}
	anonymous.Body.Close()
	if anonymous.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous backup status = %d, want 401", anonymous.StatusCode)
	}

	pickWithoutCSRF := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/backup/pick-destination", "", session, csrf, false)
	pickWithoutCSRF.Body.Close()
	if pickWithoutCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("pick destination without CSRF = %d, want 403", pickWithoutCSRF.StatusCode)
	}
	pick := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/backup/pick-destination", "", session, csrf, true)
	var pickPayload struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(pick.Body).Decode(&pickPayload); err != nil {
		t.Fatalf("decode pick destination: %v", err)
	}
	pick.Body.Close()
	if pick.StatusCode != http.StatusOK || pickPayload.Path != picked {
		t.Fatalf("pick destination = %d %q, want 200 %q", pick.StatusCode, pickPayload.Path, picked)
	}

	backupWithoutCSRF := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/backup",
		`{"path":`+quoteJSON(picked)+`,"password":"correct horse battery"}`, session, csrf, false)
	backupWithoutCSRF.Body.Close()
	if backupWithoutCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("backup without CSRF = %d, want 403", backupWithoutCSRF.StatusCode)
	}

	shortPassword := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/backup",
		`{"path":`+quoteJSON(picked)+`,"password":"short"}`, session, csrf, true)
	shortPassword.Body.Close()
	if shortPassword.StatusCode != http.StatusBadRequest {
		t.Fatalf("short password backup status = %d, want 400", shortPassword.StatusCode)
	}

	relativePath := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/backup",
		`{"path":"relative.dvbackup","password":"correct horse battery"}`, session, csrf, true)
	relativePath.Body.Close()
	if relativePath.StatusCode != http.StatusBadRequest {
		t.Fatalf("relative path backup status = %d, want 400", relativePath.StatusCode)
	}

	response := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/backup",
		`{"path":`+quoteJSON(picked)+`,"password":"correct horse battery"}`, session, csrf, true)
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(response.Body)
		t.Fatalf("backup status = %d, body %s", response.StatusCode, body)
	}
	var payload struct {
		OK        bool   `json:"ok"`
		Path      string `json:"path"`
		Size      int64  `json:"size"`
		CreatedAt string `json:"createdAt"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode backup response: %v", err)
	}
	if !payload.OK || payload.Path != picked+backup.BackupExtension || payload.Size <= 0 || payload.CreatedAt == "" {
		t.Fatalf("backup payload = %+v", payload)
	}
	archive, err := backup.OpenArchive(payload.Path, "correct horse battery")
	if err != nil {
		t.Fatalf("open created backup: %v", err)
	}
	defer archive.Close()
	entries := map[string]bool{}
	for {
		header, err := archive.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatalf("read backup entries: %v", err)
		}
		entries[header.Name] = true
	}
	for _, required := range []string{"manifest.json", "drivevision.db", "secret.key", "avatars/nested/avatar.png"} {
		if !entries[required] {
			t.Fatalf("backup is missing %s; entries: %v", required, entries)
		}
	}
}

func TestDesktopCreateBackupFailureIsReported(t *testing.T) {
	picked := filepath.Join(t.TempDir(), "missing-dir", "backup")
	server, cfg, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.PickBackupDestination = func() (string, error) { return picked, nil }
	})
	cfg.SecretKeyPath = filepath.Join(cfg.DataDir, "secret.key")
	cfg.AvatarDir = filepath.Join(cfg.DataDir, "avatars")
	cfg.PluginDir = filepath.Join(cfg.DataDir, "plugins")
	if err := os.WriteFile(cfg.SecretKeyPath, []byte("secret-key-content\n"), 0o600); err != nil {
		t.Fatalf("write secret key: %v", err)
	}
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)
	response := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/backup",
		`{"path":`+quoteJSON(picked)+`,"password":"correct horse battery"}`, session, csrf, true)
	response.Body.Close()
	if response.StatusCode != http.StatusInternalServerError {
		t.Fatalf("backup into missing directory status = %d, want 500", response.StatusCode)
	}
	if _, err := os.Stat(picked + backup.BackupExtension); !os.IsNotExist(err) {
		t.Fatalf("failed backup left a file behind: %v", err)
	}
}

func quoteJSON(value string) string {
	body, _ := json.Marshal(value)
	return string(body)
}
