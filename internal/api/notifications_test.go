package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/store"
)

func TestNotificationAPIContract(t *testing.T) {
	server, cfg := testServer(t)
	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	now := time.Now().UTC()
	rows := []store.Notification{
		{
			EventCode: "inspection.succeeded", Severity: "info", Title: "巡检完成",
			Body: "第一条", Metadata: "{}", CreatedAt: now.Add(-2 * time.Minute), UpdatedAt: now,
		},
		{
			EventCode: "account.auth_expired", Severity: "warning", Title: "登录失效",
			Body: "第二条", Metadata: "{}", CreatedAt: now.Add(-time.Minute), UpdatedAt: now,
		},
	}
	if err := db.DB.Create(&rows).Error; err != nil {
		t.Fatalf("create notifications: %v", err)
	}
	client := server.Client()
	request := func(method, path string, body []byte) *http.Response {
		t.Helper()
		req, err := http.NewRequest(method, server.URL+path, bytes.NewReader(body))
		if err != nil {
			t.Fatalf("build request: %v", err)
		}
		req.Header.Set("Authorization", "Bearer "+cfg.APIToken)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		response, err := client.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		return response
	}

	response := request(http.MethodGet, "/api/notifications?limit=1", nil)
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("list status = %d", response.StatusCode)
	}
	var listed domain.NotificationListResult
	if err := json.NewDecoder(response.Body).Decode(&listed); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if len(listed.Items) != 1 || listed.Items[0].EventLabel != "网盘登录失效" ||
		listed.NextCursor == nil || listed.UnreadCount != 2 {
		t.Fatalf("unexpected list response: %+v", listed)
	}

	response = request(http.MethodPost, "/api/notifications/read", []byte(`{"all":true}`))
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("mark all status = %d", response.StatusCode)
	}
	response = request(http.MethodGet, "/api/notifications?unread=true", nil)
	var unread domain.NotificationListResult
	if err := json.NewDecoder(response.Body).Decode(&unread); err != nil {
		response.Body.Close()
		t.Fatalf("decode unread: %v", err)
	}
	response.Body.Close()
	if len(unread.Items) != 0 || unread.UnreadCount != 0 {
		t.Fatalf("unexpected unread response: %+v", unread)
	}

	response = request(http.MethodDelete, "/api/notifications", nil)
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("delete status = %d", response.StatusCode)
	}
	var deleted struct {
		Deleted int64 `json:"deleted"`
	}
	if err := json.NewDecoder(response.Body).Decode(&deleted); err != nil {
		t.Fatalf("decode delete: %v", err)
	}
	if deleted.Deleted != 2 {
		t.Fatalf("deleted = %d, want 2", deleted.Deleted)
	}
}
