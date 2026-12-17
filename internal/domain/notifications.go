package domain

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

const notificationChannelOrderKey = "notificationChannelOrder"

type NotificationView struct {
	ID        int64          `json:"id"`
	EventCode string         `json:"eventCode"`
	Severity  string         `json:"severity"`
	Title     string         `json:"title"`
	Body      string         `json:"body"`
	LinkPath  *string        `json:"linkPath"`
	Metadata  map[string]any `json:"metadata"`
	DedupeKey *string        `json:"dedupeKey"`
	ReadAt    *time.Time     `json:"readAt"`
	CreatedAt time.Time      `json:"createdAt"`
}

func notificationView(row store.Notification) NotificationView {
	var metadata map[string]any
	_ = json.Unmarshal([]byte(row.Metadata), &metadata)
	if metadata == nil {
		metadata = map[string]any{}
	}
	return NotificationView{
		ID: row.ID, EventCode: row.EventCode, Severity: row.Severity, Title: row.Title,
		Body: row.Body, LinkPath: row.LinkPath, Metadata: metadata, DedupeKey: row.DedupeKey,
		ReadAt: row.ReadAt, CreatedAt: row.CreatedAt,
	}
}

func (s *Service) ListNotifications(ctx context.Context, limit, offset int, unreadOnly bool) ([]NotificationView, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	query := s.Store.DB.WithContext(ctx).Order("created_at desc").Limit(limit).Offset(offset)
	if unreadOnly {
		query = query.Where("read_at IS NULL")
	}
	var rows []store.Notification
	if err := query.Find(&rows).Error; err != nil {
		return nil, err
	}
	output := make([]NotificationView, 0, len(rows))
	for _, row := range rows {
		output = append(output, notificationView(row))
	}
	return output, nil
}

func (s *Service) UnreadNotificationCount(ctx context.Context) (int64, error) {
	var count int64
	err := s.Store.DB.WithContext(ctx).Model(&store.Notification{}).Where("read_at IS NULL").Count(&count).Error
	return count, err
}

func (s *Service) MarkNotificationsRead(ctx context.Context, ids []int64) error {
	query := s.Store.DB.WithContext(ctx).Model(&store.Notification{})
	if len(ids) > 0 {
		query = query.Where("id IN ?", ids)
	}
	return query.Updates(map[string]any{"read_at": time.Now().UTC(), "updated_at": time.Now().UTC()}).Error
}

func (s *Service) Notify(ctx context.Context, eventCode, severity, title, body, linkPath, dedupeKey string, metadata map[string]any) (*store.Notification, error) {
	if severity != "info" && severity != "warning" && severity != "error" {
		severity = "info"
	}
	if dedupeKey != "" {
		var existing store.Notification
		if err := s.Store.DB.WithContext(ctx).Where("dedupe_key = ?", dedupeKey).First(&existing).Error; err == nil {
			return &existing, nil
		}
	}
	now := time.Now().UTC()
	row := store.Notification{
		EventCode: eventCode, Severity: severity, Title: title, Body: body,
		LinkPath: stringPtr(linkPath), Metadata: store.JSONString(metadata), DedupeKey: stringPtr(dedupeKey),
		CreatedAt: now, UpdatedAt: now,
	}
	if err := s.Store.DB.WithContext(ctx).Create(&row).Error; err != nil {
		return nil, err
	}
	_ = s.enqueueDeliveries(ctx, row)
	return &row, nil
}

func (s *Service) enqueueDeliveries(ctx context.Context, notification store.Notification) error {
	var channels []store.NotificationChannel
	if err := s.Store.DB.WithContext(ctx).Where("enabled = ?", true).Find(&channels).Error; err != nil {
		return err
	}
	now := time.Now().UTC()
	for _, channel := range channels {
		events := decodeStringArray(channel.EventCodes)
		if len(events) > 0 && !contains(events, notification.EventCode) {
			continue
		}
		row := store.NotificationDelivery{
			NotificationID: notification.ID, ChannelID: channel.ID, Status: "pending",
			NextAttemptAt: &now, CreatedAt: now, UpdatedAt: now,
		}
		_ = s.Store.DB.WithContext(ctx).Create(&row).Error
	}
	return nil
}

type ChannelView struct {
	ID         int64     `json:"id"`
	Kind       string    `json:"kind"`
	Name       string    `json:"name"`
	Enabled    bool      `json:"enabled"`
	EventCodes []string  `json:"eventCodes"`
	Configured bool      `json:"configured"`
	CreatedAt  time.Time `json:"createdAt"`
}

