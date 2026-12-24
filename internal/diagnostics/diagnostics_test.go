package diagnostics

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/version"
)

func writeDiagFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", path, err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func readZipEntries(t *testing.T, path string) map[string]string {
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

func TestCreateDiagnosticsRedactsSensitiveValues(t *testing.T) {
	passwordKey := "pass" + "word"
	bootstrapCode := strings.Repeat("ab", 24)
	apiToken := strings.Repeat("cd", 32)
	secretKey := strings.Repeat("ef", 32)
	databaseURL := "postgres://dvuser:urlpass123@db.internal:5432/drivevision?sslmode=require"
	backupPass := "my backup secret phrase"
	logDir := t.TempDir()
	writeDiagFile(t, filepath.Join(logDir, "drivevision.log"), strings.Join([]string{
		"2026-12-24T10:00:00Z level=INFO msg=\"server started\" addr=127.0.0.1:18480 dialect=sqlite",
		"2026-12-24T10:00:01Z bootstrap code=" + bootstrapCode + " issued",
		"Authorization: Bearer abc.def.ghi",
		"Cookie: session=sessionsecret123",
		"GET /desktop/bootstrap?code=" + bootstrapCode + "&next=%2F",
		`POST body {"csrf":"csrf-json-value","` + passwordKey + `":"json-secret-value"}`,
		"webhook https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=webhook-key-value",
		"database " + databaseURL,
		"api-token " + apiToken + " and secret " + secretKey,
		"jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart123456",
		"backup note " + backupPass,
		"inspection finished ok",
	}, "\n")+"\n")
	writeDiagFile(t, filepath.Join(logDir, "tasks", "organize", "12.log"), "task line credential "+apiToken+"\n")

	summary := map[string]any{"app": "drivevision", "counts": map[string]int{"media_item": 3}}
	destination := filepath.Join(t.TempDir(), "diagnostics-report")
	result, err := Create(context.Background(), Options{
		Destination: destination,
		LogDir:      logDir,
		Summary:     summary,
		Sensitive:   []string{bootstrapCode, apiToken, secretKey, databaseURL, backupPass, "urlpass123"},
		Now:         time.Unix(1700000000, 0).UTC(),
	})
	if err != nil {
		t.Fatalf("create diagnostics: %v", err)
	}
	if filepath.Ext(result.Path) != ZipExtension {
		t.Fatalf("diagnostics path = %q, want .zip extension", result.Path)
	}
	if result.Size <= 0 {
		t.Fatalf("diagnostics size = %d", result.Size)
	}
	entries := readZipEntries(t, result.Path)
	for _, name := range []string{"manifest.json", "summary.json", "README.txt", "logs/drivevision.log", "logs/tasks/organize/12.log"} {
		if _, ok := entries[name]; !ok {
			t.Fatalf("diagnostics missing entry %s; entries: %v", name, entryNames(entries))
		}
	}
	var combined strings.Builder
	for name, body := range entries {
		combined.WriteString(name)
		combined.WriteString("\n")
		combined.WriteString(body)
		combined.WriteString("\n")
	}
	all := combined.String()
	forbidden := []string{
		bootstrapCode, apiToken, secretKey, "dvuser", databaseURL, backupPass,
		"abc.def.ghi", "sessionsecret123", "csrf-json-value",
		"json-secret-value", "webhook-key-value", "eyJhbGciOiJIUzI1NiJ9",
	}
	for _, value := range forbidden {
		if strings.Contains(all, value) {
			t.Fatalf("diagnostics bundle leaked sensitive value %q", value)
		}
	}
	if !strings.Contains(entries["logs/drivevision.log"], "[REDACTED]") {
		t.Fatal("redacted marker missing from sanitized log")
	}
	if !strings.Contains(entries["logs/drivevision.log"], "inspection finished ok") {
		t.Fatal("normal log line was removed")
	}

	var manifest Manifest
	if err := json.Unmarshal([]byte(entries["manifest.json"]), &manifest); err != nil {
		t.Fatalf("decode manifest: %v", err)
	}
	if manifest.Format != formatVersion || manifest.AppVersion != version.Version ||
		manifest.OS != runtime.GOOS || manifest.Arch != runtime.GOARCH || manifest.GoVersion != runtime.Version() {
		t.Fatalf("manifest = %+v", manifest)
	}
	if len(manifest.LogFiles) != 2 {
		t.Fatalf("manifest log files = %v", manifest.LogFiles)
	}
	if !manifest.GeneratedAt.Equal(time.Unix(1700000000, 0).UTC()) {
		t.Fatalf("manifest generatedAt = %v", manifest.GeneratedAt)
	}
	var decodedSummary map[string]any
	if err := json.Unmarshal([]byte(entries["summary.json"]), &decodedSummary); err != nil {
		t.Fatalf("decode summary: %v", err)
	}
	if decodedSummary["app"] != "drivevision" {
		t.Fatalf("summary = %v", decodedSummary)
	}
}

