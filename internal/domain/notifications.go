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

	"gorm.io/gorm"

	"github.com/zolanx/drivevision/internal/store"
)

const notificationChannelOrderKey = "notificationChannelOrder"

type NotificationView struct {
	ID         int64          `json:"id"`
	EventCode  string         `json:"eventCode"`
	EventLabel string         `json:"eventLabel"`
	Severity   string         `json:"severity"`
	Title      string         `json:"title"`
	Body       string         `json:"body"`
	LinkPath   *string        `json:"linkPath"`
	Metadata   map[string]any `json:"metadata"`
	DedupeKey  *string        `json:"dedupeKey"`
	ReadAt     *time.Time     `json:"readAt"`
	CreatedAt  time.Time      `json:"createdAt"`
}

type NotificationListQuery struct {
	Limit      int
	Cursor     *int64
	UnreadOnly bool
	Severity   string
}

type NotificationListResult struct {
	Items       []NotificationView `json:"items"`
	NextCursor  *int64             `json:"nextCursor"`
	UnreadCount int64              `json:"unreadCount"`
}

func notificationView(row store.Notification) NotificationView {
	var metadata map[string]any
	_ = json.Unmarshal([]byte(row.Metadata), &metadata)
	if metadata == nil {
		metadata = map[string]any{}
	}
	return NotificationView{
		ID: row.ID, EventCode: row.EventCode, EventLabel: notificationEventLabel(row.EventCode),
		Severity: row.Severity, Title: row.Title,
		Body: row.Body, LinkPath: row.LinkPath, Metadata: metadata, DedupeKey: row.DedupeKey,
		ReadAt: row.ReadAt, CreatedAt: row.CreatedAt,
	}
}

func notificationEventLabel(eventCode string) string {
	for _, event := range notificationEventDefinitions {
		if event.Code == eventCode {
			return event.Label
		}
	}
	return eventCode
}

func (s *Service) ListNotifications(ctx context.Context, options NotificationListQuery) (NotificationListResult, error) {
	limit := options.Limit
	if limit <= 0 || limit > 50 {
		limit = 30
	}
	query := s.Store.DB.WithContext(ctx).Model(&store.Notification{}).Order("id desc").Limit(limit + 1)
	if options.Cursor != nil && *options.Cursor > 0 {
		query = query.Where("id < ?", *options.Cursor)
	}
	if options.UnreadOnly {
		query = query.Where("read_at IS NULL")
	}
	if options.Severity != "" {
		query = query.Where("severity = ?", options.Severity)
	}
	var rows []store.Notification
	if err := query.Find(&rows).Error; err != nil {
		return NotificationListResult{}, err
	}
	hasMore := len(rows) > limit
	if hasMore {
		rows = rows[:limit]
	}
	output := make([]NotificationView, 0, len(rows))
	for _, row := range rows {
		output = append(output, notificationView(row))
	}
	var nextCursor *int64
	if hasMore && len(rows) > 0 {
		value := rows[len(rows)-1].ID
		nextCursor = &value
	}
	unreadCount, err := s.UnreadNotificationCount(ctx)
	if err != nil {
		return NotificationListResult{}, err
	}
	return NotificationListResult{
		Items: output, NextCursor: nextCursor, UnreadCount: unreadCount,
	}, nil
}

func (s *Service) UnreadNotificationCount(ctx context.Context) (int64, error) {
	var count int64
	err := s.Store.DB.WithContext(ctx).Model(&store.Notification{}).Where("read_at IS NULL").Count(&count).Error
	return count, err
}

func (s *Service) MarkNotificationsRead(ctx context.Context, ids []int64, all bool) error {
	if !all && len(ids) == 0 {
		return nil
	}
	query := s.Store.DB.WithContext(ctx).Model(&store.Notification{}).Where("read_at IS NULL")
	if !all {
		query = query.Where("id IN ?", ids)
	}
	return query.Updates(map[string]any{"read_at": time.Now().UTC(), "updated_at": time.Now().UTC()}).Error
}

