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
	if err := service.MarkNotificationsRead(context.Background(), []int64{notification.ID}, false); err != nil {
		t.Fatalf("mark read: %v", err)
	}
	unread, err = service.UnreadNotificationCount(context.Background())
	if err != nil || unread != 0 {
		t.Fatalf("unread after read = %d, err = %v", unread, err)
	}
}

func TestNotifyInvokesObserverOnceForNewNotification(t *testing.T) {
	service, _, _ := notificationTestService(t)
	var seen []NotificationView
	service.NotificationObserver = func(view NotificationView) {
		seen = append(seen, view)
	}
	ctx := context.Background()
	notification, err := service.Notify(ctx, "organize.finished", "info",
		"整理完成", "已整理 3 个文件", "/tasks/organize/1", "dedupe-organize-1", nil)
	if err != nil {
		t.Fatalf("notify: %v", err)
	}
	if _, err := service.Notify(ctx, "organize.finished", "info",
		"整理完成", "已整理 3 个文件", "/tasks/organize/1", "dedupe-organize-1", nil); err != nil {
		t.Fatalf("duplicate notify: %v", err)
	}
	if len(seen) != 1 {
		t.Fatalf("observer calls = %d, want 1", len(seen))
	}
	view := seen[0]
	if view.ID != notification.ID || view.EventCode != "organize.finished" || view.Severity != "info" ||
		view.Title != "整理完成" || view.LinkPath == nil || *view.LinkPath != "/tasks/organize/1" {
		t.Fatalf("observer view = %+v", view)
	}
}

