package applog

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWriteRecordWritesGlobalAndTaskFiles(t *testing.T) {
	dir := t.TempDir()
	writer, err := NewWriter(dir)
	if err != nil {
		t.Fatalf("new writer: %v", err)
	}
	writer.SetConsole(nil)
	at := time.Date(2026, 12, 18, 13, 46, 34, 123000000, time.Local)
	writer.WriteRecord(Record{
		At: at, Level: LevelInfo, Scope: "inspection",
		Message: "开始执行巡检。 runId=12", TaskType: "inspection", TaskID: 12,
	})

	global, err := os.ReadFile(filepath.Join(dir, "drivevision.log"))
	if err != nil {
		t.Fatalf("read global log: %v", err)
	}
	want := "[INFO] 2026-12-18 13:46:34.123 [inspection] [task=inspection:12] - 开始执行巡检。 runId=12"
	if strings.TrimSpace(string(global)) != want {
		t.Fatalf("global log = %q, want %q", strings.TrimSpace(string(global)), want)
	}
	task, err := os.ReadFile(filepath.Join(dir, "tasks", "inspection", "12.log"))
	if err != nil {
		t.Fatalf("read task log: %v", err)
	}
	if strings.TrimSpace(string(task)) != want {
		t.Fatalf("task log = %q, want %q", strings.TrimSpace(string(task)), want)
	}
}

func TestSnapshotFiltersAndCounts(t *testing.T) {
	dir := t.TempDir()
	writer, err := NewWriter(dir)
	if err != nil {
		t.Fatalf("new writer: %v", err)
	}
	writer.SetConsole(nil)
	now := time.Now()
	writer.WriteRecord(Record{At: now, Level: LevelInfo, Scope: "inspection", Message: "one", TaskType: "inspection", TaskID: 7})
	writer.WriteRecord(Record{At: now, Level: LevelWarning, Scope: "inspection", Message: "two", TaskType: "inspection", TaskID: 7})
	writer.WriteRecord(Record{At: now, Level: LevelError, Scope: "system", Message: "three"})
	legacy, err := os.OpenFile(filepath.Join(dir, "drivevision.log"), os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatalf("open global log: %v", err)
	}
	_, _ = legacy.WriteString("legacy line without structure\n")
	_ = legacy.Close()

	snapshot, err := writer.Snapshot(Query{})
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	if snapshot.Counts.Info != 1 || snapshot.Counts.Warning != 1 || snapshot.Counts.Error != 1 {
		t.Fatalf("unexpected counts: %+v", snapshot.Counts)
	}
	if len(snapshot.Entries) != 4 || !snapshot.Entries[0].Raw {
		t.Fatalf("unexpected entries: %+v", snapshot.Entries)
	}

	filtered, err := writer.Snapshot(Query{Level: LevelWarning})
	if err != nil {
		t.Fatalf("filtered snapshot: %v", err)
	}
	if len(filtered.Entries) != 1 || filtered.Entries[0].Message != "two" {
		t.Fatalf("unexpected filtered entries: %+v", filtered.Entries)
	}
	if filtered.Counts.Info != 1 || filtered.Counts.Warning != 1 {
		t.Fatalf("counts should include all parsed lines: %+v", filtered.Counts)
	}

	taskSnapshot, err := writer.Snapshot(Query{TaskType: "inspection", TaskID: 7})
	if err != nil {
		t.Fatalf("task snapshot: %v", err)
	}
	if len(taskSnapshot.Entries) != 2 || taskSnapshot.Entries[0].TaskType != "inspection" {
		t.Fatalf("unexpected task entries: %+v", taskSnapshot.Entries)
	}
}

func TestFollowEmitsNewLines(t *testing.T) {
	dir := t.TempDir()
	writer, err := NewWriter(dir)
	if err != nil {
		t.Fatalf("new writer: %v", err)
	}
	writer.SetConsole(nil)
	writer.WriteRecord(Record{Level: LevelInfo, Scope: "system", Message: "before"})
	snapshot, err := writer.Snapshot(Query{})
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	received := make(chan []Entry, 1)
	done := make(chan error, 1)
	go func() {
		done <- writer.Follow(ctx, Query{}, snapshot.Cursor, func(entries []Entry, _ string) error {
			received <- entries
			return nil
		}, nil)
	}()
	time.Sleep(100 * time.Millisecond)
	writer.WriteRecord(Record{Level: LevelError, Scope: "system", Message: "after"})

	select {
	case entries := <-received:
		if len(entries) != 1 || entries[0].Message != "after" {
			t.Fatalf("unexpected streamed entries: %+v", entries)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for followed entry")
	}
	cancel()
	<-done
}

func TestRotationKeepsBackups(t *testing.T) {
	dir := t.TempDir()
	writer, err := NewWriter(dir)
	if err != nil {
		t.Fatalf("new writer: %v", err)
	}
	writer.SetConsole(nil)
	writer.maxBytes = 120
	writer.backups = 2
	for index := 0; index < 6; index++ {
		writer.WriteRecord(Record{Level: LevelInfo, Scope: "system", Message: strings.Repeat("x", 60)})
	}
	for _, name := range []string{"drivevision.log", "drivevision.log.1", "drivevision.log.2"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Fatalf("expected %s to exist: %v", name, err)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "drivevision.log.3")); !os.IsNotExist(err) {
		t.Fatalf("unexpected extra backup: %v", err)
	}
}