func (s *Service) DeleteNotifications(ctx context.Context, ids []int64) (int64, error) {
	var deleted int64
	err := s.Store.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		query := tx.Model(&store.Notification{}).Select("id")
		if len(ids) > 0 {
			query = query.Where("id IN ?", ids)
		}
		var notificationIDs []int64
		if err := query.Pluck("id", &notificationIDs).Error; err != nil {
			return err
		}
		if len(notificationIDs) == 0 {
			return nil
		}
		if err := tx.Where("notification_id IN ?", notificationIDs).Delete(&store.NotificationDelivery{}).Error; err != nil {
			return err
		}
		result := tx.Where("id IN ?", notificationIDs).Delete(&store.Notification{})
		if result.Error != nil {
			return result.Error
		}
		deleted = result.RowsAffected
		return nil
	})
	return deleted, err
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
	if s.NotificationObserver != nil {
		s.NotificationObserver(notificationView(row))
	}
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
	CapabilityID *string   `json:"capabilityId,omitempty"`
	ID           int64     `json:"id"`
	Kind         string    `json:"kind"`
	Name         string    `json:"name"`
	Enabled      bool      `json:"enabled"`
	EventCodes   []string  `json:"eventCodes"`
	Configured   bool      `json:"configured"`
	CreatedAt    time.Time `json:"createdAt"`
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
			ID: row.ID, Kind: row.Kind, CapabilityID: row.CapabilityID, Name: row.Name, Enabled: row.Enabled,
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
	CreateInstance bool           `json:"createInstance"`
	CapabilityID   string         `json:"capabilityId"`
	Kind           string         `json:"kind"`
	Name           string         `json:"name"`
	Enabled        *bool          `json:"enabled"`
	EventCodes     []string       `json:"eventCodes"`
	Config         map[string]any `json:"config"`
}

type NotificationEventView struct {
	Code            string `json:"code"`
	Label           string `json:"label"`
	Description     string `json:"description"`
	Group           string `json:"group"`
	DefaultSeverity string `json:"defaultSeverity"`
	DefaultWecom    bool   `json:"defaultWecom"`
}

type NotificationEventGroupView struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

type NotificationChannelDefinitionView struct {
	CapabilityID      string                  `json:"capabilityId"`
	Available         bool                    `json:"available"`
	Kind              string                  `json:"kind"`
	Label             string                  `json:"label"`
	Description       string                  `json:"description"`
	ConfigFields      []NotificationFieldView `json:"configFields"`
	DefaultEventCodes []string                `json:"defaultEventCodes"`
}

type NotificationFieldView struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Type        string `json:"type"`
	Required    bool   `json:"required"`
	Secret      bool   `json:"secret"`
	Placeholder string `json:"placeholder,omitempty"`
	Help        string `json:"help,omitempty"`
}

var notificationEventDefinitions = []NotificationEventView{
	{Code: "inspection.succeeded", Label: "巡检完成", Description: "巡检完成且本次有新入库内容。", Group: "inspection", DefaultSeverity: "info"},
	{Code: "inspection.partial_failed", Label: "巡检部分失败", Description: "巡检完成，但部分订阅任务失败。", Group: "inspection", DefaultSeverity: "warning", DefaultWecom: true},
	{Code: "inspection.failed", Label: "巡检失败", Description: "巡检整体失败或异常终止。", Group: "inspection", DefaultSeverity: "error", DefaultWecom: true},
	{Code: "inspection.cancelled", Label: "巡检已停止", Description: "用户主动停止巡检。", Group: "inspection", DefaultSeverity: "info"},
	{Code: "subscription.completed", Label: "订阅完成", Description: "电影或剧集订阅已全部入库。", Group: "inspection", DefaultSeverity: "info"},
	{Code: "account.auth_expired", Label: "网盘登录失效", Description: "网盘账号从已连接变为登录失效。", Group: "account", DefaultSeverity: "warning", DefaultWecom: true},
	{Code: "organize.finished", Label: "整理任务完成", Description: "手动整理任务成功、部分失败或失败。", Group: "task", DefaultSeverity: "info"},
	{Code: "reconcile.finished", Label: "核对任务完成", Description: "手动核对任务成功、部分失败或失败。", Group: "task", DefaultSeverity: "info"},
	{Code: "media.maintenance.finished", Label: "媒体整理任务完成", Description: "扫描入库、媒体清理、文件去重、重命名或作品整理完成。", Group: "task", DefaultSeverity: "info"},
	{Code: "plugin.run_finished", Label: "插件任务完成", Description: "插件的一次手动或定时任务执行完成。", Group: "task", DefaultSeverity: "info"},
	{Code: "offline.completed", Label: "离线下载完成", Description: "离线下载的文件已完成处理并验证。", Group: "task", DefaultSeverity: "info"},
	{Code: "offline.failed", Label: "离线下载失败", Description: "离线下载失败或超时。", Group: "task", DefaultSeverity: "error", DefaultWecom: true},
	{Code: "offline.cancelled", Label: "离线下载已取消", Description: "离线下载任务已取消。", Group: "task", DefaultSeverity: "info"},
	{Code: "offline.skipped", Label: "离线下载已跳过", Description: "离线下载目标已存在，已跳过。", Group: "task", DefaultSeverity: "info"},
	{Code: "offline.unconfirmed", Label: "离线下载待确认", Description: "无法确认网盘任务状态，需要重新查询。", Group: "task", DefaultSeverity: "warning", DefaultWecom: true},
	{Code: "system.scheduler_failed", Label: "定时巡检失败", Description: "定时任务调度器执行异常。", Group: "system", DefaultSeverity: "error", DefaultWecom: true},
}

