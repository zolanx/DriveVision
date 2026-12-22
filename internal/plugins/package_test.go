package plugins

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/store"
)

func testManager(t *testing.T) (*Manager, *store.Store, string) {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{DataDir: dir, SQLitePath: filepath.Join(dir, "test.db")}
	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	runtime, err := NewRuntime(context.Background(), nil)
	if err != nil {
		t.Fatalf("runtime: %v", err)
	}
	t.Cleanup(func() { _ = runtime.Close(context.Background()) })
	service := domain.NewService(db, cfg, nil)
	return NewManager(cfg, db, runtime, service, nil), db, dir
}

func testPackageFiles() map[string]string {
	return map[string]string{
		"manifest.json": `{
			"schemaVersion": 1,
			"id": "test-plugin",
			"name": "Test Plugin",
			"version": "1.0.0",
			"apiVersion": "1.0",
			"runtime": "wasm",
			"activation": "toggle",
			"type": "task",
			"entry": "plugin.wasm",
			"capabilities": ["task"],
			"permissions": {"network": ["https://example.com"], "storage": true},
			"ui": {"entry": "ui/index.html", "pages": [{"key": "home", "title": "Home"}]},
			"dataRetentionDays": 30
		}`,
		"plugin.wasm":   "\x00asm",
		"ui/index.html": "<!doctype html><title>test</title>",
		"ui/app.js":     "console.log('test')",
	}
}

func buildPackage(t *testing.T) []byte {
	t.Helper()
	return buildZipPackage(t, testPackageFiles())
}

