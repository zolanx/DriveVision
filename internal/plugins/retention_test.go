package plugins

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

func TestCleanupExpiredPluginData(t *testing.T) {
	manager, db, _ := testManager(t)
	ctx := context.Background()
	body := buildPackage(t)
	if _, err := manager.Install(ctx, bytes.NewReader(body), int64(len(body)), "upload"); err != nil {
		t.Fatalf("install: %v", err)
	}
	if err := db.PutPluginKV(ctx, "test-plugin", "records", "old", map[string]any{"value": 1}); err != nil {
		t.Fatalf("put old: %v", err)
	}
	if err := db.PutPluginKV(ctx, "test-plugin", "records", "new", map[string]any{"value": 2}); err != nil {
		t.Fatalf("put new: %v", err)
	}
	oldTime := time.Now().UTC().AddDate(0, 0, -31)
	if err := db.DB.Model(&store.PluginKV{}).
		Where("plugin_id = ? AND key = ?", "test-plugin", "old").
		Update("updated_at", oldTime).Error; err != nil {
		t.Fatalf("backdate: %v", err)
	}
	removed, err := manager.CleanupExpiredData(ctx)
	if err != nil {
		t.Fatalf("cleanup: %v", err)
	}
	if removed != 1 {
		t.Fatalf("expected one removed row, got %d", removed)
	}
	if _, err := db.GetPluginKV(ctx, "test-plugin", "records", "old"); err == nil {
		t.Fatal("old value still exists")
	}
	if _, err := db.GetPluginKV(ctx, "test-plugin", "records", "new"); err != nil {
		t.Fatalf("new value was removed: %v", err)
	}
}
