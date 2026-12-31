package plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/store"
)

type HostError struct {
	Code    string
	Message string
}

func (e *HostError) Error() string { return e.Message }

func hostError(code, message string) *HostError {
	return &HostError{Code: code, Message: message}
}

type pluginHost struct {
	manager                *Manager
	manifest               Manifest
	capabilitiesRegistered bool
	configOverride         map[string]any
	secretOverride         map[string]string
	readOnly               bool
	invocation             string
}

const (
	maxPluginValueBytes = 1 << 20
	maxPluginTotalBytes = 64 << 20
	maxPluginEntries    = 10000
)

func (h *pluginHost) Log(pluginID, message string) {
	h.manager.logger.Info("plugin log", "plugin", pluginID, "message", message)
}

func (h *pluginHost) Call(ctx context.Context, pluginID, method string, raw json.RawMessage) (any, error) {
	params := map[string]any{}
	if len(raw) > 0 && string(raw) != "null" {
		if err := json.Unmarshal(raw, &params); err != nil {
			return nil, hostError("PLUGIN_INVALID_REQUEST", "插件参数必须是 JSON 对象。")
		}
	}
	if h.readOnly && hostMethodWrites(method) {
		return nil, hostError("PLUGIN_UNAUTHORIZED", "测试连接不能修改插件数据。")
	}
	switch method {
	case "re0.request":
		if pluginID != "re0" || !h.manifest.Permissions.ResourceSource || !h.manifest.Permissions.HTTP {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "未授权的连接请求。")
		}
		return h.re0Request(ctx, params)
	case "config.get":
		row, err := h.manager.store.GetPluginInstallation(ctx, pluginID)
		if err != nil {
			return nil, hostError("PLUGIN_NOT_INSTALLED", "插件尚未安装。")
		}
		if h.configOverride != nil {
			values := map[string]any{}
			_ = json.Unmarshal([]byte(row.Config), &values)
			for key, value := range h.configOverride {
				values[key] = value
			}
			return values, nil
		}
		return json.RawMessage(row.Config), nil
	case "storage.get":
		collection := stringParam(params, "collection", "default")
		key := stringParam(params, "key", "")
		if key == "" {
			return nil, hostError("PLUGIN_INVALID_REQUEST", "缺少存储键。")
		}
		value, err := h.manager.store.GetPluginKV(ctx, pluginID, collection, key)
		if err != nil {
			return map[string]any{"value": nil, "found": false}, nil
		}
		return map[string]any{"value": json.RawMessage(value), "found": true}, nil
	case "storage.set":
		if !h.manifest.Permissions.Storage {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明存储权限。")
		}
		collection := stringParam(params, "collection", "default")
		key := stringParam(params, "key", "")
		if !validCollection(collection) || !validKVKey(key) {
			return nil, hostError("PLUGIN_DATA_INVALID", "存储键不合法。")
		}
		encoded, err := json.Marshal(params["value"])
		if err != nil {
			return nil, hostError("PLUGIN_DATA_INVALID", "存储值无法序列化。")
		}
		if len(encoded) > maxPluginValueBytes {
			return nil, hostError("PLUGIN_DATA_QUOTA_EXCEEDED", "单个存储值不能超过 1 MiB。")
		}
		count, bytes, err := h.manager.store.PluginKVUsage(ctx, pluginID)
		if err != nil {
			return nil, err
		}
		if count >= maxPluginEntries || bytes+int64(len(encoded)) > maxPluginTotalBytes {
			return nil, hostError("PLUGIN_DATA_QUOTA_EXCEEDED", "插件数据已超过配额。")
		}
		if err := h.manager.store.PutPluginKV(ctx, pluginID, collection, key, params["value"]); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "storage.delete":
		collection := stringParam(params, "collection", "default")
		key := stringParam(params, "key", "")
		if err := h.manager.store.DeletePluginKV(ctx, pluginID, collection, key); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "storage.list":
		collection := stringParam(params, "collection", "")
		limit := intParam(params, "limit", 100)
		offset := intParam(params, "offset", 0)
		rows, err := h.manager.store.ListPluginKV(ctx, pluginID, collection, limit, offset)
		if err != nil {
			return nil, err
		}
		items := make([]map[string]any, 0, len(rows))
		for _, row := range rows {
			items = append(items, map[string]any{
				"collection": row.Collection, "key": row.Key,
				"value": json.RawMessage(row.Value), "updatedAt": row.UpdatedAt,
			})
		}
		return map[string]any{"items": items}, nil
	case "storage.clear":
		collection := stringParam(params, "collection", "")
		if err := h.manager.store.DeletePluginKV(ctx, pluginID, collection, ""); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "storage.usage":
		count, bytes, err := h.manager.store.PluginKVUsage(ctx, pluginID)
		if err != nil {
			return nil, err
		}
		return map[string]any{"entries": count, "bytes": bytes}, nil
	case "secrets.get":
		if !h.manifest.Permissions.Secrets {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明密钥权限。")
		}
		key := stringParam(params, "key", "")
		if value, ok := h.secretOverride[key]; ok {
			return map[string]any{"value": value}, nil
		}
		encrypted, err := h.manager.store.GetPluginSecret(ctx, pluginID, key)
		if err != nil {
			return map[string]any{"value": ""}, nil
		}
		plain, err := domain.DecryptSecret(encrypted, h.manager.encryptionKey)
		if err != nil {
			return map[string]any{"value": ""}, nil
		}
		return map[string]any{"value": plain}, nil
	case "secrets.set":
		if !h.manifest.Permissions.Secrets {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明密钥权限。")
		}
		key := stringParam(params, "key", "")
		if !validKVKey(key) {
			return nil, hostError("PLUGIN_DATA_INVALID", "密钥名不合法。")
		}
		value := stringParam(params, "value", "")
		encrypted, err := domain.EncryptSecret(value, h.manager.encryptionKey)
		if err != nil {
			return nil, err
		}
		if err := h.manager.store.PutPluginSecret(ctx, pluginID, key, encrypted); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "secrets.delete":
		key := stringParam(params, "key", "")
		return map[string]any{"ok": true}, h.manager.store.DeletePluginSecret(ctx, pluginID, key)
	case "http.request":
		return h.httpRequest(ctx, params)
	case "capabilities.list":
		rows, err := h.manager.store.ListPluginCapabilitiesByPlugin(ctx, pluginID)
		if err != nil {
			return nil, err
		}
		active := make([]store.PluginCapability, 0, len(rows))
		for _, row := range rows {
			if row.Status == "active" {
				active = append(active, row)
			}
		}
		return active, nil
	case "capabilities.set":
		if !h.manifest.Permissions.Services {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明平台服务权限。")
		}
		values, err := parseCapabilities(params)
		if err != nil {
			return nil, err
		}
		for _, capability := range values {
			if capability.Type == "resource-source" && !h.manifest.Permissions.ResourceSource {
				return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明资源来源权限。")
			}
		}
		row, err := h.manager.store.GetPluginInstallation(ctx, pluginID)
		if err != nil {
			return nil, hostError("PLUGIN_NOT_INSTALLED", "插件尚未安装。")
		}
		if err := h.manager.store.ReplacePluginCapabilities(ctx, pluginID, row.Version, values); err != nil {
			return nil, err
		}
		h.capabilitiesRegistered = true
		return map[string]any{"ok": true, "count": len(values)}, nil
	case "audit.record":
		if err := h.manager.store.InsertPluginAudit(ctx, pluginID, stringParam(params, "action", "record"), store.JSONString(params)); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "logger.write":
		h.manager.logger.Info("plugin", "plugin", pluginID, "message", stringParam(params, "message", ""))
		return map[string]any{"ok": true}, nil
	case "metadataProvider.search":
		if !h.manifest.Permissions.MetadataProvider {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明元数据提供者权限。")
		}
		mediaType := stringParam(params, "mediaType", "")
		query := stringParam(params, "query", "")
		_ = mediaType
		return h.manager.service.SearchMetadata(ctx, pluginID, query, intParam(params, "page", 1))
	case "metadataProvider.discoverAll":
		if !h.manifest.Permissions.MetadataProvider {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明元数据提供者权限。")
		}
		return h.manager.service.DiscoverMetadata(ctx, pluginID)
	case "metadataProvider.detail":
		if !h.manifest.Permissions.MetadataProvider {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明元数据提供者权限。")
		}
		return h.manager.service.MetadataDetail(ctx, pluginID, stringParam(params, "mediaType", ""), stringParam(params, "externalId", ""))
	case "metadataProvider.season":
		if !h.manifest.Permissions.MetadataProvider {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明元数据提供者权限。")
		}
		return h.manager.service.MetadataSeason(ctx, pluginID, stringParam(params, "externalId", ""), intParam(params, "seasonNumber", 1))
	case "subscriptions.find":
		if !h.manifest.Permissions.Subscriptions {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明订阅权限。")
		}
		return h.manager.service.Catalog(ctx, domain.CatalogQuery{MetadataSource: pluginID, ExternalID: stringParam(params, "externalId", ""), MediaType: stringParam(params, "mediaType", ""), Limit: 10})
	case "subscriptions.ensureMovie":
		if !h.manifest.Permissions.Subscriptions {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明订阅权限。")
		}
		return h.manager.service.CreateSubscriptions(ctx, domain.Identity{MetadataSource: pluginID, ExternalID: stringParam(params, "externalId", ""), MediaType: "movie"}, []int{0}, nil, pluginID, stringParam(params, "subscriberName", ""), "插件")
	case "subscriptions.ensureTv":
		if !h.manifest.Permissions.Subscriptions {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明订阅权限。")
		}
		seasons, _ := intSlice(params["seasonNumbers"])
		return h.manager.service.CreateSubscriptions(ctx, domain.Identity{MetadataSource: pluginID, ExternalID: stringParam(params, "externalId", ""), MediaType: "tv"}, seasons, nil, pluginID, stringParam(params, "subscriberName", ""), "插件")
	case "subscriptions.ensureFromMetadata":
		if !h.manifest.Permissions.Subscriptions {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明订阅权限。")
		}
		identity := domain.Identity{MetadataSource: stringParam(params, "metadataSource", pluginID), ExternalID: stringParam(params, "externalId", ""), MediaType: stringParam(params, "mediaType", "")}
		seasons, _ := intSlice(params["seasonNumbers"])
		if identity.MediaType == "movie" && len(seasons) == 0 {
			seasons = []int{0}
		}
		return h.manager.service.CreateSubscriptions(ctx, identity, seasons, nil, pluginID, stringParam(params, "subscriberName", ""), "插件")
	case "cloudAccounts.list":
		if !h.manifest.Permissions.CloudClient {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明网盘客户端权限。")
		}
		return h.manager.service.ListCloudAccounts(ctx)
	case "notifications.emit":
		eventCode := stringParam(params, "eventCode", "plugin.event")
		if !notificationAllowed(h.manifest.Permissions.Notifications, eventCode) {
			return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明该通知事件权限。")
		}
		return h.manager.service.Notify(ctx, eventCode, stringParam(params, "severity", "info"), stringParam(params, "title", ""), stringParam(params, "body", ""), stringParam(params, "linkPath", ""), stringParam(params, "dedupeKey", ""), nil)
	default:
		return nil, hostError("PLUGIN_INVALID_REQUEST", "不支持的宿主方法："+method)
	}
}