func buildZipPackage(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	for name, body := range files {
		entry, err := writer.Create(name)
		if err != nil {
			t.Fatalf("create zip entry: %v", err)
		}
		if _, err := entry.Write([]byte(body)); err != nil {
			t.Fatalf("write zip entry: %v", err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close zip: %v", err)
	}
	return buffer.Bytes()
}

func TestThirdPartyMenuCapabilitiesResetAndPurge(t *testing.T) {
	manager, db, _ := testManager(t)
	ctx := context.Background()
	files := testPackageFiles()
	files["manifest.json"] = strings.Replace(files["manifest.json"], `"activation": "toggle",`,
		`"activation": "required", "dataView": true, "purge": true, "reset": true, "homepage": "https://example.com/plugin",`, 1)
	files["README.md"] = "# Test Plugin\n"
	body := buildZipPackage(t, files)
	row, err := manager.Install(ctx, bytes.NewReader(body), int64(len(body)), "https://github.com/acme/plugins")
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	manifest, err := manager.Manifest(*row)
	if err != nil {
		t.Fatalf("manifest: %v", err)
	}
	if !manifest.DataView || !manifest.Purge || !manifest.Reset || manifest.Homepage != "https://example.com/plugin" {
		t.Fatalf("manifest capabilities missing: %+v", manifest)
	}
	if !HasReadme(*row) {
		t.Fatal("expected package readme to be detected")
	}
	if err := manager.SetEnabled(ctx, row.PluginID, false); err != nil {
		t.Fatalf("third-party plugin should be disableable regardless of activation: %v", err)
	}
	if err := manager.SetEnabled(ctx, row.PluginID, true); err != nil {
		t.Fatalf("enable third-party plugin: %v", err)
	}
	if _, err := manager.UpdateConfig(ctx, row.PluginID, map[string]any{"api": "value"}); err != nil {
		t.Fatalf("update config: %v", err)
	}
	if err := db.PutPluginSecret(ctx, row.PluginID, "token", "encrypted"); err != nil {
		t.Fatalf("put secret: %v", err)
	}
	if err := db.PutPluginKV(ctx, row.PluginID, "records", "key", "value"); err != nil {
		t.Fatalf("put kv: %v", err)
	}
	if err := manager.PurgeData(ctx, row.PluginID); err != nil {
		t.Fatalf("purge data: %v", err)
	}
	if _, err := db.GetPluginKV(ctx, row.PluginID, "records", "key"); err == nil {
		t.Fatal("expected plugin kv to be purged")
	}
	if _, err := db.GetPluginSecret(ctx, row.PluginID, "token"); err != nil {
		t.Fatalf("purge should keep plugin secrets: %v", err)
	}
	if err := db.PutPluginKV(ctx, row.PluginID, "records", "key", "value"); err != nil {
		t.Fatalf("put kv: %v", err)
	}
	if err := manager.ResetConfig(ctx, row.PluginID); err != nil {
		t.Fatalf("reset config: %v", err)
	}
	resetRow, err := manager.Get(ctx, row.PluginID)
	if err != nil {
		t.Fatalf("get after reset: %v", err)
	}
	if strings.TrimSpace(resetRow.Config) != "{}" {
		t.Fatalf("expected config cleared, got %s", resetRow.Config)
	}
	if _, err := db.GetPluginSecret(ctx, row.PluginID, "token"); err == nil {
		t.Fatal("expected plugin secrets to be cleared on reset")
	}
	if _, err := db.GetPluginKV(ctx, row.PluginID, "records", "key"); err != nil {
		t.Fatalf("reset should keep plugin data: %v", err)
	}
}

func buildTarPackage(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buffer bytes.Buffer
	writer := tar.NewWriter(&buffer)
	for name, body := range files {
		header := &tar.Header{Name: name, Mode: 0o644, Size: int64(len(body)), Typeflag: tar.TypeReg}
		if err := writer.WriteHeader(header); err != nil {
			t.Fatalf("create tar header %s: %v", name, err)
		}
		if _, err := writer.Write([]byte(body)); err != nil {
			t.Fatalf("write tar entry %s: %v", name, err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close tar: %v", err)
	}
	return buffer.Bytes()
}

func TestInstallListEnableUninstall(t *testing.T) {
	manager, db, dataDir := testManager(t)
	ctx := context.Background()
	body := buildPackage(t)

	row, err := manager.Install(ctx, bytes.NewReader(body), int64(len(body)), "upload")
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	if row.PluginID != "test-plugin" || !row.Enabled {
		t.Fatalf("unexpected row: %+v", row)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "plugins", "test-plugin", "1.0.0", "plugin.wasm")); err != nil {
		t.Fatalf("plugin wasm missing: %v", err)
	}

	if err := manager.SetEnabled(ctx, "test-plugin", false); err != nil {
		t.Fatalf("disable: %v", err)
	}
	if err := manager.SetEnabled(ctx, "test-plugin", true); err != nil {
		t.Fatalf("enable: %v", err)
	}
	list, err := manager.List(ctx)
	if err != nil || len(list) != 1 || !list[0].Enabled {
		t.Fatalf("list: %+v err=%v", list, err)
	}

	if err := db.PutPluginKV(ctx, "test-plugin", "records", "key", "value"); err != nil {
		t.Fatalf("put kv: %v", err)
	}
	if err := manager.Uninstall(ctx, "test-plugin", true); err != nil {
		t.Fatalf("uninstall: %v", err)
	}
	if _, err := manager.List(ctx); err != nil {
		t.Fatalf("list after uninstall: %v", err)
	}
	if _, err := db.GetPluginKV(ctx, "test-plugin", "records", "key"); err == nil {
		t.Fatal("expected plugin kv to be purged")
	}
	if _, err := os.Stat(filepath.Join(dataDir, "plugins", "test-plugin", "1.0.0")); !os.IsNotExist(err) {
		t.Fatalf("expected plugin dir removed, got %v", err)
	}
}

func TestInstallTarPackage(t *testing.T) {
	manager, _, dataDir := testManager(t)
	body := buildTarPackage(t, testPackageFiles())
	row, err := manager.Install(context.Background(), bytes.NewReader(body), int64(len(body)), "upload")
	if err != nil {
		t.Fatalf("install tar package: %v", err)
	}
	if row.PluginID != "test-plugin" {
		t.Fatalf("unexpected plugin: %+v", row)
	}
	if !row.Enabled {
		t.Fatalf("installed plugin should be enabled by default: %+v", row)
	}
	if _, err := os.Stat(filepath.Join(dataDir, "plugins", "test-plugin", "1.0.0", "plugin.wasm")); err != nil {
		t.Fatalf("plugin wasm missing: %v", err)
	}
}

func TestUpdatePreservesDisabledTogglePlugin(t *testing.T) {
	manager, _, _ := testManager(t)
	ctx := context.Background()
	body := buildPackage(t)
	if _, err := manager.Install(ctx, bytes.NewReader(body), int64(len(body)), "upload"); err != nil {
		t.Fatalf("install: %v", err)
	}
	if err := manager.SetEnabled(ctx, "test-plugin", false); err != nil {
		t.Fatalf("disable: %v", err)
	}
	row, err := manager.Install(ctx, bytes.NewReader(body), int64(len(body)), "upload")
	if err != nil {
		t.Fatalf("reinstall: %v", err)
	}
	if row.Enabled {
		t.Fatalf("update should preserve disabled state: %+v", row)
	}
}

func TestInstallRejectsUnsafeTarPath(t *testing.T) {
	manager, _, _ := testManager(t)
	files := testPackageFiles()
	files["../escape.txt"] = "unsafe"
	body := buildTarPackage(t, files)
	if _, err := manager.Install(context.Background(), bytes.NewReader(body), int64(len(body)), "upload"); err == nil {
		t.Fatal("expected unsafe tar path to be rejected")
	}
}

func TestManifestRejectsUnsafeEntry(t *testing.T) {
	manifest := Manifest{
		SchemaVersion: 1,
		ID:            "test-plugin",
		Name:          "Test",
		Version:       "1.0.0",
		APIVersion:    "1.0",
		Runtime:       "wasm",
		Activation:    "toggle",
		Entry:         "../plugin.wasm",
	}
	if err := manifest.Validate(); err == nil {
		t.Fatal("expected unsafe entry to be rejected")
	}
}

func TestBuiltinSeedRunAndUninstall(t *testing.T) {
	manager, _, _ := testManager(t)
	ctx := context.Background()
	if err := manager.SeedBuiltins(ctx); err != nil {
		t.Fatalf("seed builtins: %v", err)
	}
	rows, err := manager.List(ctx)
	if err != nil {
		t.Fatalf("list builtins: %v", err)
	}
	if len(rows) != len(builtinPlugins) {
		t.Fatalf("got %d builtins, want %d", len(rows), len(builtinPlugins))
	}
	result, err := manager.Run(ctx, "pan115")
	if err != nil {
		t.Fatalf("run builtin: %v", err)
	}
	if result == "" {
		t.Fatal("expected builtin run result")
	}
	if _, err := manager.Invoke(ctx, "pan115", "plugin.initialize", map[string]any{}); err != nil {
		t.Fatalf("invoke builtin: %v", err)
	}
	if err := manager.Uninstall(ctx, "pan115", false); err == nil {
		t.Fatal("expected builtin uninstall to be rejected")
	}
}

func TestUpdateConfigNormalizesTMDBEndpoint(t *testing.T) {
	manager, _, _ := testManager(t)
	ctx := context.Background()
	if err := manager.SeedBuiltins(ctx); err != nil {
		t.Fatalf("seed builtins: %v", err)
	}
	row, err := manager.UpdateConfig(ctx, "tmdb", map[string]any{
		"apiServer": "api.tmdb.org",
	})
	if err != nil {
		t.Fatalf("update config: %v", err)
	}
	if !strings.Contains(row.Config, `"apiServer":"https://api.tmdb.org"`) {
		t.Fatalf("expected normalized endpoint, got %s", row.Config)
	}
}