var notificationEventGroups = []NotificationEventGroupView{
	{ID: "inspection", Label: "巡检与订阅"},
	{ID: "account", Label: "网盘账号"},
	{ID: "task", Label: "手动任务"},
	{ID: "system", Label: "系统"},
}

func NotificationEvents() []NotificationEventView {
	return append([]NotificationEventView(nil), notificationEventDefinitions...)
}

func NotificationEventGroups() []NotificationEventGroupView {
	return append([]NotificationEventGroupView(nil), notificationEventGroups...)
}

func NotificationChannelDefinitions() []NotificationChannelDefinitionView {
	defaultEvents := make([]string, 0)
	for _, event := range notificationEventDefinitions {
		if event.DefaultWecom {
			defaultEvents = append(defaultEvents, event.Code)
		}
	}
	return []NotificationChannelDefinitionView{{
		Kind: "wecom_robot", Label: "企业微信群机器人", Description: "通过企业微信群机器人 Webhook 发送 Markdown 通知。",
		ConfigFields: []NotificationFieldView{{
			Key: "webhookUrl", Label: "Webhook 地址", Type: "password", Required: true, Secret: true,
			Placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...",
			Help:        "只允许企业微信官方机器人地址，Webhook 会加密保存且不会回传浏览器。",
		}},
		DefaultEventCodes: defaultEvents,
	}}
}

// NotificationDefinitions joins installed notification plugins with their instance fields.
func (s *Service) NotificationDefinitions(ctx context.Context) ([]NotificationChannelDefinitionView, error) {
	installations, err := s.Store.ListPluginInstallations(ctx)
	if err != nil {
		return nil, err
	}
	capabilities, err := s.Store.ListPluginCapabilities(ctx, "notification-channel")
	if err != nil {
		return nil, err
	}
	byPlugin := make(map[string][]store.PluginCapability)
	for _, capability := range capabilities {
		byPlugin[capability.PluginID] = append(byPlugin[capability.PluginID], capability)
	}
	result := []NotificationChannelDefinitionView{}
	for _, plugin := range installations {
		var manifest struct {
			Name, Type, Description string
			Permissions             struct{ NotificationChannel bool }
		}
		if err := json.Unmarshal([]byte(plugin.Manifest), &manifest); err != nil {
			return nil, err
		}
		if manifest.Type != "notification-channel" && !manifest.Permissions.NotificationChannel {
			continue
		}
		base := NotificationChannelDefinitionView{Kind: plugin.PluginID, CapabilityID: plugin.PluginID, Label: manifest.Name, Description: manifest.Description, Available: plugin.Enabled, ConfigFields: []NotificationFieldView{}, DefaultEventCodes: []string{}}
		if plugin.PluginID == "wecom_robot" {
			builtin := NotificationChannelDefinitions()[0]
			base.ConfigFields = builtin.ConfigFields
			base.DefaultEventCodes = builtin.DefaultEventCodes
		}
		caps := byPlugin[plugin.PluginID]
		if len(caps) == 0 {
			result = append(result, base)
			continue
		}
		for _, c := range caps {
			// Older installations stored the full registration array in each capability row.
			var fields []struct {
				ID                string
				ConfigFields      []NotificationFieldView
				DefaultEventCodes []string
			}
			descriptor := strings.TrimSpace(c.Descriptor)
			if descriptor != "" {
				if !strings.HasPrefix(descriptor, "[") {
					descriptor = "[" + descriptor + "]"
				}
				if err := json.Unmarshal([]byte(descriptor), &fields); err != nil {
					return nil, err
				}
			}
			def := base
			def.CapabilityID = c.CapabilityID
			if len(caps) > 1 {
				def.Label = base.Label + " · " + c.Label
			}
			for _, f := range fields {
				if f.ID == c.CapabilityID {
					if f.ConfigFields != nil {
						def.ConfigFields = f.ConfigFields
					}
					if f.DefaultEventCodes != nil {
						def.DefaultEventCodes = f.DefaultEventCodes
					}
					break
				}
			}
			result = append(result, def)
		}
	}
	return result, nil
}

