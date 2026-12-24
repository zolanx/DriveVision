package backup

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/store"
)

func restorePathsFrom(options Options) RestorePaths {
	return RestorePaths{
		DataDir:       options.DataDir,
		SQLitePath:    options.SQLitePath,
		SecretKeyPath: options.SecretKeyPath,
		AvatarDir:     options.AvatarDir,
		PluginDir:     options.PluginDir,
	}
}

func queryLiveNotes(t *testing.T, paths RestorePaths) []string {
	t.Helper()
	db, err := store.Open(&config.Config{DataDir: paths.DataDir, SQLitePath: paths.SQLitePath})
	if err != nil {
		t.Fatalf("open live store: %v", err)
	}
	defer db.Close()
	sqlDB, err := db.DB.DB()
	if err != nil {
		t.Fatalf("live sql db: %v", err)
	}
	rows, err := sqlDB.Query(`SELECT note FROM backup_probe ORDER BY id`)
	if err != nil {
		t.Fatalf("query live notes: %v", err)
	}
	defer rows.Close()
	var notes []string
	for rows.Next() {
		var note string
		if err := rows.Scan(&note); err != nil {
			t.Fatalf("scan live note: %v", err)
		}
		notes = append(notes, note)
	}
	return notes
}

func readFixtureFile(t *testing.T, path string) string {
	t.Helper()
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return string(body)
}

