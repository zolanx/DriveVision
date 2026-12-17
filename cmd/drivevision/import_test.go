package main

import (
	"context"
	"path/filepath"
	"testing"
)

func TestCopyTableSkipsColumnsMissingFromTarget(t *testing.T) {
	dir := t.TempDir()
	source, _, err := openImportDatabase(filepath.Join(dir, "source.db"))
	if err != nil {
		t.Fatalf("open source: %v", err)
	}
	sourceSQL, _ := source.DB()
	defer sourceSQL.Close()
	target, _, err := openImportDatabase(filepath.Join(dir, "target.db"))
	if err != nil {
		t.Fatalf("open target: %v", err)
	}
	targetSQL, _ := target.DB()
	defer targetSQL.Close()
	if err := source.Exec(`CREATE TABLE app_setting (
		id INTEGER PRIMARY KEY,
		key TEXT NOT NULL,
		value_json TEXT NOT NULL,
		created_at DATETIME,
		updated_at DATETIME
	)`).Error; err != nil {
		t.Fatalf("create source table: %v", err)
	}
	if err := target.Exec(`CREATE TABLE app_setting (
		key TEXT PRIMARY KEY,
		value_json TEXT NOT NULL,
		created_at DATETIME,
		updated_at DATETIME
	)`).Error; err != nil {
		t.Fatalf("create target table: %v", err)
	}
	if err := source.Exec(`INSERT INTO app_setting (id,key,value_json,created_at,updated_at)
		VALUES (9,'siteName','"盘影"',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`).Error; err != nil {
		t.Fatalf("seed source: %v", err)
	}
	copied, err := copyTable(context.Background(), source, "sqlite", target, "sqlite", "app_setting")
	if err != nil {
		t.Fatalf("copy table: %v", err)
	}
	if copied != 1 {
		t.Fatalf("copied = %d, want 1", copied)
	}
	var value string
	if err := target.Raw("SELECT value_json FROM app_setting WHERE key = 'siteName'").Scan(&value).Error; err != nil {
		t.Fatalf("read target: %v", err)
	}
	if value != `"盘影"` {
		t.Fatalf("value = %q", value)
	}
}