func hostMethodWrites(method string) bool {
	switch method {
	case "storage.set", "storage.delete", "storage.clear",
		"secrets.set", "secrets.delete",
		"capabilities.set", "audit.record",
		"metadataProvider.discoverAll",
		"subscriptions.ensureMovie", "subscriptions.ensureTv", "subscriptions.ensureFromMetadata",
		"notifications.emit":
		return true
	default:
		return false
	}
}

func (h *pluginHost) httpRequest(ctx context.Context, params map[string]any) (any, error) {
	if !h.manifest.Permissions.HTTP {
		return nil, hostError("PLUGIN_UNAUTHORIZED", "插件未声明网络权限。")
	}
	rawURL := stringParam(params, "url", "")
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return nil, hostError("PLUGIN_HTTP_BLOCKED", "插件网络请求必须是 HTTPS。")
	}
	if !networkAllowed(h.manifest.Permissions.Network, parsed.Hostname()) {
		return nil, hostError("PLUGIN_HTTP_BLOCKED", "域名不在插件网络白名单中。")
	}
	if ip := net.ParseIP(parsed.Hostname()); ip != nil && isPrivateIP(ip) {
		return nil, hostError("PLUGIN_HTTP_BLOCKED", "禁止访问私网地址。")
	}
	method := strings.ToUpper(stringParam(params, "method", "GET"))
	body := stringParam(params, "body", "")
	timeout := time.Duration(intParam(params, "timeoutMs", 15000)) * time.Millisecond
	maxBytes := intParam(params, "maxBytes", 5<<20)
	if maxBytes <= 0 || maxBytes > 8<<20 {
		maxBytes = 5 << 20
	}
	request, err := http.NewRequestWithContext(ctx, method, parsed.String(), bytes.NewBufferString(body))
	if err != nil {
		return nil, hostError("PLUGIN_INVALID_REQUEST", "插件网络请求无效。")
	}
	if headers, ok := params["headers"].(map[string]any); ok {
		for key, value := range headers {
			if text, ok := value.(string); ok {
				request.Header.Set(key, text)
			}
		}
	}
	client := &http.Client{Timeout: timeout}
	response, err := client.Do(request)
	if err != nil {
		return nil, hostError("PLUGIN_UPSTREAM_ERROR", "插件网络请求失败。")
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, int64(maxBytes)+1))
	if err != nil {
		return nil, hostError("PLUGIN_UPSTREAM_ERROR", "读取插件网络响应失败。")
	}
	if len(data) > maxBytes {
		return nil, hostError("PLUGIN_UPSTREAM_ERROR", "插件网络响应超过大小限制。")
	}
	headers := map[string]string{}
	for key, values := range response.Header {
		headers[key] = strings.Join(values, ", ")
	}
	return map[string]any{"status": response.StatusCode, "headers": headers, "body": string(data)}, nil
}