func (s *Service) SaveNotificationChannel(ctx context.Context, id int64, input ChannelInput) (*ChannelView, error) {
	kind := strings.TrimSpace(input.Kind)
	name := strings.TrimSpace(input.Name)
	var row store.NotificationChannel
	if input.CreateInstance {
		if id != 0 {
			return nil, NewError("VALIDATION_ERROR", "仅新实例支持此操作。")
		}
		defs, err := s.NotificationDefinitions(ctx)
		if err != nil {
			return nil, err
		}
		var selected *NotificationChannelDefinitionView
		for i := range defs {
			d := &defs[i]
			if d.Available && d.Kind == kind && d.CapabilityID == input.CapabilityID {
				selected = d
				break
			}
		}
		if selected == nil {
			return nil, NewError("NOTIFICATION_CHANNEL_INVALID", "通知插件不可用，请刷新后重试。")
		}
		name = selected.Label
		disabled := false
		input.Enabled = &disabled
		input.EventCodes = selected.DefaultEventCodes
		input.Config = nil
		row.CapabilityID = &selected.CapabilityID
	}
	if id > 0 {
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			return nil, NewError("NOTIFICATION_CHANNEL_NOT_FOUND", "通知渠道不存在。")
		}
		if kind == "" {
			kind = row.Kind
		}
		if name == "" {
			name = row.Name
		}
	}
	if kind == "" {
		kind = "wecom_robot"
	}
	if name == "" {
		name = "企业微信机器人"
	}
	enabled := true
	if id > 0 {
		enabled = row.Enabled
	}
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	eventCodes := input.EventCodes
	if id > 0 && eventCodes == nil {
		eventCodes = decodeStringArray(row.EventCodes)
	}
	if eventCodes == nil {
		eventCodes = []string{}
	}
	now := time.Now().UTC()
	config := input.Config
	if config == nil {
		config = map[string]any{}
	}
	if id > 0 {
		if row.ConfigEncrypted != "" {
			if plain, decryptErr := s.Decrypt(row.ConfigEncrypted); decryptErr == nil {
				existing := map[string]any{}
				if json.Unmarshal([]byte(plain), &existing) == nil {
					for key, value := range config {
						existing[key] = value
					}
					config = existing
				}
			}
		}
	}
	configBody, err := json.Marshal(config)
	if err != nil {
		return nil, NewError("NOTIFICATION_CHANNEL_INVALID", "通知渠道配置无效。")
	}
	encrypted := ""
	if !input.CreateInstance {
		encrypted, err = s.Encrypt(string(configBody))
		if err != nil {
			return nil, err
		}
	}
	if id > 0 {
		updates := map[string]any{
			"kind": kind, "name": name, "enabled": enabled,
			"event_codes": store.JSONString(eventCodes), "config_encrypted": encrypted,
			"updated_at": now,
		}
		if err := s.Store.DB.WithContext(ctx).Model(&row).Updates(updates).Error; err != nil {
			return nil, err
		}
		row.Kind, row.Name, row.Enabled = kind, name, enabled
		row.EventCodes = store.JSONString(eventCodes)
	} else {
		row = store.NotificationChannel{
			Kind: kind, CapabilityID: row.CapabilityID, Name: name, Enabled: enabled, ConfigEncrypted: encrypted,
			EventCodes: store.JSONString(eventCodes), CreatedAt: now, UpdatedAt: now,
		}
		if err := s.Store.DB.WithContext(ctx).Create(&row).Error; err != nil {
			return nil, err
		}
	}
	return &ChannelView{ID: row.ID, Kind: row.Kind, CapabilityID: row.CapabilityID, Name: row.Name, Enabled: row.Enabled, EventCodes: eventCodes, Configured: encrypted != "", CreatedAt: row.CreatedAt}, nil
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