func TestExternalNotificationDeliveryOmitsLocalDetailsLink(t *testing.T) {
	service, _, received := notificationTestService(t)
	webhook := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		*received = append(*received, string(body))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"errcode":0,"errmsg":"ok"}`))
	}))
	defer webhook.Close()
	service.HTTPClient = webhook.Client()
	enabled := true
	if _, err := service.SaveNotificationChannel(context.Background(), 0, ChannelInput{
		Kind: "wecom_robot", Name: "测试企业微信", Enabled: &enabled,
		EventCodes: []string{"organize.finished"},
		Config:     map[string]any{"webhookUrl": webhook.URL},
	}); err != nil {
		t.Fatalf("save channel: %v", err)
	}
	if _, err := service.Notify(context.Background(), "organize.finished", "info",
		"整理完成", "已整理 3 个文件", "/tasks/organize/1", "dedupe-organize-delivery", nil); err != nil {
		t.Fatalf("notify: %v", err)
	}
	deliveries, err := service.DeliveryDue(context.Background(), 10)
	if err != nil {
		t.Fatalf("delivery due: %v", err)
	}
	for _, delivery := range deliveries {
		service.DeliverNotification(context.Background(), delivery)
	}
	if len(*received) != 1 {
		t.Fatalf("webhook calls = %d, want 1", len(*received))
	}
	payload := (*received)[0]
	if !strings.Contains(payload, "整理完成") || !strings.Contains(payload, "已整理 3 个文件") {
		t.Fatalf("payload missing title or body: %s", payload)
	}
	for _, forbidden := range []string{"127.0.0.1", "localhost", "查看详情", "/tasks/organize/1"} {
		if strings.Contains(payload, forbidden) {
			t.Fatalf("payload contains local detail link %q: %s", forbidden, payload)
		}
	}
}

func TestNotificationListCursorFiltersAndLabels(t *testing.T) {
	service, _, _ := notificationTestService(t)
	ctx := context.Background()
	first, err := service.Notify(ctx, "inspection.succeeded", "info", "第一条", "", "", "label-1", nil)
	if err != nil {
		t.Fatalf("notify first: %v", err)
	}
	if _, err := service.Notify(ctx, "inspection.failed", "error", "第二条", "", "", "label-2", nil); err != nil {
		t.Fatalf("notify second: %v", err)
	}
	unknown, err := service.Notify(ctx, "custom.unknown", "warning", "第三条", "", "", "label-3", nil)
	if err != nil {
		t.Fatalf("notify third: %v", err)
	}
	if _, err := service.Notify(ctx, "plugin.run_finished", "info", "第四条", "", "", "label-4", nil); err != nil {
		t.Fatalf("notify fourth: %v", err)
	}
	if err := service.MarkNotificationsRead(ctx, []int64{first.ID}, false); err != nil {
		t.Fatalf("mark first read: %v", err)
	}

	page, err := service.ListNotifications(ctx, NotificationListQuery{Limit: 2})
	if err != nil {
		t.Fatalf("list first page: %v", err)
	}
	if len(page.Items) != 2 || page.NextCursor == nil || page.UnreadCount != 3 {
		t.Fatalf("unexpected first page: %+v", page)
	}
	if page.Items[0].EventLabel != "插件任务完成" || page.Items[1].EventLabel != "custom.unknown" {
		t.Fatalf("unexpected event labels: %q, %q", page.Items[0].EventLabel, page.Items[1].EventLabel)
	}

	next, err := service.ListNotifications(ctx, NotificationListQuery{Limit: 2, Cursor: page.NextCursor})
	if err != nil {
		t.Fatalf("list second page: %v", err)
	}
	if len(next.Items) != 2 || next.NextCursor != nil {
		t.Fatalf("unexpected second page: %+v", next)
	}

	warnings, err := service.ListNotifications(ctx, NotificationListQuery{Limit: 10, Severity: "warning"})
	if err != nil {
		t.Fatalf("list warnings: %v", err)
	}
	if len(warnings.Items) != 1 || warnings.Items[0].ID != unknown.ID || warnings.Items[0].EventLabel != "custom.unknown" {
		t.Fatalf("unexpected warning result: %+v", warnings)
	}

	unread, err := service.ListNotifications(ctx, NotificationListQuery{Limit: 10, UnreadOnly: true})
	if err != nil {
		t.Fatalf("list unread: %v", err)
	}
	if len(unread.Items) != 3 || unread.UnreadCount != 3 {
		t.Fatalf("unexpected unread result: %+v", unread)
	}
}

func TestNotificationMarkAllAndDeleteCascades(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	enabled := true
	channel, err := service.SaveNotificationChannel(ctx, 0, ChannelInput{
		Kind: "wecom_robot", Name: "删除测试", Enabled: &enabled,
		EventCodes: []string{"subscription.updated"},
		Config:     map[string]any{"webhookUrl": "https://example.invalid/webhook"},
	})
	if err != nil {
		t.Fatalf("save channel: %v", err)
	}
	first, err := service.Notify(ctx, "subscription.updated", "info", "第一条", "", "", "delete-1", nil)
	if err != nil {
		t.Fatalf("notify first: %v", err)
	}
	second, err := service.Notify(ctx, "subscription.updated", "info", "第二条", "", "", "delete-2", nil)
	if err != nil {
		t.Fatalf("notify second: %v", err)
	}
	if err := service.MarkNotificationsRead(ctx, nil, false); err != nil {
		t.Fatalf("empty mark read: %v", err)
	}
	unreadBeforeAll, err := service.UnreadNotificationCount(ctx)
	if err != nil || unreadBeforeAll != 2 {
		t.Fatalf("unread after empty mark read = %d, err = %v", unreadBeforeAll, err)
	}
	if err := service.MarkNotificationsRead(ctx, nil, true); err != nil {
		t.Fatalf("mark all read: %v", err)
	}
	unread, err := service.UnreadNotificationCount(ctx)
	if err != nil || unread != 0 {
		t.Fatalf("unread after mark all = %d, err = %v", unread, err)
	}

	var before int64
	if err := db.DB.Model(&store.NotificationDelivery{}).Where("channel_id = ?", channel.ID).Count(&before).Error; err != nil {
		t.Fatalf("count deliveries before delete: %v", err)
	}
	if before != 2 {
		t.Fatalf("delivery count before delete = %d, want 2", before)
	}
	deleted, err := service.DeleteNotifications(ctx, []int64{first.ID})
	if err != nil || deleted != 1 {
		t.Fatalf("delete first = %d, err = %v", deleted, err)
	}
	var after int64
	if err := db.DB.Model(&store.NotificationDelivery{}).Where("channel_id = ?", channel.ID).Count(&after).Error; err != nil {
		t.Fatalf("count deliveries after delete: %v", err)
	}
	if after != 1 {
		t.Fatalf("delivery count after delete = %d, want 1", after)
	}
	deleted, err = service.DeleteNotifications(ctx, nil)
	if err != nil || deleted != 1 {
		t.Fatalf("delete remaining = %d, err = %v", deleted, err)
	}
	var notifications int64
	var deliveries int64
	if err := db.DB.Model(&store.Notification{}).Where("id = ?", second.ID).Count(&notifications).Error; err != nil {
		t.Fatalf("count notifications: %v", err)
	}
	if err := db.DB.Model(&store.NotificationDelivery{}).Count(&deliveries).Error; err != nil {
		t.Fatalf("count deliveries: %v", err)
	}
	if notifications != 0 || deliveries != 0 {
		t.Fatalf("remaining notifications = %d, deliveries = %d", notifications, deliveries)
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

func TestNotificationInstancesAreIndependent(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	plugin := &store.PluginInstallation{PluginID: "example", Manifest: `{"name":"Example","type":"notification-channel"}`, Status: "installed", Enabled: true, Config: "{}", SourceMetadata: "{}"}
	if err := db.SavePluginInstallation(ctx, plugin); err != nil {
		t.Fatal(err)
	}
	caps := []store.PluginCapability{{CapabilityID: "example.send", Type: "notification-channel", Descriptor: `[{"id":"example.send","configFields":[{"key":"target","required":true}],"defaultEventCodes":["inspection.failed"]}]`}}
	if err := db.ReplacePluginCapabilities(ctx, "example", "1", caps); err != nil {
		t.Fatal(err)
	}
	create := ChannelInput{Kind: "example", CapabilityID: "example.send", CreateInstance: true}
	for i := 0; i < 2; i++ {
		ch, err := service.SaveNotificationChannel(ctx, 0, create)
		if err != nil {
			t.Fatal(err)
		}
		if ch.Name != "Example" || ch.Enabled || ch.Configured || len(ch.EventCodes) != 1 {
			t.Fatalf("unexpected new instance: %+v", ch)
		}
	}
	channels, err := service.ListNotificationChannels(ctx)
	if err != nil || len(channels) != 2 {
		t.Fatalf("read instances: %v %v", channels, err)
	}
	_, err = service.SaveNotificationChannel(ctx, channels[0].ID, ChannelInput{Name: "Edited", Config: map[string]any{"target": "local"}})
	if err != nil {
		t.Fatal(err)
	}
	channels, err = service.ListNotificationChannels(ctx)
	if err != nil || !channels[0].Configured || channels[0].Name != "Edited" || channels[1].Configured || channels[1].Name != "Example" {
		t.Fatalf("unexpected saved instances: %v %v", channels, err)
	}
	plugin.Enabled = false
	if err := db.SavePluginInstallation(ctx, plugin); err != nil {
		t.Fatal(err)
	}
	if _, err := service.SaveNotificationChannel(ctx, 0, create); err == nil {
		t.Fatal("disabled plugin accepted new instance")
	}
}
