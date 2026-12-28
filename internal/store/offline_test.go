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
	if !slices.Contains(state.Applied, "0009_offline.sql") || len(state.Pending) != 0 {
		t.Fatalf("offline migration missing: %+v", state)
	}
	for _, model := range []any{&OfflineBatch{}, &OfflineItem{}, &OfflineTarget{}, &OfflineFile{}, &OfflineLog{}} {
		if !db.DB.Migrator().HasTable(model) {
			t.Fatalf("missing %T", model)
		}
	}
}
