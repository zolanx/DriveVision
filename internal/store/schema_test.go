package store

import (
	"context"
	"path/filepath"
	"slices"
	"testing"

	"github.com/zolanx/drivevision/internal/config"
)

func schemaTestStore(t *testing.T) *Store {
	t.Helper()
	dir := t.TempDir()
	db, err := Open(&config.Config{DataDir: dir, SQLitePath: filepath.Join(dir, "test.db")})
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestInspectSchemaReportsFreshAndMigratedStates(t *testing.T) {
	db := schemaTestStore(t)
	ctx := context.Background()
	known, err := db.knownMigrations()
	if err != nil {
		t.Fatalf("known migrations: %v", err)
	}
	if len(known) == 0 {
		t.Fatal("no embedded sqlite migrations found")
	}
	state, err := db.InspectSchema(ctx)
	if err != nil {
		t.Fatalf("inspect fresh schema: %v", err)
	}
	if state.Initialized || len(state.Unknown) != 0 || !slices.Equal(state.Pending, known) {
		t.Fatalf("fresh schema state = %+v", state)
	}
	if err := db.Migrate(ctx); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	state, err = db.InspectSchema(ctx)
	if err != nil {
		t.Fatalf("inspect migrated schema: %v", err)
	}
	if !state.Initialized || len(state.Pending) != 0 || len(state.Unknown) != 0 {
		t.Fatalf("migrated schema state = %+v", state)
	}
	if len(state.Applied) != len(known) {
		t.Fatalf("applied migrations = %d, want %d", len(state.Applied), len(known))
	}
}

func TestInspectSchemaDetectsNewerApplicationMigrations(t *testing.T) {
	db := schemaTestStore(t)
	ctx := context.Background()
	if err := db.Migrate(ctx); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if err := db.DB.Exec(
		"INSERT INTO schema_migrations (version, applied_at) VALUES (?, CURRENT_TIMESTAMP)",
		"9999_future_feature.sql",
	).Error; err != nil {
		t.Fatalf("insert future migration: %v", err)
	}
	state, err := db.InspectSchema(ctx)
	if err != nil {
		t.Fatalf("inspect schema: %v", err)
	}
	if !slices.Equal(state.Unknown, []string{"9999_future_feature.sql"}) {
		t.Fatalf("unknown migrations = %v, want [9999_future_feature.sql]", state.Unknown)
	}
	if len(state.Pending) != 0 {
		t.Fatalf("pending migrations = %v, want none", state.Pending)
	}
}

func TestInspectSchemaIgnoresLegacyAliases(t *testing.T) {
	db := schemaTestStore(t)
	ctx := context.Background()
	if err := db.Migrate(ctx); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if err := db.DB.Exec(
		"INSERT INTO schema_migrations (version, applied_at) VALUES (?, CURRENT_TIMESTAMP)",
		"0001_init.sql",
	).Error; err != nil {
		t.Fatalf("insert legacy alias: %v", err)
	}
	state, err := db.InspectSchema(ctx)
	if err != nil {
		t.Fatalf("inspect schema: %v", err)
	}
	if len(state.Unknown) != 0 {
		t.Fatalf("legacy alias treated as newer migration: %v", state.Unknown)
	}
}

func TestInspectSchemaReadsLegacyNameColumn(t *testing.T) {
	db := schemaTestStore(t)
	ctx := context.Background()
	if err := db.DB.Exec(`CREATE TABLE schema_migrations (
		name TEXT PRIMARY KEY,
		applied_at DATETIME NOT NULL
	)`).Error; err != nil {
		t.Fatalf("create legacy schema_migrations: %v", err)
	}
	if err := db.DB.Exec(
		"INSERT INTO schema_migrations (name, applied_at) VALUES (?, CURRENT_TIMESTAMP)",
		"0001_init.sql",
	).Error; err != nil {
		t.Fatalf("insert legacy migration: %v", err)
	}
	state, err := db.InspectSchema(ctx)
	if err != nil {
		t.Fatalf("inspect legacy schema: %v", err)
	}
	if !state.Initialized || len(state.Unknown) != 0 {
		t.Fatalf("legacy schema state = %+v", state)
	}
	if !slices.Equal(state.Applied, []string{"0001_init.sql"}) {
		t.Fatalf("applied = %v", state.Applied)
	}
}
