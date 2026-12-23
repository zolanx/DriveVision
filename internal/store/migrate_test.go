package store

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/zolanx/drivevision/internal/config"
)

func TestMigrateUpgradesLegacySchemaMigrations(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{DataDir: dir, SQLitePath: filepath.Join(dir, "test.db")}
	db, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer db.Close()
	if err := db.DB.Exec(`CREATE TABLE schema_migrations (
		name TEXT PRIMARY KEY,
		applied_at DATETIME NOT NULL
	)`).Error; err != nil {
		t.Fatalf("create legacy table: %v", err)
	}
	if err := db.DB.Exec(`INSERT INTO schema_migrations (name, applied_at) VALUES
		('0001_init.sql', CURRENT_TIMESTAMP)`).Error; err != nil {
		t.Fatalf("seed legacy table: %v", err)
	}
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	var count int64
	if err := db.DB.Raw("SELECT COUNT(*) FROM schema_migrations WHERE version = '0001_core.sql'").Scan(&count).Error; err != nil {
		t.Fatalf("count 1.0 migration: %v", err)
	}
	if count != 1 {
		t.Fatalf("1.0 migration count = %d", count)
	}
	if !db.DB.Migrator().HasTable("media_external_link") {
		t.Fatal("media_external_link was not created")
	}
	var legacy int64
	if err := db.DB.Raw("SELECT COUNT(*) FROM schema_migrations WHERE version = '0001_init.sql'").Scan(&legacy).Error; err != nil {
		t.Fatalf("count legacy migration: %v", err)
	}
	if legacy != 1 {
		t.Fatalf("legacy migration count = %d", legacy)
	}
}

func TestMigrateUserProfileColumnsAreIdempotent(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{DataDir: dir, SQLitePath: filepath.Join(dir, "test.db")}
	db, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer db.Close()
	ctx := context.Background()
	if err := db.Migrate(ctx); err != nil {
		t.Fatalf("first migrate: %v", err)
	}
	user := &User{
		Username:     "admin",
		PasswordHash: "hash",
		Role:         "admin",
		Status:       "active",
	}
	if err := db.CreateUser(ctx, user); err != nil {
		t.Fatalf("create user: %v", err)
	}
	if err := db.Migrate(ctx); err != nil {
		t.Fatalf("second migrate: %v", err)
	}
	reloaded, err := db.GetUserByID(ctx, user.ID)
	if err != nil {
		t.Fatalf("reload user: %v", err)
	}
	if reloaded.Email != "" || reloaded.AvatarFile != "" || reloaded.SessionVersion != 1 {
		t.Fatalf("unexpected profile defaults: %+v", reloaded)
	}
}

func TestResourceSourceMigrationAndStartupCleanupRemoveLegacySettings(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{DataDir: dir, SQLitePath: filepath.Join(dir, "test.db")}
	db, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer db.Close()
	ctx := context.Background()
	if err := db.Migrate(ctx); err != nil {
		t.Fatalf("initial migrate: %v", err)
	}
	legacyKeys := []string{
		"panSouEnabled",
		"panSouBaseUrl",
		"jyingEnabled",
		"jyingApiKey",
		"jyingApiKeyConfigured",
		"jyingApiKeyEncrypted",
	}
	seedLegacy := func() {
		t.Helper()
		for _, key := range legacyKeys {
			if err := db.PutSettingValue(ctx, key, "legacy"); err != nil {
				t.Fatalf("put legacy setting %s: %v", key, err)
			}
		}
		if err := db.PutSettingValue(ctx, "libraryRoot", "/DriveVision"); err != nil {
			t.Fatalf("put kept setting: %v", err)
		}
	}
	seedLegacy()
	if err := db.DB.Exec("DELETE FROM schema_migrations WHERE version = ?", "0005_resource_source_plugins.sql").Error; err != nil {
		t.Fatalf("reset migration marker: %v", err)
	}
	if err := db.Migrate(ctx); err != nil {
		t.Fatalf("rerun resource migration: %v", err)
	}
	settings, err := db.AllSettings(ctx)
	if err != nil {
		t.Fatalf("read settings after migration: %v", err)
	}
	for _, key := range legacyKeys {
		if _, exists := settings[key]; exists {
			t.Fatalf("migration left legacy setting %s", key)
		}
	}
	if _, exists := settings["libraryRoot"]; !exists {
		t.Fatal("migration removed an unrelated setting")
	}

	seedLegacy()
	if err := db.ClearLegacyResourceSettings(ctx); err != nil {
		t.Fatalf("clear legacy resource settings: %v", err)
	}
	if err := db.ClearLegacyResourceSettings(ctx); err != nil {
		t.Fatalf("repeat legacy cleanup: %v", err)
	}
	settings, err = db.AllSettings(ctx)
	if err != nil {
		t.Fatalf("read settings after cleanup: %v", err)
	}
	for _, key := range legacyKeys {
		if _, exists := settings[key]; exists {
			t.Fatalf("startup cleanup left legacy setting %s", key)
		}
	}
}