func writeCustomBackup(t *testing.T, destination string, entries map[string][]byte, password string) {
	t.Helper()
	file, err := os.Create(destination)
	if err != nil {
		t.Fatalf("create custom backup: %v", err)
	}
	encrypted, err := newEncryptWriter(file, password)
	if err != nil {
		t.Fatalf("new encrypt writer: %v", err)
	}
	compressed := gzip.NewWriter(encrypted)
	archive := tar.NewWriter(compressed)
	for name, body := range entries {
		header := &tar.Header{Name: name, Mode: 0o600, Size: int64(len(body)), Typeflag: tar.TypeReg}
		if err := archive.WriteHeader(header); err != nil {
			t.Fatalf("write custom header %s: %v", name, err)
		}
		if _, err := archive.Write(body); err != nil {
			t.Fatalf("write custom body %s: %v", name, err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatalf("close custom tar: %v", err)
	}
	if err := compressed.Close(); err != nil {
		t.Fatalf("close custom gzip: %v", err)
	}
	if err := encrypted.Close(); err != nil {
		t.Fatalf("close custom encryption: %v", err)
	}
	if err := file.Close(); err != nil {
		t.Fatalf("close custom backup file: %v", err)
	}
}

func TestStageExtractsAndValidatesBackup(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	result, err := Create(context.Background(), sqlDB, options)
	if err != nil {
		t.Fatalf("create backup: %v", err)
	}
	parent := filepath.Join(t.TempDir(), "backups")
	staged, err := Stage(context.Background(), result.Path, options.Password, parent)
	if err != nil {
		t.Fatalf("stage backup: %v", err)
	}
	defer os.RemoveAll(staged.Dir)
	if staged.Manifest.Format != currentFormat {
		t.Fatalf("staged manifest = %+v", staged.Manifest)
	}
	for _, name := range []string{
		"manifest.json", "drivevision.db", "secret.key",
		"avatars/a.png", "plugins/demo/1.0.0/manifest.json",
	} {
		if _, err := os.Stat(filepath.Join(staged.Dir, filepath.FromSlash(name))); err != nil {
			t.Fatalf("staged file %s missing: %v", name, err)
		}
	}
	if _, err := os.Stat(filepath.Join(staged.Dir, "api-token")); !os.IsNotExist(err) {
		t.Fatalf("staged restore must not contain api-token: %v", err)
	}
	entries, err := os.ReadDir(parent)
	if err != nil {
		t.Fatalf("read staging parent: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("staging parent entries = %d, want 1", len(entries))
	}
}

func TestStageRejectsWrongPasswordAndCorruptFiles(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	result, err := Create(context.Background(), sqlDB, options)
	if err != nil {
		t.Fatalf("create backup: %v", err)
	}
	parent := t.TempDir()
	if _, err := Stage(context.Background(), result.Path, "definitely wrong password", parent); !errors.Is(err, ErrInvalidPassword) {
		t.Fatalf("wrong password stage error = %v, want ErrInvalidPassword", err)
	}
	entries, _ := os.ReadDir(parent)
	if len(entries) != 0 {
		t.Fatalf("failed stage left files: %v", entries)
	}

	raw, err := os.ReadFile(result.Path)
	if err != nil {
		t.Fatalf("read backup: %v", err)
	}
	corrupt := append([]byte(nil), raw...)
	corrupt[len(corrupt)-20] ^= 0xff
	corruptPath := filepath.Join(t.TempDir(), "corrupt.dvbackup")
	if err := os.WriteFile(corruptPath, corrupt, 0o600); err != nil {
		t.Fatalf("write corrupt backup: %v", err)
	}
	if _, err := Stage(context.Background(), corruptPath, options.Password, parent); err == nil {
		t.Fatal("corrupt backup was staged")
	}

	newer := append([]byte(nil), raw...)
	newer[8] = 0
	newer[9] = currentFormat + 1
	newerPath := filepath.Join(t.TempDir(), "newer.dvbackup")
	if err := os.WriteFile(newerPath, newer, 0o600); err != nil {
		t.Fatalf("write newer backup: %v", err)
	}
	if _, err := Stage(context.Background(), newerPath, options.Password, parent); !errors.Is(err, ErrUnsupportedVersion) {
		t.Fatalf("newer format stage error = %v, want ErrUnsupportedVersion", err)
	}

	foreignPath := filepath.Join(t.TempDir(), "foreign.dvbackup")
	if err := os.WriteFile(foreignPath, []byte("not a backup"), 0o600); err != nil {
		t.Fatalf("write foreign file: %v", err)
	}
	if _, err := Stage(context.Background(), foreignPath, options.Password, parent); !errors.Is(err, ErrNotBackup) {
		t.Fatalf("foreign stage error = %v, want ErrNotBackup", err)
	}
	entries, _ = os.ReadDir(parent)
	if len(entries) != 0 {
		t.Fatalf("failed stages left files: %v", entries)
	}
}

func TestStageRejectsInvalidArchiveContent(t *testing.T) {
	const password = "correct horse battery"
	validManifest := []byte(`{"format":1,"appVersion":"1.10.0","database":"drivevision.db","secretKey":"secret.key"}`)
	validSecret := []byte(strings.Repeat("ab", 32) + "\n")
	parent := t.TempDir()

	missingManifest := filepath.Join(t.TempDir(), "missing-manifest.dvbackup")
	writeCustomBackup(t, missingManifest, map[string][]byte{
		"drivevision.db": []byte("SQLite format 3\x00"),
		"secret.key":     validSecret,
	}, password)
	if _, err := Stage(context.Background(), missingManifest, password, parent); err == nil || !strings.Contains(err.Error(), "manifest.json") {
		t.Fatalf("missing manifest error = %v", err)
	}

	missingSecret := filepath.Join(t.TempDir(), "missing-secret.dvbackup")
	writeCustomBackup(t, missingSecret, map[string][]byte{
		"manifest.json":  validManifest,
		"drivevision.db": []byte("SQLite format 3\x00"),
	}, password)
	if _, err := Stage(context.Background(), missingSecret, password, parent); err == nil || !strings.Contains(err.Error(), "secret.key") {
		t.Fatalf("missing secret error = %v", err)
	}

	badDatabase := filepath.Join(t.TempDir(), "bad-database.dvbackup")
	writeCustomBackup(t, badDatabase, map[string][]byte{
		"manifest.json":  validManifest,
		"secret.key":     validSecret,
		"drivevision.db": []byte("not a sqlite database"),
	}, password)
	if _, err := Stage(context.Background(), badDatabase, password, parent); err == nil {
		t.Fatal("invalid database was staged")
	}

	traversal := filepath.Join(t.TempDir(), "traversal.dvbackup")
	writeCustomBackup(t, traversal, map[string][]byte{
		"manifest.json":          validManifest,
		"secret.key":             validSecret,
		"drivevision.db":         []byte("SQLite format 3\x00"),
		"avatars/../../evil.txt": []byte("evil"),
	}, password)
	if _, err := Stage(context.Background(), traversal, password, parent); err == nil {
		t.Fatal("path traversal entry was staged")
	}

	entries, _ := os.ReadDir(parent)
	if len(entries) != 0 {
		t.Fatalf("failed stages left files: %v", entries)
	}
}

func TestApplyStagedReplacesLiveData(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	backupResult, err := Create(context.Background(), sqlDB, options)
	if err != nil {
		t.Fatalf("create backup: %v", err)
	}
	// Move live data to a different state after the backup.
	if _, err := sqlDB.Exec(`INSERT INTO backup_probe (id, note) VALUES (2, 'second')`); err != nil {
		t.Fatalf("insert live row: %v", err)
	}
	writeFixtureFile(t, options.SecretKeyPath, "changed-secret\n")
	writeFixtureFile(t, filepath.Join(options.AvatarDir, "a.png"), "changed-avatar")
	writeFixtureFile(t, filepath.Join(options.AvatarDir, "live-only.png"), "live-only")
	writeFixtureFile(t, filepath.Join(options.PluginDir, "live-plugin", "1.0.0", "main.wasm"), "live-plugin")
	if err := sqlDB.Close(); err != nil {
		t.Fatalf("close live database: %v", err)
	}

	paths := restorePathsFrom(options)
	staged, err := Stage(context.Background(), backupResult.Path, options.Password, filepath.Join(paths.DataDir, "backups"))
	if err != nil {
		t.Fatalf("stage backup: %v", err)
	}
	defer os.RemoveAll(staged.Dir)
	if err := ApplyStaged(context.Background(), staged.Dir, paths); err != nil {
		t.Fatalf("apply staged restore: %v", err)
	}
	notes := queryLiveNotes(t, paths)
	if len(notes) != 1 || notes[0] != "first" {
		t.Fatalf("live notes after restore = %v, want [first]", notes)
	}
	if got := strings.TrimSpace(readFixtureFile(t, options.SecretKeyPath)); got != fixtureSecretKey {
		t.Fatalf("secret key after restore = %q", got)
	}
	if got := readFixtureFile(t, filepath.Join(options.AvatarDir, "a.png")); got != "avatar-a" {
		t.Fatalf("avatar after restore = %q", got)
	}
	if _, err := os.Stat(filepath.Join(options.AvatarDir, "live-only.png")); !os.IsNotExist(err) {
		t.Fatalf("restore did not replace avatars dir: %v", err)
	}
	if _, err := os.Stat(filepath.Join(options.PluginDir, "live-plugin")); !os.IsNotExist(err) {
		t.Fatalf("restore did not replace plugins dir: %v", err)
	}
	if _, err := os.Stat(filepath.Join(options.PluginDir, "demo", "1.0.0", "main.wasm")); err != nil {
		t.Fatalf("restored plugin missing: %v", err)
	}
}

func TestFailedApplyRollsBackFromPreRestoreSnapshot(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	backupResult, err := Create(context.Background(), sqlDB, options)
	if err != nil {
		t.Fatalf("create backup: %v", err)
	}
	if _, err := sqlDB.Exec(`INSERT INTO backup_probe (id, note) VALUES (2, 'second')`); err != nil {
		t.Fatalf("insert live row: %v", err)
	}
	writeFixtureFile(t, options.SecretKeyPath, "changed-secret\n")
	writeFixtureFile(t, filepath.Join(options.AvatarDir, "a.png"), "changed-avatar")
	writeFixtureFile(t, filepath.Join(options.AvatarDir, "live-only.png"), "live-only")
	if err := sqlDB.Close(); err != nil {
		t.Fatalf("close live database: %v", err)
	}
	paths := restorePathsFrom(options)
	snapshotDir, err := SnapshotCurrent(paths)
	if err != nil {
		t.Fatalf("snapshot current: %v", err)
	}
	if !strings.HasPrefix(snapshotDir, filepath.Join(options.DataDir, "backups", "pre-restore")) {
		t.Fatalf("snapshot dir = %q, want under backups/pre-restore", snapshotDir)
	}

	staged, err := Stage(context.Background(), backupResult.Path, options.Password, filepath.Join(paths.DataDir, "backups"))
	if err != nil {
		t.Fatalf("stage backup: %v", err)
	}
	defer os.RemoveAll(staged.Dir)
	if err := os.RemoveAll(filepath.Join(staged.Dir, "plugins")); err != nil {
		t.Fatalf("remove staged plugins: %v", err)
	}
	err = ApplyStaged(context.Background(), staged.Dir, paths)
	var stepErr *StepError
	if !errors.As(err, &stepErr) || stepErr.Step != "替换插件" {
		t.Fatalf("apply error = %v, want step error at 替换插件", err)
	}

	if err := Rollback(snapshotDir, paths); err != nil {
		t.Fatalf("rollback: %v", err)
	}
	notes := queryLiveNotes(t, paths)
	if len(notes) != 2 || notes[0] != "first" || notes[1] != "second" {
		t.Fatalf("live notes after rollback = %v, want [first second]", notes)
	}
	if got := strings.TrimSpace(readFixtureFile(t, options.SecretKeyPath)); got != "changed-secret" {
		t.Fatalf("secret key after rollback = %q", got)
	}
	if got := readFixtureFile(t, filepath.Join(options.AvatarDir, "a.png")); got != "changed-avatar" {
		t.Fatalf("avatar after rollback = %q", got)
	}
	if _, err := os.Stat(filepath.Join(options.AvatarDir, "live-only.png")); err != nil {
		t.Fatalf("rollback did not restore live-only avatar: %v", err)
	}
	if _, err := os.Stat(filepath.Join(options.PluginDir, "demo", "1.0.0", "main.wasm")); err != nil {
		t.Fatalf("rollback did not restore plugin: %v", err)
	}
}