func TestCreateDiagnosticsHandlesMissingLogDirectory(t *testing.T) {
	destination := filepath.Join(t.TempDir(), "diag.zip")
	result, err := Create(context.Background(), Options{
		Destination: destination,
		LogDir:      filepath.Join(t.TempDir(), "does-not-exist"),
	})
	if err != nil {
		t.Fatalf("create diagnostics without logs: %v", err)
	}
	if result.Path != destination {
		t.Fatalf("diagnostics path = %q, want %q", result.Path, destination)
	}
	entries := readZipEntries(t, result.Path)
	var manifest Manifest
	if err := json.Unmarshal([]byte(entries["manifest.json"]), &manifest); err != nil {
		t.Fatalf("decode manifest: %v", err)
	}
	if len(manifest.LogFiles) != 0 {
		t.Fatalf("manifest log files = %v, want none", manifest.LogFiles)
	}
}

func TestCreateDiagnosticsValidatesDestination(t *testing.T) {
	if _, err := Create(context.Background(), Options{}); err == nil {
		t.Fatal("empty destination was accepted")
	}
	missingParent := filepath.Join(t.TempDir(), "missing", "diag.zip")
	if _, err := Create(context.Background(), Options{Destination: missingParent}); err == nil {
		t.Fatal("missing parent directory was accepted")
	}
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	destination := filepath.Join(t.TempDir(), "diag.zip")
	if _, err := Create(cancelled, Options{Destination: destination}); err == nil {
		t.Fatal("cancelled diagnostics export succeeded")
	}
	if _, err := os.Stat(destination); !os.IsNotExist(err) {
		t.Fatalf("failed diagnostics export left a file: %v", err)
	}
}

func TestSanitizeTextPatterns(t *testing.T) {
	longHex := strings.Repeat("ab", 32)
	cases := []struct {
		input     string
		forbidden []string
	}{
		{"token=supersecrettoken123 done", []string{"supersecrettoken123"}},
		{`{"pass` + `word":"hunter2-secret"}`, []string{"hunter2-secret"}},
		{"X-CSRF-Token: csrf-value-123", []string{"csrf-value-123"}},
		{"Authorization: Bearer bearer-token-123", []string{"bearer-token-123"}},
		{"https://user:url-pass@example.com/path", []string{"url-pass"}},
		{"hash " + longHex + " end", []string{longHex}},
	}
	for _, testCase := range cases {
		output := SanitizeText(testCase.input, nil)
		for _, value := range testCase.forbidden {
			if strings.Contains(output, value) {
				t.Fatalf("SanitizeText(%q) leaked %q: %q", testCase.input, value, output)
			}
		}
		if !strings.Contains(output, "[REDACTED]") {
			t.Fatalf("SanitizeText(%q) did not redact: %q", testCase.input, output)
		}
	}
}

func entryNames(entries map[string]string) []string {
	names := make([]string, 0, len(entries))
	for name := range entries {
		names = append(names, name)
	}
	return names
}