func (s *Service) ListNotificationChannels(ctx context.Context) ([]ChannelView, error) {
	var rows []store.NotificationChannel
	if err := s.Store.DB.WithContext(ctx).Order("id").Find(&rows).Error; err != nil {
		return nil, err
	}
	order := s.notificationChannelOrder(ctx)
	positions := make(map[int64]int, len(order))
	for index, id := range order {
		positions[id] = index
	}
	sort.SliceStable(rows, func(left, right int) bool {
		leftPosition, leftOK := positions[rows[left].ID]
		rightPosition, rightOK := positions[rows[right].ID]
		if leftOK != rightOK {
			return leftOK
		}
		if leftOK && leftPosition != rightPosition {
			return leftPosition < rightPosition
		}
		return rows[left].ID < rows[right].ID
	})
	output := make([]ChannelView, 0, len(rows))
	for _, row := range rows {
		output = append(output, ChannelView{
			ID: row.ID, Kind: row.Kind, Name: row.Name, Enabled: row.Enabled,
			EventCodes: decodeStringArray(row.EventCodes), Configured: row.ConfigEncrypted != "",
			CreatedAt: row.CreatedAt,
		})
	}
	return output, nil
}

func (s *Service) notificationChannelOrder(ctx context.Context) []int64 {
	raw, err := s.Store.GetSetting(ctx, notificationChannelOrderKey)
	if err != nil {
		return nil
	}
	var order []int64
	if err := json.Unmarshal([]byte(raw), &order); err != nil {
		return nil
	}
	return order
}

func (s *Service) ReorderNotificationChannels(ctx context.Context, ids []int64) error {
	var rows []store.NotificationChannel
	if err := s.Store.DB.WithContext(ctx).Select("id").Order("id").Find(&rows).Error; err != nil {
		return err
	}
	if len(rows) != len(ids) {
		return NewError("VALIDATION_ERROR", "通知渠道列表已变化，请刷新页面后重试。")
	}
	current := make([]int64, 0, len(rows))
	requested := append([]int64(nil), ids...)
	for _, row := range rows {
		current = append(current, row.ID)
	}
	sort.Slice(requested, func(left, right int) bool { return requested[left] < requested[right] })
	for index, id := range current {
		if requested[index] != id {
			return NewError("VALIDATION_ERROR", "通知渠道列表已变化，请刷新页面后重试。")
		}
	}
	return s.Store.PutSettingValue(ctx, notificationChannelOrderKey, ids)
}

type ChannelInput struct {
	Kind       string         `json:"kind"`
	Name       string         `json:"name"`
	Enabled    *bool          `json:"enabled"`
	EventCodes []string       `json:"eventCodes"`
	Config     map[string]any `json:"config"`
}

func (s *Service) SaveNotificationChannel(ctx context.Context, id int64, input ChannelInput) (*ChannelView, error) {
	kind := strings.TrimSpace(input.Kind)
	if kind == "" {
		kind = "wecom_robot"
	}
	name := strings.TrimSpace(input.Name)
	if name == "" {
		name = "企业微信机器人"
	}
	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	configBody, err := json.Marshal(input.Config)
	if err != nil {
		return nil, NewError("NOTIFICATION_CHANNEL_INVALID", "通知渠道配置无效。")
	}
	encrypted, err := s.Encrypt(string(configBody))
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	var row store.NotificationChannel
	if id > 0 {
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("NOTIFICATION_CHANNEL_NOT_FOUND", "通知渠道不存在。")
		}
		updates := map[string]any{
			"kind": kind, "name": name, "enabled": enabled,
			"event_codes": store.JSONString(input.EventCodes), "config_encrypted": encrypted,
			"updated_at": now,
		}
		if err := s.Store.DB.WithContext(ctx).Model(&row).Updates(updates).Error; err != nil {
			return nil, err
		}
		row.Kind, row.Name, row.Enabled = kind, name, enabled
	} else {
		row = store.NotificationChannel{
			Kind: kind, Name: name, Enabled: enabled, ConfigEncrypted: encrypted,
			EventCodes: store.JSONString(input.EventCodes), CreatedAt: now, UpdatedAt: now,
		}
		if err := s.Store.DB.WithContext(ctx).Create(&row).Error; err != nil {
			return nil, err
		}
	}
	return &ChannelView{ID: row.ID, Kind: row.Kind, Name: row.Name, Enabled: row.Enabled, EventCodes: input.EventCodes, Configured: true, CreatedAt: row.CreatedAt}, nil
}

