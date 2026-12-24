package backup

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/store"
	"github.com/zolanx/drivevision/internal/version"
)

const fixtureSecretKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

func writeFixtureFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", path, err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func setupBackupFixture(t *testing.T) (*sql.DB, Options) {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{
		DataDir: dir, SQLitePath: filepath.Join(dir, "drivevision.db"),
		CredentialEncryptionKey: "backup-test-key",
	}
	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	sqlDB, err := db.DB.DB()
	if err != nil {
		t.Fatalf("sql db: %v", err)
	}
	if _, err := sqlDB.Exec(`CREATE TABLE backup_probe (id INTEGER PRIMARY KEY, note TEXT)`); err != nil {
		t.Fatalf("create probe table: %v", err)
	}
	if _, err := sqlDB.Exec(`INSERT INTO backup_probe (id, note) VALUES (1, 'first')`); err != nil {
		t.Fatalf("insert probe row: %v", err)
	}

	writeFixtureFile(t, filepath.Join(dir, "secret.key"), fixtureSecretKey+"\n")
	writeFixtureFile(t, filepath.Join(dir, "avatars", "a.png"), "avatar-a")
	writeFixtureFile(t, filepath.Join(dir, "avatars", "nested", "b.png"), "avatar-b")
	writeFixtureFile(t, filepath.Join(dir, "plugins", "demo", "1.0.0", "manifest.json"), `{"id":"demo"}`)
	writeFixtureFile(t, filepath.Join(dir, "plugins", "demo", "1.0.0", "main.wasm"), "wasm-bytes")
	writeFixtureFile(t, filepath.Join(dir, "plugins", ".install-temp", "partial.tmp"), "partial")
	writeFixtureFile(t, filepath.Join(dir, "logs", "app.log"), "log-line")
	writeFixtureFile(t, filepath.Join(dir, "cache", "cache.bin"), "cache")
	writeFixtureFile(t, filepath.Join(dir, "tmp", "tmp.bin"), "tmp")
	writeFixtureFile(t, filepath.Join(dir, "api-token"), "api-token-value")
	writeFixtureFile(t, filepath.Join(dir, "desktop.json"), `{"port":18480}`)

	return sqlDB, Options{
		DataDir:       dir,
		SQLitePath:    cfg.SQLitePath,
		SecretKeyPath: filepath.Join(dir, "secret.key"),
		AvatarDir:     filepath.Join(dir, "avatars"),
		PluginDir:     filepath.Join(dir, "plugins"),
		Destination:   filepath.Join(t.TempDir(), "backup"),
		Password:      testBackupPassword,
	}
}

func readArchiveEntries(t *testing.T, path, password string) map[string][]byte {
	t.Helper()
	archive, err := OpenArchive(path, password)
	if err != nil {
		t.Fatalf("open archive: %v", err)
	}
	defer archive.Close()
	entries := map[string][]byte{}
	for {
		header, err := archive.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatalf("read archive header: %v", err)
		}
		body, err := io.ReadAll(archive)
		if err != nil {
			t.Fatalf("read archive entry %s: %v", header.Name, err)
		}
		entries[header.Name] = body
	}
	return entries
}

func snapshotNotes(t *testing.T, snapshot []byte) []string {
	t.Helper()
	if len(snapshot) < 16 || string(snapshot[:16]) != "SQLite format 3\x00" {
		t.Fatal("database snapshot is not a SQLite database")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "snapshot.db")
	if err := os.WriteFile(path, snapshot, 0o600); err != nil {
		t.Fatalf("write snapshot: %v", err)
	}
	db, err := store.Open(&config.Config{DataDir: dir, SQLitePath: path})
	if err != nil {
		t.Fatalf("open snapshot: %v", err)
	}
	defer db.Close()
	sqlDB, err := db.DB.DB()
	if err != nil {
		t.Fatalf("snapshot sql db: %v", err)
	}
	rows, err := sqlDB.Query(`SELECT note FROM backup_probe ORDER BY id`)
	if err != nil {
		t.Fatalf("query snapshot: %v", err)
	}
	defer rows.Close()
	var notes []string
	for rows.Next() {
		var note string
		if err := rows.Scan(&note); err != nil {
			t.Fatalf("scan snapshot: %v", err)
		}
		notes = append(notes, note)
	}
	return notes
}

