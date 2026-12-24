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
	"github.com/zolanx/drivevision/internal/backup"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/desktop"
	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/store"
)

func startDesktopRuntimeForTest(t *testing.T, dataDir string) *Runtime {
	t.Helper()
	cfg, err := config.LoadDesktop(dataDir)
	if err != nil {
		t.Fatalf("load desktop config: %v", err)
	}
	cfg.Addr = "127.0.0.1:0"
	bootstrap, err := desktop.NewBootstrap(time.Minute)
	if err != nil {
		t.Fatalf("new bootstrap: %v", err)
	}
	runtime := New(Options{
		Config:  cfg,
		Logger:  slog.New(slog.NewTextHandler(io.Discard, nil)),
		Desktop: &api.DesktopMode{Bootstrap: bootstrap},
	})
	startCtx, startCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer startCancel()
	if err := runtime.Start(startCtx); err != nil {
		t.Fatalf("start runtime: %v", err)
	}
	readyCtx, readyCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer readyCancel()
	if err := runtime.Ready(readyCtx); err != nil {
		t.Fatalf("runtime ready: %v", err)
	}
	return runtime
}

func stopDesktopRuntimeForTest(t *testing.T, runtime *Runtime) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := runtime.Shutdown(ctx); err != nil {
		t.Fatalf("shutdown runtime: %v", err)
	}
}

func TestDesktopRuntimeStartsWithRestoredBackupData(t *testing.T) {
	const restorePassword = "restore-test-password"
	ctx := context.Background()
	dataDir := t.TempDir()

	runtime := startDesktopRuntimeForTest(t, dataDir)
	if _, err := runtime.Service().Notify(ctx, "organize.finished", "info",
		"before-backup", "body", "", "dedupe-before", nil); err != nil {
		t.Fatalf("notify before backup: %v", err)
	}
	stopDesktopRuntimeForTest(t, runtime)

	cfg, err := config.LoadDesktop(dataDir)
	if err != nil {
		t.Fatalf("load desktop config: %v", err)
	}
	originalSecret, err := os.ReadFile(cfg.SecretKeyPath)
	if err != nil {
		t.Fatalf("read secret key: %v", err)
	}
	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store for backup: %v", err)
	}
	sqlDB, err := db.DB.DB()
	if err != nil {
		t.Fatalf("backup sql db: %v", err)
	}
	backupResult, err := backup.Create(ctx, sqlDB, backup.Options{
		DataDir: cfg.DataDir, SQLitePath: cfg.SQLitePath, SecretKeyPath: cfg.SecretKeyPath,
		AvatarDir: cfg.AvatarDir, PluginDir: cfg.PluginDir,
		Destination: filepath.Join(t.TempDir(), "desktop-restore"), Password: restorePassword,
	})
	if err != nil {
		t.Fatalf("create backup: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close backup store: %v", err)
	}

	runtime = startDesktopRuntimeForTest(t, dataDir)
	if _, err := runtime.Service().Notify(ctx, "organize.finished", "info",
		"after-backup", "body", "", "dedupe-after", nil); err != nil {
		t.Fatalf("notify after backup: %v", err)
	}
	stopDesktopRuntimeForTest(t, runtime)

	paths := backup.RestorePaths{
		DataDir: cfg.DataDir, SQLitePath: cfg.SQLitePath, SecretKeyPath: cfg.SecretKeyPath,
		AvatarDir: cfg.AvatarDir, PluginDir: cfg.PluginDir,
	}
	// Simulate a machine whose secret key changed after the backup was taken.
	if err := os.WriteFile(cfg.SecretKeyPath, []byte(strings.Repeat("cd", 32)+"\n"), 0o600); err != nil {
		t.Fatalf("overwrite live secret key: %v", err)
	}
	if _, err := backup.SnapshotCurrent(paths); err != nil {
		t.Fatalf("snapshot current data: %v", err)
	}
	staged, err := backup.Stage(ctx, backupResult.Path, restorePassword, filepath.Join(dataDir, "backups"))
	if err != nil {
		t.Fatalf("stage backup: %v", err)
	}
	defer os.RemoveAll(staged.Dir)
	if err := backup.ApplyStaged(ctx, staged.Dir, paths); err != nil {
		t.Fatalf("apply staged restore: %v", err)
	}
	restoredSecret, err := os.ReadFile(cfg.SecretKeyPath)
	if err != nil {
		t.Fatalf("read restored secret key: %v", err)
	}
	if string(restoredSecret) != string(originalSecret) {
		t.Fatalf("restored secret key does not match backup")
	}

	runtime = startDesktopRuntimeForTest(t, dataDir)
	defer stopDesktopRuntimeForTest(t, runtime)
	list, err := runtime.Service().ListNotifications(ctx, domain.NotificationListQuery{Limit: 50})
	if err != nil {
		t.Fatalf("list notifications after restore: %v", err)
	}
	titles := map[string]bool{}
	for _, item := range list.Items {
		titles[item.Title] = true
	}
	if !titles["before-backup"] {
		t.Fatalf("restored database is missing before-backup notification: %v", titles)
	}
	if titles["after-backup"] {
		t.Fatalf("restored database still contains after-backup notification: %v", titles)
	}
}
