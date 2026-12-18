package api

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/applog"
)

func TestLogsSnapshotAndFilters(t *testing.T) {
	server, cfg := testServer(t)
	writer, err := applog.NewWriter(filepath.Join(cfg.DataDir, "logs"))
	if err != nil {
		t.Fatalf("new writer: %v", err)
	}
	writer.SetConsole(nil)
	writer.WriteRecord(applog.Record{At: time.Now(), Level: applog.LevelInfo, Scope: "inspection", Message: "巡检开始 runId=1", TaskType: "inspection", TaskID: 1})
	writer.WriteRecord(applog.Record{At: time.Now(), Level: applog.LevelError, Scope: "system", Message: "系统错误"})

	get := func(query string) applog.Snapshot {
		t.Helper()
		request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/logs"+query, nil)
		request.Header.Set("Authorization", "Bearer "+cfg.APIToken)
		response, err := server.Client().Do(request)
		if err != nil {
			t.Fatalf("logs request: %v", err)
		}
		defer response.Body.Close()
		if response.StatusCode != http.StatusOK {
			t.Fatalf("logs status = %d", response.StatusCode)
		}
		var snapshot applog.Snapshot
		if err := json.NewDecoder(response.Body).Decode(&snapshot); err != nil {
			t.Fatalf("decode snapshot: %v", err)
		}
		return snapshot
	}

	snapshot := get("")
	if snapshot.Counts.Info != 1 || snapshot.Counts.Error != 1 {
		t.Fatalf("unexpected counts: %+v", snapshot.Counts)
	}
	if len(snapshot.Entries) != 2 || snapshot.Cursor == "" {
		t.Fatalf("unexpected snapshot: %+v", snapshot)
	}
	filtered := get("?level=error")
	if len(filtered.Entries) != 1 || filtered.Entries[0].Message != "系统错误" {
		t.Fatalf("unexpected filtered entries: %+v", filtered.Entries)
	}
	task := get("?taskType=inspection&taskId=1")
	if len(task.Entries) != 1 || task.Entries[0].TaskType != "inspection" {
		t.Fatalf("unexpected task entries: %+v", task.Entries)
	}

	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/logs?taskType=unknown&taskId=1", nil)
	request.Header.Set("Authorization", "Bearer "+cfg.APIToken)
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatalf("invalid task request: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("invalid task status = %d, want 400", response.StatusCode)
	}
}

func TestLogStreamPushesNewEntries(t *testing.T) {
	server, cfg := testServer(t)
	logDir := filepath.Join(cfg.DataDir, "logs")
	writer, err := applog.NewWriter(logDir)
	if err != nil {
		t.Fatalf("new writer: %v", err)
	}
	writer.SetConsole(nil)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	request, _ := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+"/api/logs/stream", nil)
	request.Header.Set("Authorization", "Bearer "+cfg.APIToken)
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatalf("stream request: %v", err)
	}
	defer response.Body.Close()
	if contentType := response.Header.Get("Content-Type"); !strings.HasPrefix(contentType, "text/event-stream") {
		t.Fatalf("content type = %q", contentType)
	}
	lines := make(chan string, 16)
	go func() {
		scanner := bufio.NewScanner(response.Body)
		for scanner.Scan() {
			lines <- scanner.Text()
		}
		close(lines)
	}()
	waitForLine := func(prefix string) string {
		t.Helper()
		deadline := time.After(3 * time.Second)
		for {
			select {
			case line, ok := <-lines:
				if !ok {
					t.Fatal("stream closed before expected line")
				}
				if strings.HasPrefix(line, prefix) {
					return line
				}
			case <-deadline:
				t.Fatalf("timed out waiting for %q", prefix)
			}
		}
	}
	waitForLine(": connected")
	writer.WriteRecord(applog.Record{At: time.Now(), Level: applog.LevelInfo, Scope: "system", Message: "streamed entry"})
	dataLine := waitForLine("data: ")
	var payload struct {
		Entries []applog.Entry `json:"entries"`
		Cursor  string         `json:"cursor"`
	}
	if err := json.Unmarshal([]byte(strings.TrimPrefix(dataLine, "data: ")), &payload); err != nil {
		t.Fatalf("decode stream payload: %v", err)
	}
	if len(payload.Entries) != 1 || payload.Entries[0].Message != "streamed entry" || payload.Cursor == "" {
		t.Fatalf("unexpected stream payload: %+v", payload)
	}
	cancel()
}
