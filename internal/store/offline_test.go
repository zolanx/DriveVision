package store

import (
	"slices"
	"testing"
)

func TestOfflineMigrationIsReentrant(t *testing.T) {
	db := schemaTestStore(t)
	ctx := t.Context()
	for range 2 {
		if err := db.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	state, err := db.InspectSchema(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(state.Applied, "0011_offline.sql") || len(state.Pending) != 0 {
		t.Fatalf("offline migration missing: %+v", state)
	}
	for _, model := range []any{&OfflineBatch{}, &OfflineItem{}, &OfflineTarget{}, &OfflineFile{}, &OfflineLog{}} {
		if !db.DB.Migrator().HasTable(model) {
			t.Fatalf("missing %T", model)
		}
	}
}

func TestOfflineMigrationArchivesLegacyTables(t *testing.T) {
	db := schemaTestStore(t)
	ctx := t.Context()
	statements := []string{
		`CREATE TABLE schema_migrations (
			version TEXT PRIMARY KEY,
			applied_at DATETIME NOT NULL
		)`,
		`INSERT INTO schema_migrations (version, applied_at) VALUES
			('0009_offline_download.sql', CURRENT_TIMESTAMP),
			('0010_offline_cancel_phase.sql', CURRENT_TIMESTAMP)`,
		`CREATE TABLE offline_batch (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			request_key TEXT,
			created_at DATETIME NOT NULL,
			updated_at DATETIME NOT NULL
		)`,
		`CREATE TABLE offline_item (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			batch_id INTEGER NOT NULL,
			dedup_key TEXT NOT NULL
		)`,
		`INSERT INTO offline_batch (request_key, created_at, updated_at)
			VALUES ('legacy-request', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
		`INSERT INTO offline_item (batch_id, dedup_key)
			VALUES (1, 'legacy-item')`,
	}
	for _, statement := range statements {
		if err := db.DB.Exec(statement).Error; err != nil {
			t.Fatalf("seed legacy offline schema: %v", err)
		}
	}

	if err := db.Migrate(ctx); err != nil {
		t.Fatalf("migrate legacy offline schema: %v", err)
	}
	if !db.DB.Migrator().HasColumn("offline_batch", "request_id") {
		t.Fatal("new offline_batch schema was not created")
	}
	for table, want := range map[string]int64{"offline_batch_legacy": 1, "offline_item_legacy": 1} {
		var count int64
		if err := db.DB.Raw("SELECT COUNT(*) FROM " + table).Scan(&count).Error; err != nil {
			t.Fatalf("read legacy backup %s: %v", table, err)
		}
		if count != want {
			t.Fatalf("legacy backup %s rows = %d, want %d", table, count, want)
		}
	}
	state, err := db.InspectSchema(ctx)
	if err != nil {
		t.Fatalf("inspect migrated schema: %v", err)
	}
	if len(state.Pending) != 0 || len(state.Unknown) != 0 || !slices.Contains(state.Applied, "0011_offline.sql") {
		t.Fatalf("migrated schema state = %+v", state)
	}
}
