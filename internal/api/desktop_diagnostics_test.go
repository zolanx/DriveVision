package api

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

func readDiagnosticsZip(t *testing.T, path string) map[string]string {
	t.Helper()
	archive, err := zip.OpenReader(path)
	if err != nil {
		t.Fatalf("open diagnostics zip: %v", err)
	}
	defer archive.Close()
	entries := map[string]string{}
	for _, file := range archive.File {
		reader, err := file.Open()
		if err != nil {
			t.Fatalf("open zip entry %s: %v", file.Name, err)
		}
		var buffer bytes.Buffer
		if _, err := buffer.ReadFrom(reader); err != nil {
			reader.Close()
			t.Fatalf("read zip entry %s: %v", file.Name, err)
		}
		reader.Close()
		entries[file.Name] = buffer.String()
	}
	return entries
}

func TestDesktopExportDiagnostics(t *testing.T) {
	destination := filepath.Join(t.TempDir(), "diag-report")
	server, cfg, bootstrap := testDesktopServer(t, func(mode *DesktopMode) {
		mode.PickDiagnosticDestination = func() (string, error) { return destination, nil }
		mode.DiagnosticSecrets = func() []string { return []string{"bootstrap-secret-code"} }
	})
	longCode := strings.Repeat("ab", 24)
	bearerToken := "bearer" + "-token-xyz-123"
	writeDesktopTestFile(t, filepath.Join(cfg.DataDir, "logs", "drivevision.log"), strings.Join([]string{
		"level=INFO msg=\"server started\" dialect=sqlite",
		"Authorization: Bearer " + bearerToken,
		"api-token " + cfg.APIToken,
		"encryption " + cfg.CredentialEncryptionKey,
		"bootstrap bootstrap-secret-code",
		"query ?code=" + longCode,
		"normal line ok",
	}, "\n")+"\n")
	client := server.Client()
	session, csrf := bootstrapSessionCookies(t, server, bootstrap)

	anonymous, err := client.Post(server.URL+"/api/desktop/diagnostics", "application/json", nil)
	if err != nil {
		t.Fatalf("anonymous diagnostics request: %v", err)
	}
	anonymous.Body.Close()
	if anonymous.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous diagnostics status = %d, want 401", anonymous.StatusCode)
	}
	pickWithoutCSRF := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/diagnostics/pick-destination", "", session, csrf, false)
	pickWithoutCSRF.Body.Close()
	if pickWithoutCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("pick diagnostics without CSRF = %d, want 403", pickWithoutCSRF.StatusCode)
	}
	pick := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/diagnostics/pick-destination", "", session, csrf, true)
	var pickPayload struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(pick.Body).Decode(&pickPayload); err != nil {
		t.Fatalf("decode pick diagnostics: %v", err)
	}
	pick.Body.Close()
	if pick.StatusCode != http.StatusOK || pickPayload.Path != destination {
		t.Fatalf("pick diagnostics = %d %q", pick.StatusCode, pickPayload.Path)
	}
	withoutCSRF := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/diagnostics",
		`{"path":`+quoteJSON(destination)+`}`, session, csrf, false)
	withoutCSRF.Body.Close()
	if withoutCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("diagnostics without CSRF = %d, want 403", withoutCSRF.StatusCode)
	}
	relative := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/diagnostics",
		`{"path":"diag.zip"}`, session, csrf, true)
	relative.Body.Close()
	if relative.StatusCode != http.StatusBadRequest {
		t.Fatalf("diagnostics with relative path = %d, want 400", relative.StatusCode)
	}

	response := desktopRequest(t, client, http.MethodPost, server.URL+"/api/desktop/diagnostics",
		`{"path":`+quoteJSON(destination)+`}`, session, csrf, true)
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("diagnostics export status = %d, want 200", response.StatusCode)
	}
	var payload struct {
		OK   bool   `json:"ok"`
		Path string `json:"path"`
		Size int64  `json:"size"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode diagnostics response: %v", err)
	}
	if !payload.OK || payload.Path != destination+".zip" || payload.Size <= 0 {
		t.Fatalf("diagnostics payload = %+v", payload)
	}
	entries := readDiagnosticsZip(t, payload.Path)
	for _, name := range []string{"manifest.json", "summary.json", "README.txt", "logs/drivevision.log"} {
		if _, ok := entries[name]; !ok {
			t.Fatalf("diagnostics missing %s", name)
		}
	}
	var combined strings.Builder
	for _, body := range entries {
		combined.WriteString(body)
		combined.WriteString("\n")
	}
	for _, forbidden := range []string{
		cfg.APIToken, cfg.CredentialEncryptionKey, "bootstrap-secret-code", bearerToken,
		"bearer-token-xyz", longCode,
	} {
		if forbidden == "" {
			continue
		}
		if strings.Contains(combined.String(), forbidden) {
			t.Fatalf("diagnostics leaked sensitive value %q", forbidden)
		}
	}
	if !strings.Contains(entries["logs/drivevision.log"], "normal line ok") {
		t.Fatal("normal log line missing from diagnostics")
	}
	var summary map[string]any
	if err := json.Unmarshal([]byte(entries["summary.json"]), &summary); err != nil {
		t.Fatalf("decode diagnostics summary: %v", err)
	}
	if summary["desktop"] != true {
		t.Fatalf("summary desktop = %v", summary["desktop"])
	}
	if _, ok := summary["counts"].(map[string]any); !ok {
		t.Fatalf("summary counts = %v", summary["counts"])
	}
	var manifest map[string]any
	if err := json.Unmarshal([]byte(entries["manifest.json"]), &manifest); err != nil {
		t.Fatalf("decode diagnostics manifest: %v", err)
	}
	if manifest["appVersion"] == "" || manifest["os"] == "" {
		t.Fatalf("manifest = %v", manifest)
	}
}
