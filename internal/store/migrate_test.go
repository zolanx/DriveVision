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
