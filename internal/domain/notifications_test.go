package domain

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/store"
)

func notificationTestService(t *testing.T) (*Service, *store.Store, *[]string) {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{
		DataDir:                 dir,
		SQLitePath:              filepath.Join(dir, "test.db"),
		CredentialEncryptionKey: "notification-" + "test-key",
	}
	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	received := &[]string{}
	return NewService(db, cfg, nil), db, received
}

func TestNotificationChannelDeliveryAndDedupe(t *testing.T) {
	service, db, received := notificationTestService(t)
	webhook := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		*received = append(*received, string(body))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"errcode":0,"errmsg":"ok"}`))
	}))
	defer webhook.Close()
	service.HTTPClient = webhook.Client()

	enabled := true
	channel, err := service.SaveNotificationChannel(context.Background(), 0, ChannelInput{
		Kind: "wecom_robot", Name: "测试企业微信", Enabled: &enabled,
		EventCodes: []string{"subscription.updated"},
		Config:     map[string]any{"webhookUrl": webhook.URL},
	})
	if err != nil {
		t.Fatalf("save channel: %v", err)
	}
	if !channel.Configured {
		t.Fatal("channel should be configured")
	}
	if err := service.TestNotificationChannel(context.Background(), channel.ID); err != nil {
		t.Fatalf("test channel: %v", err)
	}
	if len(*received) != 1 || !strings.Contains((*received)[0], "DriveVision 测试通知") {
		t.Fatalf("unexpected webhook payload: %#v", *received)
	}

	notification, err := service.Notify(context.Background(), "subscription.updated", "info",
		"订阅更新", "第 2 季已入库", "", "dedupe-subscription-1", nil)
	if err != nil {
		t.Fatalf("notify: %v", err)
	}
	duplicate, err := service.Notify(context.Background(), "subscription.updated", "info",
		"订阅更新", "第 2 季已入库", "", "dedupe-subscription-1", nil)
	if err != nil {
		t.Fatalf("duplicate notify: %v", err)
	}
	if duplicate.ID != notification.ID {
		t.Fatalf("dedupe created a second notification: %d != %d", duplicate.ID, notification.ID)
	}
	var count int64
	if err := db.DB.Model(&store.Notification{}).Count(&count).Error; err != nil {
		t.Fatalf("count notifications: %v", err)
	}
	if count != 1 {
		t.Fatalf("expected one notification, got %d", count)
	}

	deliveries, err := service.DeliveryDue(context.Background(), 10)
	if err != nil {
		t.Fatalf("delivery due: %v", err)
	}
	if len(deliveries) != 1 {
		t.Fatalf("expected one delivery, got %d", len(deliveries))
	}
	service.DeliverNotification(context.Background(), deliveries[0])
	var delivery store.NotificationDelivery
	if err := db.DB.First(&delivery, deliveries[0].ID).Error; err != nil {
		t.Fatalf("load delivery: %v", err)
	}
	if delivery.Status != "succeeded" || delivery.SentAt == nil {
		t.Fatalf("unexpected delivery: %+v", delivery)
	}
	if len(*received) != 2 || !strings.Contains((*received)[1], "第 2 季已入库") {
		t.Fatalf("unexpected delivery payload: %#v", *received)
	}

	unread, err := service.UnreadNotificationCount(context.Background())
	if err != nil || unread != 1 {
		t.Fatalf("unread count = %d, err = %v", unread, err)
	}
	if err := service.MarkNotificationsRead(context.Background(), []int64{notification.ID}); err != nil {
		t.Fatalf("mark read: %v", err)
	}
	unread, err = service.UnreadNotificationCount(context.Background())
	if err != nil || unread != 0 {
		t.Fatalf("unread after read = %d, err = %v", unread, err)
	}
}

func TestNotificationDeliveryRetriesAfterFailure(t *testing.T) {
	service, db, _ := notificationTestService(t)
	webhook := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer webhook.Close()
	service.HTTPClient = webhook.Client()

	enabled := true
	channel, err := service.SaveNotificationChannel(context.Background(), 0, ChannelInput{
		Kind: "wecom_robot", Name: "失败渠道", Enabled: &enabled,
		Config: map[string]any{"webhookUrl": webhook.URL},
	})
	if err != nil {
		t.Fatalf("save channel: %v", err)
	}
	notification, err := service.Notify(context.Background(), "plugin.run_finished", "warning",
		"插件失败", "测试失败重试", "", "dedupe-retry-1", nil)
	if err != nil {
		t.Fatalf("notify: %v", err)
	}
	deliveries, err := service.DeliveryDue(context.Background(), 10)
	if err != nil || len(deliveries) != 1 {
		t.Fatalf("delivery due: %#v err=%v", deliveries, err)
	}
	service.DeliverNotification(context.Background(), deliveries[0])

	var delivery store.NotificationDelivery
	if err := db.DB.First(&delivery, deliveries[0].ID).Error; err != nil {
		t.Fatalf("load delivery: %v", err)
	}
	if delivery.Status != "failed" || delivery.Attempts != 1 {
		t.Fatalf("unexpected delivery after failure: %+v", delivery)
	}
	if delivery.NextAttemptAt == nil || !delivery.NextAttemptAt.After(time.Now()) {
		t.Fatalf("retry was not scheduled: %+v", delivery)
	}
	if delivery.ErrorMessage == nil || !strings.Contains(*delivery.ErrorMessage, "HTTP 500") {
		t.Fatalf("unexpected error message: %+v", delivery.ErrorMessage)
	}
	if notification.ID == 0 || channel.ID == 0 {
		t.Fatal("missing notification or channel")
	}
	encoded, _ := json.Marshal(notification)
	if !strings.Contains(string(encoded), "plugin.run_finished") {
		t.Fatalf("unexpected notification: %s", encoded)
	}
}

func TestNotificationChannelUpdatePreservesOmittedFields(t *testing.T) {
	service, db, _ := notificationTestService(t)
	enabled := true
	channel, err := service.SaveNotificationChannel(context.Background(), 0, ChannelInput{
		Kind: "sample-wasm", Name: "Sample channel", Enabled: &enabled,
		EventCodes: []string{"plugin.run_finished"},
		Config:     map[string]any{"token": "local"},
	})
	if err != nil {
		t.Fatalf("create channel: %v", err)
	}

	disabled := false
	updated, err := service.SaveNotificationChannel(context.Background(), channel.ID, ChannelInput{
		Name: "Renamed channel", Enabled: &disabled,
	})
	if err != nil {
		t.Fatalf("update channel: %v", err)
	}
	if updated.Kind != "sample-wasm" {
		t.Fatalf("kind was not preserved: %q", updated.Kind)
	}
	if updated.Name != "Renamed channel" || updated.Enabled {
		t.Fatalf("name or enabled was not updated: %+v", updated)
	}
	if len(updated.EventCodes) != 1 || updated.EventCodes[0] != "plugin.run_finished" {
		t.Fatalf("event codes were not preserved: %#v", updated.EventCodes)
	}

	var row store.NotificationChannel
	if err := db.DB.First(&row, channel.ID).Error; err != nil {
		t.Fatalf("load channel: %v", err)
	}
	plain, err := service.Decrypt(row.ConfigEncrypted)
	if err != nil {
		t.Fatalf("decrypt config: %v", err)
	}
	var config map[string]any
	if err := json.Unmarshal([]byte(plain), &config); err != nil {
		t.Fatalf("decode config: %v", err)
	}
	if config["token"] != "local" {
		t.Fatalf("config was not preserved: %#v", config)
	}
}
