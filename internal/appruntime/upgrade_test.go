package appruntime

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/api"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/desktop"
	"github.com/zolanx/drivevision/internal/store"
)

func openDesktopStoreForTest(t *testing.T, dataDir string) *store.Store {
	t.Helper()
	cfg, err := config.LoadDesktop(dataDir)
	if err != nil {
		t.Fatalf("load desktop config: %v", err)
	}
	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open desktop store: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func upgradeSnapshotDirsForTest(t *testing.T, dataDir string) []string {
	t.Helper()
	root := filepath.Join(dataDir, "backups", "pre-upgrade")
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatalf("read pre-upgrade dir: %v", err)
	}
	var dirs []string
	for _, entry := range entries {
		if entry.IsDir() && !strings.HasPrefix(entry.Name(), ".") {
			dirs = append(dirs, filepath.Join(root, entry.Name()))
		}
	}
	return dirs
}

func TestDesktopRuntimeSnapshotsBeforePendingMigrations(t *testing.T) {
	dataDir := t.TempDir()
	runtime := startDesktopRuntimeForTest(t, dataDir)
	stopDesktopRuntimeForTest(t, runtime)

	db := openDesktopStoreForTest(t, dataDir)
	if err := db.DB.Exec("DELETE FROM schema_migrations WHERE version = ?", "0003_official_plugin_repository.sql").Error; err != nil {
		t.Fatalf("make migration pending: %v", err)
	}
	_ = db.Close()

	runtime = startDesktopRuntimeForTest(t, dataDir)
	stopDesktopRuntimeForTest(t, runtime)
	dirs := upgradeSnapshotDirsForTest(t, dataDir)
	if len(dirs) != 1 {
		t.Fatalf("upgrade snapshots = %d, want 1", len(dirs))
	}
	for _, name := range []string{"drivevision.db", "secret.key", "snapshot.json"} {
		if _, err := os.Stat(filepath.Join(dirs[0], name)); err != nil {
			t.Fatalf("upgrade snapshot missing %s: %v", name, err)
		}
	}
	cfg, _ := config.LoadDesktop(dataDir)
	reopened, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer reopened.Close()
	var applied int64
	if err := reopened.DB.Raw("SELECT COUNT(*) FROM schema_migrations WHERE version = ?", "0003_official_plugin_repository.sql").Scan(&applied).Error; err != nil {
		t.Fatalf("check migrated version: %v", err)
	}
	if applied != 1 {
		t.Fatal("pending migration was not applied")
	}
}

func TestDesktopRuntimeRefusesNewerDatabaseSchema(t *testing.T) {
	dataDir := t.TempDir()
	runtime := startDesktopRuntimeForTest(t, dataDir)
	stopDesktopRuntimeForTest(t, runtime)

	db := openDesktopStoreForTest(t, dataDir)
	if err := db.DB.Exec(
		"INSERT INTO schema_migrations (version, applied_at) VALUES (?, CURRENT_TIMESTAMP)",
		"9999_future_feature.sql",
	).Error; err != nil {
		t.Fatalf("insert future migration: %v", err)
	}
	_ = db.Close()

	cfg, err := config.LoadDesktop(dataDir)
	if err != nil {
		t.Fatalf("load desktop config: %v", err)
	}
	cfg.Addr = "127.0.0.1:0"
	bootstrap, err := desktop.NewBootstrap(time.Minute)
	if err != nil {
		t.Fatalf("new bootstrap: %v", err)
	}
	newer := New(Options{
		Config:  cfg,
		Logger:  slog.New(slog.NewTextHandler(io.Discard, nil)),
		Desktop: &api.DesktopMode{Bootstrap: bootstrap},
	})
	startCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	err = newer.Start(startCtx)
	if err == nil {
		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer shutdownCancel()
		_ = newer.Shutdown(shutdownCtx)
		t.Fatal("runtime started with a newer database schema")
	}
	if !strings.Contains(err.Error(), "更新版本") || !strings.Contains(err.Error(), "pre-upgrade") {
		t.Fatalf("downgrade error = %v, want version guidance", err)
	}
}

func TestDesktopRuntimeRestoresPreUpgradeSnapshotOnMigrationFailure(t *testing.T) {
	dataDir := t.TempDir()
	runtime := startDesktopRuntimeForTest(t, dataDir)
	if _, err := runtime.Service().Notify(context.Background(), "organize.finished", "info",
		"upgrade-marker", "body", "", "dedupe-upgrade", nil); err != nil {
		t.Fatalf("notify marker: %v", err)
	}
	stopDesktopRuntimeForTest(t, runtime)

	db := openDesktopStoreForTest(t, dataDir)
	if err := db.DB.Exec("DELETE FROM schema_migrations WHERE version = ?", "0004_user_profile.sql").Error; err != nil {
		t.Fatalf("make migration pending: %v", err)
	}
	_ = db.Close()

	cfg, err := config.LoadDesktop(dataDir)
	if err != nil {
		t.Fatalf("load desktop config: %v", err)
	}
	cfg.Addr = "127.0.0.1:0"
	bootstrap, err := desktop.NewBootstrap(time.Minute)
	if err != nil {
		t.Fatalf("new bootstrap: %v", err)
	}
	failing := New(Options{
		Config:  cfg,
		Logger:  slog.New(slog.NewTextHandler(io.Discard, nil)),
		Desktop: &api.DesktopMode{Bootstrap: bootstrap},
	})
	startCtx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	err = failing.Start(startCtx)
	if err == nil {
		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer shutdownCancel()
		_ = failing.Shutdown(shutdownCtx)
		t.Fatal("runtime started although a migration failed")
	}
	if !strings.Contains(err.Error(), "已自动恢复升级前快照") {
		t.Fatalf("migration failure error = %v, want rollback notice", err)
	}
	dirs := upgradeSnapshotDirsForTest(t, dataDir)
	if len(dirs) != 1 {
		t.Fatalf("upgrade snapshots = %d, want 1", len(dirs))
	}
	entries, err := os.ReadDir(filepath.Join(dataDir, "backups", "pre-upgrade"))
	if err != nil {
		t.Fatalf("read pre-upgrade dir: %v", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".") {
			t.Fatalf("failed upgrade left temporary snapshot %s", entry.Name())
		}
	}

	reopened := openDesktopStoreForTest(t, dataDir)
	var markers int64
	if err := reopened.DB.Raw("SELECT COUNT(*) FROM notification WHERE title = ?", "upgrade-marker").Scan(&markers).Error; err != nil {
		t.Fatalf("count marker notification: %v", err)
	}
	if markers != 1 {
		t.Fatalf("data was not preserved after rollback: marker count %d", markers)
	}
	var applied int64
	if err := reopened.DB.Raw("SELECT COUNT(*) FROM schema_migrations WHERE version = ?", "0004_user_profile.sql").Scan(&applied).Error; err != nil {
		t.Fatalf("check schema version: %v", err)
	}
	if applied != 0 {
		t.Fatal("rolled back database unexpectedly contains the failed migration")
	}
}
