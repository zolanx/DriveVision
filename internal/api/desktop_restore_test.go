package api

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/backup"
	"github.com/zolanx/drivevision/internal/store"
)

const testRestorePassword = "restore-test-pw-123"
const testRestoreSecretKey = "4d2c1b0a9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4"

func writeDesktopTestFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", path, err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func TestDesktopRestoreStagesBackupAndStartsApply(t *testing.T) {
	pickedBackup := filepath.Join(t.TempDir(), "backup.dvbackup")
	applied := make(chan string, 1)
	server, cfg, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.PickRestoreFile = func() (string, error) { return pickedBackup, nil }
		mode.ApplyRestore = func(stagedDir string) {
			applied <- stagedDir
		}
	})
	cfg.SecretKeyPath = filepath.Join(cfg.DataDir, "secret.key")
	cfg.AvatarDir = filepath.Join(cfg.DataDir, "avatars")
	cfg.PluginDir = filepath.Join(cfg.DataDir, "plugins")
	writeDesktopTestFile(t, cfg.SecretKeyPath, testRestoreSecretKey+"\n")
	writeDesktopTestFile(t, filepath.Join(cfg.AvatarDir, "avatar.png"), "avatar")
	writeDesktopTestFile(t, filepath.Join(cfg.PluginDir, "demo", "1.0.0", "manifest.json"), `{"id":"demo"}`)
	writeDesktopTestFile(t, filepath.Join(cfg.DataDir, "desktop.json"), `{"port":18480}`)
	writeDesktopTestFile(t, filepath.Join(cfg.DataDir, "api-token"), "token-must-not-restore")

	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store for backup: %v", err)
	}
	sqlDB, err := db.DB.DB()
	if err != nil {
		t.Fatalf("backup sql db: %v", err)
	}
	result, err := backup.Create(context.Background(), sqlDB, backup.Options{
		DataDir: cfg.DataDir, SQLitePath: cfg.SQLitePath, SecretKeyPath: cfg.SecretKeyPath,
		AvatarDir: cfg.AvatarDir, PluginDir: cfg.PluginDir,
		Destination: pickedBackup, Password: testRestorePassword,
	})
	if err != nil {
		t.Fatalf("create backup for restore: %v", err)
	}
	_ = db.Close()
	if result.Path != pickedBackup {
		t.Fatalf("backup path = %q, want %q", result.Path, pickedBackup)
	}

	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)

	anonymous, err := client.Post(server.URL+"/api/desktop/restore", "application/json", nil)
	if err != nil {
		t.Fatalf("anonymous restore request: %v", err)
	}
	anonymous.Body.Close()
	if anonymous.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous restore status = %d, want 401", anonymous.StatusCode)
	}

	pickWithoutCSRF := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/restore/pick-file", "", session, csrf, false)
	pickWithoutCSRF.Body.Close()
	if pickWithoutCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("pick restore without CSRF = %d, want 403", pickWithoutCSRF.StatusCode)
	}
	pick := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/restore/pick-file", "", session, csrf, true)
	var pickPayload struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(pick.Body).Decode(&pickPayload); err != nil {
		t.Fatalf("decode pick restore: %v", err)
	}
	pick.Body.Close()
	if pick.StatusCode != http.StatusOK || pickPayload.Path != pickedBackup {
		t.Fatalf("pick restore = %d %q", pick.StatusCode, pickPayload.Path)
	}

	withoutCSRF := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/restore",
		restoreBody(pickedBackup, testRestorePassword), session, csrf, false)
	withoutCSRF.Body.Close()
	if withoutCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("restore without CSRF = %d, want 403", withoutCSRF.StatusCode)
	}

	wrongPassword := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/restore",
		restoreBody(pickedBackup, "wrong password!"), session, csrf, true)
	wrongPassword.Body.Close()
	if wrongPassword.StatusCode != http.StatusBadRequest {
		t.Fatalf("restore with wrong password = %d, want 400", wrongPassword.StatusCode)
	}

	relativePath := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/restore",
		restoreBody("backup.dvbackup", testRestorePassword), session, csrf, true)
	relativePath.Body.Close()
	if relativePath.StatusCode != http.StatusBadRequest {
		t.Fatalf("restore with relative path = %d, want 400", relativePath.StatusCode)
	}

	wrongExtension := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/restore",
		restoreBody(filepath.Join(t.TempDir(), "backup.zip"), testRestorePassword), session, csrf, true)
	wrongExtension.Body.Close()
	if wrongExtension.StatusCode != http.StatusBadRequest {
		t.Fatalf("restore with wrong extension = %d, want 400", wrongExtension.StatusCode)
	}

	response := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/restore",
		restoreBody(pickedBackup, testRestorePassword), session, csrf, true)
	response.Body.Close()
	if response.StatusCode != http.StatusAccepted {
		t.Fatalf("restore status = %d, want 202", response.StatusCode)
	}
	var stagedDir string
	select {
	case stagedDir = <-applied:
	case <-time.After(5 * time.Second):
		t.Fatal("restore apply was not invoked")
	}
	if _, err := os.Stat(filepath.Join(stagedDir, "drivevision.db")); err != nil {
		t.Fatalf("staged database missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(stagedDir, "secret.key")); err != nil {
		t.Fatalf("staged secret key missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(stagedDir, "avatars", "avatar.png")); err != nil {
		t.Fatalf("staged avatar missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(stagedDir, "api-token")); !os.IsNotExist(err) {
		t.Fatalf("staged restore must not contain api-token: %v", err)
	}
	if err := os.RemoveAll(stagedDir); err != nil {
		t.Fatalf("cleanup staged dir: %v", err)
	}
}

func TestDesktopRestoreRejectsWhenBackupBusy(t *testing.T) {
	var mode *DesktopMode
	server, _, bootstrap := testDesktopServer(t, func(m *DesktopMode) {
		mode = m
		m.ApplyRestore = func(string) {}
	})
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)
	mode.backupMu.Lock()
	defer mode.backupMu.Unlock()
	response := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/restore",
		restoreBody(filepath.Join(t.TempDir(), "backup.dvbackup"), testRestorePassword), session, csrf, true)
	response.Body.Close()
	if response.StatusCode != http.StatusConflict {
		t.Fatalf("restore while backup running = %d, want 409", response.StatusCode)
	}
}

func restoreBody(path, password string) string {
	encodedPath, _ := json.Marshal(path)
	encodedPassword, _ := json.Marshal(password)
	return `{"path":` + string(encodedPath) + `,"password":` + string(encodedPassword) + `}`
}