func TestCreateBackupWritesEncryptedArchiveWithExpectedEntries(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	result, err := Create(context.Background(), sqlDB, options)
	if err != nil {
		t.Fatalf("create backup: %v", err)
	}
	if filepath.Ext(result.Path) != BackupExtension {
		t.Fatalf("backup path = %q, want %s extension", result.Path, BackupExtension)
	}
	if result.Size <= headerLen {
		t.Fatalf("backup size = %d, want more than header", result.Size)
	}
	if time.Since(result.CreatedAt) > time.Minute {
		t.Fatalf("backup createdAt = %v", result.CreatedAt)
	}

	raw, err := os.ReadFile(result.Path)
	if err != nil {
		t.Fatalf("read backup: %v", err)
	}
	if string(raw[:8]) != backupMagic {
		t.Fatalf("backup magic = %q", raw[:8])
	}
	if got := binary.BigEndian.Uint16(raw[8:10]); got != currentFormat {
		t.Fatalf("backup version = %d, want %d", got, currentFormat)
	}
	if bytes.Contains(raw, []byte(fixtureSecretKey)) {
		t.Fatal("backup contains plaintext secret.key content")
	}
	if bytes.Contains(raw, []byte("SQLite format 3")) {
		t.Fatal("backup contains plaintext SQLite database")
	}

	entries := readArchiveEntries(t, result.Path, options.Password)
	required := []string{
		"manifest.json", "drivevision.db", "secret.key",
		"avatars/a.png", "avatars/nested/b.png",
		"plugins/demo/1.0.0/manifest.json", "plugins/demo/1.0.0/main.wasm",
	}
	for _, name := range required {
		if _, ok := entries[name]; !ok {
			t.Fatalf("backup is missing %s; entries: %v", name, mapKeys(entries))
		}
	}
	for _, name := range []string{"api-token", "desktop.json", "logs/app.log", "cache/cache.bin", "tmp/tmp.bin"} {
		if _, ok := entries[name]; ok {
			t.Fatalf("backup must exclude %s", name)
		}
	}
	for name := range entries {
		if strings.HasPrefix(name, "plugins/.install-temp") || strings.HasPrefix(name, "logs/") || strings.HasPrefix(name, "cache/") {
			t.Fatalf("backup must exclude temporary or cache entry %s", name)
		}
	}
	if string(entries["secret.key"]) != fixtureSecretKey+"\n" {
		t.Fatalf("secret.key entry = %q", entries["secret.key"])
	}

	var manifest Manifest
	if err := json.Unmarshal(entries["manifest.json"], &manifest); err != nil {
		t.Fatalf("decode manifest: %v", err)
	}
	if manifest.Format != currentFormat || manifest.AppVersion != version.Version ||
		manifest.Database != databaseEntry || manifest.SecretKey != secretKeyEntry {
		t.Fatalf("manifest = %+v", manifest)
	}
	notes := snapshotNotes(t, entries["drivevision.db"])
	if len(notes) != 1 || notes[0] != "first" {
		t.Fatalf("snapshot notes = %v, want [first]", notes)
	}
}

func TestCreateBackupSnapshotIsConsistentAndUnaffectedByLaterWrites(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	first, err := Create(context.Background(), sqlDB, options)
	if err != nil {
		t.Fatalf("create first backup: %v", err)
	}
	if _, err := sqlDB.Exec(`INSERT INTO backup_probe (id, note) VALUES (2, 'second')`); err != nil {
		t.Fatalf("insert second row: %v", err)
	}
	firstEntries := readArchiveEntries(t, first.Path, options.Password)
	if notes := snapshotNotes(t, firstEntries["drivevision.db"]); len(notes) != 1 || notes[0] != "first" {
		t.Fatalf("first snapshot notes = %v, want [first]", notes)
	}

	options.Destination = filepath.Join(t.TempDir(), "second")
	second, err := Create(context.Background(), sqlDB, options)
	if err != nil {
		t.Fatalf("create second backup: %v", err)
	}
	secondEntries := readArchiveEntries(t, second.Path, options.Password)
	notes := snapshotNotes(t, secondEntries["drivevision.db"])
	if len(notes) != 2 || notes[0] != "first" || notes[1] != "second" {
		t.Fatalf("second snapshot notes = %v, want [first second]", notes)
	}
}

func TestCreateBackupWrongPasswordCannotReadArchive(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	result, err := Create(context.Background(), sqlDB, options)
	if err != nil {
		t.Fatalf("create backup: %v", err)
	}
	archive, err := OpenArchive(result.Path, "definitely wrong password")
	if err == nil {
		defer archive.Close()
		_, err = io.ReadAll(archive)
	}
	if !errors.Is(err, ErrInvalidPassword) {
		t.Fatalf("wrong password error = %v, want ErrInvalidPassword", err)
	}
}

func TestCreateBackupReplacesExistingDestination(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	destination := options.Destination + BackupExtension
	writeFixtureFile(t, destination, "stale backup")
	result, err := Create(context.Background(), sqlDB, options)
	if err != nil {
		t.Fatalf("create backup over existing file: %v", err)
	}
	entries := readArchiveEntries(t, result.Path, options.Password)
	if _, ok := entries["drivevision.db"]; !ok {
		t.Fatal("replaced backup is missing drivevision.db")
	}
}

func TestCreateBackupFailureRemovesTemporaryFile(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	original := verifyBackupArchive
	verifyBackupArchive = func(string, string) error { return errors.New("simulated verify failure") }
	t.Cleanup(func() { verifyBackupArchive = original })

	if _, err := Create(context.Background(), sqlDB, options); err == nil {
		t.Fatal("expected backup failure")
	}
	dir := filepath.Dir(options.Destination)
	if _, err := os.Stat(options.Destination + BackupExtension); !os.IsNotExist(err) {
		t.Fatalf("failed backup left destination file: %v", err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read destination dir: %v", err)
	}
	if len(entries) != 0 {
		names := make([]string, 0, len(entries))
		for _, entry := range entries {
			names = append(names, entry.Name())
		}
		t.Fatalf("failed backup left temporary files: %v", names)
	}
}

func TestCreateBackupValidatesInputs(t *testing.T) {
	sqlDB, options := setupBackupFixture(t)
	short := options
	short.Password = "short"
	if _, err := Create(context.Background(), sqlDB, short); err == nil {
		t.Fatal("short password was accepted")
	}
	emptyDestination := options
	emptyDestination.Destination = "  "
	if _, err := Create(context.Background(), sqlDB, emptyDestination); err == nil {
		t.Fatal("empty destination was accepted")
	}
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := Create(cancelled, sqlDB, options); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled backup error = %v, want context.Canceled", err)
	}
	entries, err := os.ReadDir(filepath.Dir(options.Destination))
	if err != nil {
		t.Fatalf("read destination dir: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("invalid backup left files behind: %v", entries)
	}
}

func mapKeys(entries map[string][]byte) []string {
	names := make([]string, 0, len(entries))
	for name := range entries {
		names = append(names, name)
	}
	return names
}
