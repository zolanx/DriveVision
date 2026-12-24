package backup

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func upgradeSnapshotDirs(t *testing.T, dataDir string) []string {
	t.Helper()
	root := filepath.Join(dataDir, "backups", preUpgradeDirName)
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

func TestSnapshotForUpgradeKeepsLatestThree(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	paths := restorePathsFrom(options)
	var created []string
	for index := 0; index < 4; index++ {
		dir, err := SnapshotForUpgrade(context.Background(), sqlDB, paths)
		if err != nil {
			t.Fatalf("snapshot %d: %v", index, err)
		}
		created = append(created, dir)
		time.Sleep(2 * time.Millisecond)
	}
	dirs := upgradeSnapshotDirs(t, options.DataDir)
	if len(dirs) != upgradeSnapshotKeep {
		t.Fatalf("upgrade snapshots = %d, want %d", len(dirs), upgradeSnapshotKeep)
	}
	if _, err := os.Stat(created[0]); !os.IsNotExist(err) {
		t.Fatalf("oldest upgrade snapshot was not pruned: %v", err)
	}
	for _, dir := range created[1:] {
		for _, name := range []string{databaseEntry, secretKeyEntry, snapshotMetadata, "avatars/a.png", "plugins/demo/1.0.0/main.wasm"} {
			if _, err := os.Stat(filepath.Join(dir, filepath.FromSlash(name))); err != nil {
				t.Fatalf("upgrade snapshot %s missing %s: %v", dir, name, err)
			}
		}
		if _, err := os.Stat(filepath.Join(dir, "api-token")); !os.IsNotExist(err) {
			t.Fatalf("upgrade snapshot must not contain api-token: %v", err)
		}
	}
	newest := filepath.Join(dirs[len(dirs)-1], databaseEntry)
	body, err := os.ReadFile(newest)
	if err != nil {
		t.Fatalf("read newest snapshot database: %v", err)
	}
	if notes := snapshotNotes(t, body); len(notes) != 1 || notes[0] != "first" {
		t.Fatalf("newest snapshot notes = %v, want [first]", notes)
	}
}

func TestSnapshotForUpgradeFailureKeepsExistingSnapshots(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	paths := restorePathsFrom(options)
	for index := 0; index < upgradeSnapshotKeep; index++ {
		if _, err := SnapshotForUpgrade(context.Background(), sqlDB, paths); err != nil {
			t.Fatalf("snapshot %d: %v", index, err)
		}
		time.Sleep(2 * time.Millisecond)
	}
	if err := sqlDB.Close(); err != nil {
		t.Fatalf("close database: %v", err)
	}
	if _, err := SnapshotForUpgrade(context.Background(), sqlDB, paths); err == nil {
		t.Fatal("snapshot with closed database succeeded")
	}
	if dirs := upgradeSnapshotDirs(t, options.DataDir); len(dirs) != upgradeSnapshotKeep {
		t.Fatalf("existing snapshots changed after failure: %d", len(dirs))
	}
	entries, err := os.ReadDir(filepath.Join(options.DataDir, "backups", preUpgradeDirName))
	if err != nil {
		t.Fatalf("read pre-upgrade dir: %v", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".") {
			t.Fatalf("failed snapshot left temporary directory %s", entry.Name())
		}
	}
}

func TestRollbackRestoresUpgradeSnapshot(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	paths := restorePathsFrom(options)
	snapshotDir, err := SnapshotForUpgrade(context.Background(), sqlDB, paths)
	if err != nil {
		t.Fatalf("snapshot for upgrade: %v", err)
	}
	if _, err := sqlDB.Exec(`INSERT INTO backup_probe (id, note) VALUES (2, 'second')`); err != nil {
		t.Fatalf("insert second row: %v", err)
	}
	if err := sqlDB.Close(); err != nil {
		t.Fatalf("close database: %v", err)
	}
	if err := Rollback(snapshotDir, paths); err != nil {
		t.Fatalf("rollback upgrade snapshot: %v", err)
	}
	notes := queryLiveNotes(t, paths)
	if len(notes) != 1 || notes[0] != "first" {
		t.Fatalf("live notes after rollback = %v, want [first]", notes)
	}
}
