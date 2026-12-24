package desktop

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDefaultNotificationPrefsEnableWarningsErrorsAndTaskCompletion(t *testing.T) {
	prefs := DefaultNotificationPrefs()
	if !prefs.Enabled || !prefs.Warning || !prefs.Error || !prefs.TaskComplete {
		t.Fatalf("default prefs = %+v, want all enabled", prefs)
	}
	cfg, err := LoadConfig(t.TempDir())
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if cfg.Notifications != prefs {
		t.Fatalf("config notifications = %+v, want %+v", cfg.Notifications, prefs)
	}
}

func TestNotificationPrefsPersist(t *testing.T) {
	dir := t.TempDir()
	want := NotificationPrefs{Enabled: true, Warning: false, Error: true, TaskComplete: false}
	if err := SaveNotificationPrefs(dir, want); err != nil {
		t.Fatalf("save notification prefs: %v", err)
	}
	cfg, err := LoadConfig(dir)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if cfg.Notifications != want {
		t.Fatalf("notifications = %+v, want %+v", cfg.Notifications, want)
	}
}

func TestLoadConfigWithoutNotificationPrefsUsesDefaults(t *testing.T) {
	dir := t.TempDir()
	body := `{"port":18481,"closeHintShown":true}`
	if err := os.WriteFile(filepath.Join(dir, "desktop.json"), []byte(body), 0o600); err != nil {
		t.Fatalf("write desktop.json: %v", err)
	}
	cfg, err := LoadConfig(dir)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if cfg.Notifications != DefaultNotificationPrefs() {
		t.Fatalf("notifications = %+v, want defaults", cfg.Notifications)
	}
	if cfg.Port != 18481 || !cfg.CloseHintShown {
		t.Fatalf("existing fields were not preserved: %+v", cfg)
	}
}

func TestNotificationWanted(t *testing.T) {
	all := DefaultNotificationPrefs()
	cases := []struct {
		name     string
		prefs    NotificationPrefs
		event    string
		severity string
		want     bool
	}{
		{"warning default", all, "inspection.failed", "warning", true},
		{"error default", all, "inspection.failed", "error", true},
		{"task completion info", all, "organize.finished", "info", true},
		{"non-task info", all, "inspection.cancelled", "info", false},
		{"master disabled", NotificationPrefs{Enabled: false, Warning: true, Error: true, TaskComplete: true}, "inspection.failed", "error", false},
		{"warning disabled", NotificationPrefs{Enabled: true, Warning: false, Error: true, TaskComplete: true}, "account.auth_expired", "warning", false},
		{"error disabled", NotificationPrefs{Enabled: true, Warning: true, Error: false, TaskComplete: true}, "system.scheduler_failed", "error", false},
		{"failed task stays wanted by task completion", NotificationPrefs{Enabled: true, Warning: true, Error: false, TaskComplete: true}, "inspection.failed", "error", true},
		{"task completion disabled", NotificationPrefs{Enabled: true, Warning: true, Error: true, TaskComplete: false}, "plugin.run_finished", "info", false},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if got := NotificationWanted(testCase.prefs, testCase.event, testCase.severity); got != testCase.want {
				t.Fatalf("NotificationWanted(%+v, %q, %q) = %v, want %v", testCase.prefs, testCase.event, testCase.severity, got, testCase.want)
			}
		})
	}
}

func TestForegroundQueueSince(t *testing.T) {
	queue := &ForegroundQueue{}
	items, cursor := queue.Since(-1)
	if len(items) != 0 || cursor != 0 {
		t.Fatalf("initial Since(-1) = %v, %d; want empty cursor", items, cursor)
	}
	queue.Add(ForegroundNotification{ID: 1, Title: "巡检完成"})
	queue.Add(ForegroundNotification{ID: 2, Title: "巡检失败"})
	items, cursor = queue.Since(0)
	if len(items) != 2 || items[0].Seq != 1 || items[1].Seq != 2 || cursor != 2 {
		t.Fatalf("Since(0) = %+v, %d", items, cursor)
	}
	items, cursor = queue.Since(1)
	if len(items) != 1 || items[0].ID != 2 || cursor != 2 {
		t.Fatalf("Since(1) = %+v, %d", items, cursor)
	}
	items, cursor = queue.Since(2)
	if len(items) != 0 || cursor != 2 {
		t.Fatalf("Since(2) = %+v, %d; want no new items", items, cursor)
	}
}

func TestForegroundQueueKeepsNewestItems(t *testing.T) {
	queue := &ForegroundQueue{maxLen: 3}
	for id := int64(1); id <= 5; id++ {
		queue.Add(ForegroundNotification{ID: id, CreatedAt: time.Unix(id, 0)})
	}
	items, cursor := queue.Since(0)
	if cursor != 5 || len(items) != 3 || items[0].ID != 3 || items[2].ID != 5 {
		t.Fatalf("Since(0) = %+v, cursor %d", items, cursor)
	}
}

func TestSafeLocalPath(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{"/tasks/1", "/tasks/1"},
		{"/settings?tab=strm", "/settings?tab=strm"},
		{"", "/fallback"},
		{"tasks/1", "/fallback"},
		{"//evil.example/x", "/fallback"},
		{"https://evil.example", "/fallback"},
		{"/tasks\\1", "/fallback"},
		{"/tasks\n1", "/fallback"},
	}
	for _, testCase := range cases {
		if got := SafeLocalPath(testCase.raw, "/fallback"); got != testCase.want {
			t.Fatalf("SafeLocalPath(%q) = %q, want %q", testCase.raw, got, testCase.want)
		}
	}
}