func (m *Manager) DeliverNotification(ctx context.Context, pluginID string, config map[string]any, title, body string) error {
	row, err := m.store.GetPluginInstallation(ctx, pluginID)
	if err != nil {
		return domain.NewError("NOTIFICATION_CHANNEL_INVALID", "通知插件尚未安装。")
	}
	if !row.Enabled {
		return domain.NewError("NOTIFICATION_CHANNEL_INVALID", "通知插件已停用。")
	}
	manifest, err := m.Manifest(*row)
	if err != nil {
		return domain.NewError("NOTIFICATION_CHANNEL_INVALID", "通知插件清单无效。")
	}
	if !manifest.Permissions.NotificationChannel {
		return domain.NewError("NOTIFICATION_CHANNEL_INVALID", "插件未声明通知渠道能力。")
	}
	result, err := m.Invoke(ctx, pluginID, "notification-deliver", map[string]any{
		"config": config, "title": title, "body": body,
	})
	if err != nil {
		return err
	}
	var output struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(result, &output); err != nil {
		return domain.NewError("NOTIFICATION_SEND_FAILED", "通知插件返回内容无效。")
	}
	if !output.OK {
		message := output.Error
		if message == "" {
			message = "通知插件投递失败。"
		}
		return domain.NewError("NOTIFICATION_SEND_FAILED", message)
	}
	return nil
}