func (s *Service) DeleteNotificationChannel(ctx context.Context, id int64) error {
	return s.Store.DB.WithContext(ctx).Delete(&store.NotificationChannel{}, id).Error
}

func (s *Service) TestNotificationChannel(ctx context.Context, id int64) error {
	var row store.NotificationChannel
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		return NewError("NOTIFICATION_CHANNEL_NOT_FOUND", "通知渠道不存在。")
	}
	return s.deliverChannel(ctx, row, "DriveVision 测试通知", "如果你看到这条消息，通知渠道配置正确。")
}

func (s *Service) deliverChannel(ctx context.Context, channel store.NotificationChannel, title, body string) error {
	plain, err := s.Decrypt(channel.ConfigEncrypted)
	if err != nil {
		return NewError("NOTIFICATION_CHANNEL_INVALID", "通知渠道配置无法解密。")
	}
	var config map[string]any
	if err := json.Unmarshal([]byte(plain), &config); err != nil {
		return NewError("NOTIFICATION_CHANNEL_INVALID", "通知渠道配置无效。")
	}
	if channel.Kind != "wecom_robot" {
		if s.PluginNotification == nil {
			return NewError("NOTIFICATION_CHANNEL_INVALID", "通知渠道类型不受支持。")
		}
		return s.PluginNotification(ctx, channel.Kind, config, title, body)
	}
	webhook := ""
	for _, key := range []string{"webhookUrl", "webhook", "url"} {
		if value, ok := config[key].(string); ok && strings.TrimSpace(value) != "" {
			webhook = strings.TrimSpace(value)
			break
		}
	}
	if webhook == "" || !strings.HasPrefix(webhook, "https://") {
		return NewError("NOTIFICATION_CHANNEL_INVALID", "企业微信机器人 Webhook 地址无效。")
	}
	payload := map[string]any{
		"msgtype":  "markdown",
		"markdown": map[string]any{"content": fmt.Sprintf("**%s**\n%s", title, body)},
	}
	encoded, _ := json.Marshal(payload)
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, webhook, bytes.NewReader(encoded))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	client := s.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	response, err := client.Do(request)
	if err != nil {
		return NewError("NOTIFICATION_SEND_FAILED", "发送通知失败。")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return NewError("NOTIFICATION_SEND_FAILED", fmt.Sprintf("通知服务返回 HTTP %d。", response.StatusCode))
	}
	return nil
}

func (s *Service) DeliveryDue(ctx context.Context, limit int) ([]store.NotificationDelivery, error) {
	if limit <= 0 {
		limit = 20
	}
	var rows []store.NotificationDelivery
	err := s.Store.DB.WithContext(ctx).
		Where("status IN ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?)", []string{"pending", "failed"}, time.Now().UTC()).
		Order("created_at").Limit(limit).Find(&rows).Error
	return rows, err
}

func (s *Service) DeliverNotification(ctx context.Context, delivery store.NotificationDelivery) {
	var notification store.Notification
	if err := s.Store.DB.WithContext(ctx).First(&notification, delivery.NotificationID).Error; err != nil {
		return
	}
	var channel store.NotificationChannel
	if err := s.Store.DB.WithContext(ctx).First(&channel, delivery.ChannelID).Error; err != nil {
		return
	}
	now := time.Now().UTC()
	_ = s.Store.DB.WithContext(ctx).Model(&delivery).Updates(map[string]any{"status": "sending", "attempts": delivery.Attempts + 1, "updated_at": now}).Error
	if err := s.deliverChannel(ctx, channel, notification.Title, notification.Body); err != nil {
		next := now.Add(time.Duration(300*(delivery.Attempts+1)) * time.Second)
		_ = s.Store.DB.WithContext(ctx).Model(&delivery).Updates(map[string]any{
			"status": "failed", "error_message": err.Error(), "next_attempt_at": next, "updated_at": now,
		}).Error
		return
	}
	_ = s.Store.DB.WithContext(ctx).Model(&delivery).Updates(map[string]any{
		"status": "succeeded", "sent_at": now, "updated_at": now, "error_message": nil,
	}).Error
}
