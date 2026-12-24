package desktop

import (
	"strings"
	"sync"
	"time"
	"unicode"
)

type NotificationPrefs struct {
	Enabled      bool `json:"enabled"`
	Warning      bool `json:"warning"`
	Error        bool `json:"error"`
	TaskComplete bool `json:"taskComplete"`
}

func DefaultNotificationPrefs() NotificationPrefs {
	return NotificationPrefs{Enabled: true, Warning: true, Error: true, TaskComplete: true}
}

// notificationTaskCompletionEvents lists events that report a completed task,
// independent of whether the task succeeded, partially failed or failed.
var notificationTaskCompletionEvents = map[string]bool{
	"inspection.succeeded":       true,
	"inspection.partial_failed":  true,
	"inspection.failed":          true,
	"subscription.completed":     true,
	"organize.finished":          true,
	"reconcile.finished":         true,
	"media.maintenance.finished": true,
	"plugin.run_finished":        true,
}

func IsTaskCompletionEvent(eventCode string) bool {
	return notificationTaskCompletionEvents[eventCode]
}

// NotificationWanted reports whether an event should surface as a desktop
// notification according to the saved preferences.
func NotificationWanted(prefs NotificationPrefs, eventCode, severity string) bool {
	if !prefs.Enabled {
		return false
	}
	if severity == "error" && prefs.Error {
		return true
	}
	if severity == "warning" && prefs.Warning {
		return true
	}
	return prefs.TaskComplete && IsTaskCompletionEvent(eventCode)
}

type ForegroundNotification struct {
	Seq       int64     `json:"seq"`
	ID        int64     `json:"id"`
	EventCode string    `json:"eventCode"`
	Severity  string    `json:"severity"`
	Title     string    `json:"title"`
	Body      string    `json:"body"`
	LinkPath  string    `json:"linkPath,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
}

const foregroundQueueLimit = 20

// ForegroundQueue holds notifications that were produced while the main
// window was in the foreground. They are delivered to the page as in-app
// Toasts instead of Windows notifications.
type ForegroundQueue struct {
	mu     sync.Mutex
	seq    int64
	items  []ForegroundNotification
	maxLen int
}

func (q *ForegroundQueue) Add(item ForegroundNotification) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.seq++
	item.Seq = q.seq
	q.items = append(q.items, item)
	limit := q.maxLen
	if limit <= 0 {
		limit = foregroundQueueLimit
	}
	if len(q.items) > limit {
		q.items = append([]ForegroundNotification(nil), q.items[len(q.items)-limit:]...)
	}
}

// Since returns the notifications newer than after together with the current
// cursor. A negative after value only reads the cursor, so callers can start
// polling without replaying notifications from before they mounted.
func (q *ForegroundQueue) Since(after int64) ([]ForegroundNotification, int64) {
	q.mu.Lock()
	defer q.mu.Unlock()
	cursor := q.seq
	if after < 0 {
		return []ForegroundNotification{}, cursor
	}
	items := make([]ForegroundNotification, 0, len(q.items))
	for _, item := range q.items {
		if item.Seq > after {
			items = append(items, item)
		}
	}
	return items, cursor
}

// SafeLocalPath returns raw only when it is a same-origin absolute path.
// Anything else falls back, so notification payloads can never navigate the
// WebView to another host.
func SafeLocalPath(raw, fallback string) string {
	path := strings.TrimSpace(raw)
	if path == "" || !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		return fallback
	}
	if strings.Contains(path, "\\") {
		return fallback
	}
	for _, char := range path {
		if unicode.IsControl(char) {
			return fallback
		}
	}
	return path
}