func networkAllowed(allowlist []string, host string) bool {
	host = strings.ToLower(strings.TrimSpace(host))
	for _, item := range allowlist {
		parsed, err := url.Parse(item)
		if err != nil {
			continue
		}
		pattern := strings.ToLower(parsed.Hostname())
		if pattern == host {
			return true
		}
		if strings.HasPrefix(pattern, "*.") && strings.HasSuffix(host, strings.TrimPrefix(pattern, "*")) {
			return true
		}
	}
	return false
}

func isPrivateIP(ip net.IP) bool {
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified()
}

var collectionPattern = regexp.MustCompile(`^[a-z][a-z0-9._-]{0,63}$`)
var kvKeyPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$`)

func validCollection(value string) bool { return collectionPattern.MatchString(value) }
func validKVKey(value string) bool      { return kvKeyPattern.MatchString(value) }

func ValidateStorageIdentity(collection, key string) bool {
	return validCollection(collection) && validKVKey(key)
}

func notificationAllowed(events []string, eventCode string) bool {
	for _, allowed := range events {
		if allowed == "*" || allowed == eventCode {
			return true
		}
	}
	return false
}

func stringParam(params map[string]any, key, fallback string) string {
	if value, ok := params[key].(string); ok {
		return value
	}
	return fallback
}

func intParam(params map[string]any, key string, fallback int) int {
	switch value := params[key].(type) {
	case float64:
		return int(value)
	case int:
		return value
	}
	return fallback
}

func intSlice(value any) ([]int, bool) {
	body, err := json.Marshal(value)
	if err != nil {
		return nil, false
	}
	var output []int
	if err := json.Unmarshal(body, &output); err != nil {
		return nil, false
	}
	return output, true
}

func parseCapabilities(params map[string]any) ([]store.PluginCapability, error) {
	raw, ok := params["capabilities"]
	if !ok {
		return nil, hostError("PLUGIN_INVALID_REQUEST", "缺少 capabilities。")
	}
	body, err := json.Marshal(raw)
	if err != nil {
		return nil, err
	}
	var items []struct {
		ID          string `json:"id"`
		Type        string `json:"type"`
		Label       string `json:"label"`
		Description string `json:"description"`
	}
	if err := json.Unmarshal(body, &items); err != nil {
		return nil, hostError("PLUGIN_INVALID_REQUEST", "capabilities 结构不合法。")
	}
	output := make([]store.PluginCapability, 0, len(items))
	for _, item := range items {
		if item.ID == "" || item.Type == "" {
			return nil, hostError("PLUGIN_INVALID_REQUEST", "能力必须包含 id 和 type。")
		}
		if !capabilitySet[item.Type] {
			return nil, hostError("PLUGIN_INVALID_REQUEST", fmt.Sprintf("未知能力类型 %q。", item.Type))
		}
		descriptor, _ := json.Marshal(raw)
		output = append(output, store.PluginCapability{
			CapabilityID: item.ID, Type: item.Type, Label: item.Label,
			Description: item.Description, Descriptor: string(descriptor),
		})
	}
	return output, nil
}

var _ = fmt.Sprintf
