package store

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/config"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{DataDir: dir, SQLitePath: filepath.Join(dir, "test.db")}
	db, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatalf("migrate twice: %v", err)
	}
	return db
}

func TestSettingsRoundTrip(t *testing.T) {
	db := openTestStore(t)
	ctx := context.Background()
	if err := db.PutSetting(ctx, "app", `{"siteName":"盘影"}`); err != nil {
		t.Fatalf("put: %v", err)
	}
	if err := db.PutSetting(ctx, "app", `{"siteName":"DriveVision"}`); err != nil {
		t.Fatalf("update: %v", err)
	}
	value, err := db.GetSetting(ctx, "app")
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if value != `{"siteName":"DriveVision"}` {
		t.Fatalf("unexpected value: %s", value)
	}
}

func TestLeaseLock(t *testing.T) {
	db := openTestStore(t)
	ctx := context.Background()
	ok, err := db.AcquireLock(ctx, "inspection", "owner-a", time.Minute)
	if err != nil || !ok {
		t.Fatalf("first acquire: ok=%v err=%v", ok, err)
	}
	ok, err = db.AcquireLock(ctx, "inspection", "owner-b", time.Minute)
	if err != nil {
		t.Fatalf("second acquire: %v", err)
	}
	if ok {
		t.Fatal("expected lock to be held by owner-a")
	}
	if err := db.ReleaseLock(ctx, "inspection", "owner-a"); err != nil {
		t.Fatalf("release: %v", err)
	}
	ok, err = db.AcquireLock(ctx, "inspection", "owner-b", time.Minute)
	if err != nil || !ok {
		t.Fatalf("acquire after release: ok=%v err=%v", ok, err)
	}
}
