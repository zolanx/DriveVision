package plugins

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/cloudprovider"
	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/store"
)

type builtinPlugin struct {
	id          string
	name        string
	description string
	version     string
	capability  string
	pluginType  string
	activation  string
	network     []string
	config      []ConfigField
	dataView    bool
	purge       bool
	reset       bool
	defaultOff  bool
}

type ScheduledTask struct {
	PluginID string
	Cron     string
}

var builtinPlugins = []builtinPlugin{
	{id: "tmdb", name: "TMDB", description: "The Movie Database 元数据源。", version: "1.0.0", capability: "metadata-provider", activation: "required", network: []string{"https://api.themoviedb.org", "https://api.tmdb.org", "https://image.tmdb.org"}, reset: true},
	{id: "douban", name: "豆瓣", description: "豆瓣元数据源。", version: "1.0.0", capability: "metadata-provider", activation: "always-on", network: []string{"https://m.douban.com"}},
	{id: "douban-wish", name: "豆瓣想看", description: "同步豆瓣想看列表。", version: "1.0.0", capability: "task", pluginType: "subscription", activation: "toggle", network: []string{"https://www.douban.com"}, dataView: true, purge: true, reset: true, defaultOff: true,
		config: []ConfigField{
			{Key: "scheduleEnabled", Label: "启用定时同步", Type: "boolean", DefaultValue: true},
			{Key: "cron", Label: "执行周期", Type: "cron", Required: true, DefaultValue: "*/30 * * * *", Help: "5 位 cron 表达式，按系统时区解释。"},
			{Key: "days", Label: "同步天数", Type: "number", Required: true, DefaultValue: 7, Help: "只同步最近多少天的想看记录，范围 1–365。"},
			{Key: "users", Label: "豆瓣用户", Type: "textarea", Help: "每行一个豆瓣 ID 或主页链接。"},
			{Key: "notify", Label: "完成后发送通知", Type: "boolean", DefaultValue: false},
		}},
	{id: pansouPluginID, name: "盘搜", description: "通过 PanSou 公共或自建实例搜索网盘分享资源。", version: "1.0.0", capability: "resource-source", activation: "toggle", network: []string{pansouDefaultBaseURL}, reset: true,
		config: []ConfigField{
			{Key: "baseUrl", Label: "实例地址", Type: "url", Required: true, DefaultValue: pansouDefaultBaseURL, Help: "填写 PanSou 服务地址，默认使用公共实例。"},
		}},
	{id: juyingPluginID, name: "聚影", description: "使用个人只读 API Key 查询聚影影视资源。", version: "1.0.0", capability: "resource-source", activation: "toggle", network: []string{juyingDefaultBaseURL}, reset: true, defaultOff: true,
		config: []ConfigField{
			{Key: "apiKey", Label: "API Key", Type: "pass" + "word", Secret: true, Required: true, Help: "聚影个人只读 API Key，加密保存在服务端。"},
		}},
	{id: "wecom_robot", name: "企业微信机器人", description: "企业微信机器人通知渠道。", version: "1.0.0", capability: "notification-channel", activation: "toggle", network: []string{"https://qyapi.weixin.qq.com"}, reset: true,
		config: []ConfigField{
			{Key: "notificationRetentionDays", Label: "通知数据保留天数", Type: "number", Required: true, DefaultValue: 30, Help: "范围 1–365。"},
		}},
	{id: "pan115", name: "115", description: "115 网盘客户端。", version: "1.0.0", capability: "cloud-client", activation: "toggle", network: []string{"https://115.com", "https://webapi.115.com", "https://my.115.com", "https://qrcodeapi.115.com", "https://passportapi.115.com"}, dataView: true},
	{id: "quark", name: "夸克", description: "夸克网盘客户端。", version: "1.0.0", capability: "cloud-client", activation: "toggle", network: []string{"https://drive.quark.cn", "https://pan.quark.cn", "https://uop.quark.cn"}, dataView: true},
	{id: "uc", name: "UC", description: "UC 网盘客户端。", version: "1.0.0", capability: "cloud-client", activation: "toggle", network: []string{"https://pc-api.uc.cn", "https://drive.uc.cn", "https://api.open.uc.cn"}, dataView: true},
	{id: "guangya", name: "光鸭", description: "光鸭网盘客户端。", version: "1.0.0", capability: "cloud-client", activation: "toggle", network: []string{"https://api.guangyapan.com", "https://account.guangyapan.com"}, dataView: true},
	{id: "tianyi", name: "天翼", description: "天翼云盘客户端。", version: "1.0.0", capability: "cloud-client", activation: "toggle", network: []string{"https://cloud.189.cn", "https://api.cloud.189.cn", "https://open.e.189.cn"}, dataView: true},
	{id: "pan123", name: "123 云盘", description: "123 云盘客户端。", version: "1.0.0", capability: "cloud-client", activation: "toggle", network: []string{"https://yun.123pan.com", "https://login.123pan.com"}, dataView: true},
}

func builtinManifest(item builtinPlugin) Manifest {
	configFields := item.config
	if item.id == "guangya" || item.id == "pan123" {
		configFields = []ConfigField{{Key: "offlineMagnet", Label: "磁力离线下载（试用）", Type: "boolean", DefaultValue: false, Help: "启用后适用于该网盘的所有已连接账号，包括自动巡检。实际可用性取决于账号权益和剩余额度。"}}
		if item.id == "guangya" {
			configFields = append(configFields, ConfigField{Key: "offlineED2K", Label: "ED2K 离线下载（试用）", Type: "boolean", DefaultValue: false, Help: "使用光鸭账号的云添加额度，适用于手动下载与巡检。"})
		}
	}
	if item.capability == "metadata-provider" {
		configFields = metadataProviderConfigFields(item.id)
	}
	permissions := Permissions{
		Network: item.network, Storage: true, Secrets: true,
		CloudClient:         item.capability == "cloud-client",
		ResourceSource:      item.capability == "resource-source",
		MetadataProvider:    item.capability == "metadata-provider",
		NotificationChannel: item.capability == "notification-channel",
		Services:            true,
	}
	if item.capability == "metadata-provider" {
		permissions.MetadataSources = []string{item.id}
	}
	if item.capability == "notification-channel" {
		permissions.Notifications = []string{item.id}
		permissions.HTTP = true
	}
	if item.capability == "task" {
		permissions.HTTP = true
		permissions.Scheduler = true
		permissions.Subscriptions = true
		permissions.MetadataSources = []string{"douban"}
		permissions.Notifications = []string{"plugin.run_finished"}
	}
	if item.capability == "resource-source" {
		permissions.HTTP = true
	}
	pluginType := item.pluginType
	if pluginType == "" {
		pluginType = item.capability
	}
	manifest := Manifest{
		SchemaVersion: 1, ID: item.id, Name: item.name, Description: item.description,
		Version: item.version, Author: "内置", APIVersion: "1.0", Runtime: "wasm",
		Activation: item.activation, Type: pluginType, Entry: "plugin.wasm",
		Capabilities: []string{item.capability}, Permissions: permissions, ConfigFields: configFields,
		UI:                UIConfig{Entry: "ui/index.html", Pages: []UIPage{{Key: "data", Title: "插件数据"}}},
		DataRetentionDays: 30,
		DataView:          item.dataView,
		Purge:             item.purge,
		Reset:             item.reset,
	}
	if item.capability == "resource-source" {
		manifest.UI = UIConfig{}
		manifest.DataRetentionDays = 0
	}
	return manifest
}

func metadataProviderConfigFields(providerID string) []ConfigField {
	for _, provider := range domain.MetadataProviderDefinitions() {
		if provider.ID != providerID {
			continue
		}
		fields := make([]ConfigField, 0, len(provider.Fields))
		for _, field := range provider.Fields {
			fields = append(fields, ConfigField{
				Key:          field.Key,
				Label:        field.Label,
				Type:         field.Type,
				Secret:       field.Secret,
				Required:     field.Required,
				DefaultValue: field.Default,
				Help:         field.Help,
				Options:      field.Options,
			})
		}
		return fields
	}
	return nil
}

// SeedBuiltins installs the built-in plugin records without writing packages.
func (m *Manager) SeedBuiltins(ctx context.Context) error {
	for _, item := range builtinPlugins {
		existing, err := m.store.GetPluginInstallation(ctx, item.id)
		if err == nil {
			manifest := builtinManifest(item)
			encoded, encodeErr := json.Marshal(manifest)
			if encodeErr != nil {
				return encodeErr
			}
			existing.Version = item.version
			existing.Manifest = string(encoded)
			existing.Source = "builtin"
			if err := m.store.SavePluginInstallation(ctx, existing); err != nil {
				return fmt.Errorf("refresh builtin plugin %s: %w", item.id, err)
			}
			if err := m.seedBuiltinCapabilities(ctx, item, manifest); err != nil {
				return fmt.Errorf("refresh builtin capabilities %s: %w", item.id, err)
			}
			continue
		}
		manifest := builtinManifest(item)
		encoded, err := json.Marshal(manifest)
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		row := &store.PluginInstallation{
			PluginID: item.id, Enabled: !item.defaultOff, Config: "{}", Status: "installed",
			InstalledAt: now, Version: item.version, Manifest: string(encoded), Source: "builtin",
		}
		if err := m.store.SavePluginInstallation(ctx, row); err != nil {
			return fmt.Errorf("seed builtin plugin %s: %w", item.id, err)
		}
		if err := m.seedBuiltinCapabilities(ctx, item, manifest); err != nil {
			return fmt.Errorf("seed builtin capabilities %s: %w", item.id, err)
		}
	}
	return nil
}

func (m *Manager) seedBuiltinCapabilities(ctx context.Context, item builtinPlugin, manifest Manifest) error {
	if item.capability != "resource-source" {
		return nil
	}
	descriptor, err := json.Marshal(map[string]any{
		"id": item.id, "type": "resource-source", "label": item.name, "description": item.description,
	})
	if err != nil {
		return err
	}
	return m.store.ReplacePluginCapabilities(ctx, item.id, item.version, []store.PluginCapability{{
		CapabilityID: item.id,
		Type:         "resource-source",
		Label:        item.name,
		Description:  item.description,
		Descriptor:   string(descriptor),
	}})
}

func (m *Manager) ScheduledTasks(ctx context.Context) []ScheduledTask {
	rows, err := m.store.ListPluginInstallations(ctx)
	if err != nil {
		return nil
	}
	output := make([]ScheduledTask, 0)
	for _, row := range rows {
		if !row.Enabled {
			continue
		}
		var manifest Manifest
		if json.Unmarshal([]byte(row.Manifest), &manifest) != nil {
			continue
		}
		hasTask := false
		for _, capability := range manifest.Capabilities {
			if capability == "task" {
				hasTask = true
				break
			}
		}
		if !hasTask {
			continue
		}
		config := map[string]any{}
		if strings.TrimSpace(row.Config) != "" {
			_ = json.Unmarshal([]byte(row.Config), &config)
		}
		if enabled, ok := config["scheduleEnabled"].(bool); ok && !enabled {
			continue
		}
		cronExpr, _ := config["cron"].(string)
		cronExpr = strings.TrimSpace(cronExpr)
		if cronExpr == "" {
			cronExpr = "*/30 * * * *"
		}
		output = append(output, ScheduledTask{PluginID: row.PluginID, Cron: cronExpr})
	}
	return output
}

func (m *Manager) CleanupExpiredData(ctx context.Context) (int64, error) {
	rows, err := m.store.ListPluginInstallations(ctx)
	if err != nil {
		return 0, err
	}
	var removed int64
	for _, row := range rows {
		var manifest Manifest
		if json.Unmarshal([]byte(row.Manifest), &manifest) != nil || manifest.DataRetentionDays <= 0 {
			continue
		}
		cutoff := time.Now().UTC().AddDate(0, 0, -manifest.DataRetentionDays)
		result := m.store.DB.WithContext(ctx).
			Where("plugin_id = ? AND updated_at < ?", row.PluginID, cutoff).
			Delete(&store.PluginKV{})
		if result.Error != nil {
			return removed, result.Error
		}
		removed += result.RowsAffected
	}
	return removed, nil
}

func (m *Manager) RunScheduledTask(ctx context.Context, pluginID string) (string, error) {
	if isBuiltinPlugin(pluginID) {
		result, err := m.invokeBuiltinPlatform(ctx, pluginID, "task.run",
			json.RawMessage(`{"trigger":"scheduled"}`))
		if err != nil {
			_ = m.store.MarkPluginRun(ctx, pluginID, "failed", err.Error())
			return "", err
		}
		message := string(result)
		_ = m.store.MarkPluginRun(ctx, pluginID, "success", message)
		return message, nil
	}
	raw, err := m.Invoke(ctx, pluginID, "task.run", map[string]any{"trigger": "scheduled"})
	if err != nil {
		_ = m.store.MarkPluginRun(ctx, pluginID, "failed", err.Error())
		return "", err
	}
	message, ok := parseTaskResult(raw)
	if !ok {
		_ = m.store.MarkPluginRun(ctx, pluginID, "failed", message)
		return message, errors.New(message)
	}
	_ = m.store.MarkPluginRun(ctx, pluginID, "success", message)
	return message, nil
}

// CloudFileCapabilities reports the file-management capabilities of a cloud client.
func (m *Manager) CloudFileCapabilities(ctx context.Context, pluginID string) domain.CloudFileCapabilities {
	if provider := m.provider(pluginID); provider != nil {
		_, browse := provider.(cloudprovider.FileBrowser)
		_, move := provider.(cloudprovider.FileMover)
		_, copyFiles := provider.(cloudprovider.FileCopier)
		_, deleteFiles := provider.(cloudprovider.FileDeleter)
		_, rename := provider.(cloudprovider.FileRenamer)
		capabilities := domain.CloudFileCapabilities{
			Browse: browse, Move: move, Copy: copyFiles, Delete: deleteFiles, Rename: rename,
		}
		if !browse {
			capabilities.BrowseReason = "当前网盘客户端不支持浏览目录。"
		}
		if !move {
			capabilities.MoveReason = "当前网盘客户端不支持文件移动。"
		}
		if !copyFiles {
			capabilities.CopyReason = "当前网盘客户端不支持文件复制。"
		}
		if !deleteFiles {
			capabilities.DeleteReason = "当前网盘客户端不支持删除文件。"
		}
		if !rename {
			capabilities.RenameReason = "当前网盘客户端不支持文件重命名。"
		}
		return capabilities
	}
	return domain.StaticCloudFileCapabilities(ctx, m.store, pluginID)
}

func (m *Manager) invokeBuiltin(ctx context.Context, pluginID, method string, params json.RawMessage) (json.RawMessage, bool, error) {
	provider := m.provider(pluginID)
	if provider == nil {
		if isBuiltinPlugin(pluginID) {
			result, err := m.invokeBuiltinPlatform(ctx, pluginID, method, params)
			return result, true, err
		}
		return nil, false, nil
	}
	values := map[string]any{}
	if len(params) > 0 && string(params) != "null" {
		if err := json.Unmarshal(params, &values); err != nil {
			return nil, true, failBuiltin("PLUGIN_INVALID_REQUEST", "插件参数必须是 JSON 对象。")
		}
	}
	switch method {
	case "cloud.login.start", "cloudClient.login.start":
		sessionID := builtinString(values, "sessionId")
		if sessionID == "" {
			sessionID = randomBytes(16)
		}
		var started *cloudprovider.LoginStartResult
		var err error
		if loginClient, ok := provider.(cloudprovider.LoginClientProvider); ok {
			started, err = loginClient.LoginStartWithClient(ctx, sessionID, builtinString(values, "client"))
		} else {
			started, err = provider.LoginStart(ctx, sessionID)
		}
		if err != nil {
			return nil, true, err
		}
		reconnectID := builtinOptionalInt64(values, "reconnectAccountId")
		if reconnectID != nil {
			if account, _, err := m.service.CloudAccountCredential(ctx, *reconnectID); err != nil ||
				account.CloudClientID != pluginID || account.Status != "expired" {
				return nil, true, failBuiltin("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "该网盘账号当前无法重新登录。")
			}
		}
		m.loginMu.Lock()
		m.loginSessions[sessionID] = cloudLoginSession{reconnectAccountID: reconnectID}
		m.loginMu.Unlock()
		encoded, _ := json.Marshal(started)
		return encoded, true, nil
	case "cloud.login.poll", "cloudClient.login.poll":
		sessionID := builtinString(values, "sessionId")
		polled, err := provider.LoginPoll(ctx, sessionID)
		if err != nil {
			return nil, true, err
		}
		if polled.Status == "success" {
			credentialType := polled.CredentialType
			if credentialType == "" {
				credentialType = "cookie"
			}
			m.loginMu.Lock()
			session := m.loginSessions[sessionID]
			delete(m.loginSessions, sessionID)
			m.loginMu.Unlock()
			account, saveErr := m.saveCloudLogin(ctx, pluginID, polled, credentialType, session.reconnectAccountID)
			if saveErr != nil {
				return nil, true, saveErr
			}
			if account != nil {
				polled.Credential = ""
				encoded, _ := json.Marshal(map[string]any{
					"status": "success", "accountId": account.ID, "displayName": account.DisplayName,
				})
				return encoded, true, nil
			}
		}
		if polled.Status == "expired" {
			m.loginMu.Lock()
			delete(m.loginSessions, sessionID)
			m.loginMu.Unlock()
		}
		encoded, _ := json.Marshal(polled)
		return encoded, true, nil
	case "cloud.transfer":
		accountID := builtinInt64(values, "accountId")
		account, credential, err := m.service.CloudAccountCredential(ctx, accountID)
		if err != nil {
			return nil, true, failBuiltin("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "网盘账号不存在。")
		}
		result, err := provider.Transfer(ctx, credential, builtinString(values, "shareUrl"),
			builtinString(values, "accessCode"), builtinString(values, "targetPath"))
		if err != nil {
			return nil, true, err
		}
		if result.UpdatedCredential != "" {
			if encrypted, err := m.service.Encrypt(result.UpdatedCredential); err == nil {
				_ = m.store.DB.WithContext(ctx).Model(&store.CloudAccount{}).Where("id = ?", account.ID).
					Updates(map[string]any{"credential_encrypted": encrypted, "updated_at": time.Now().UTC()}).Error
			}
		}
		encoded, _ := json.Marshal(result)
		return encoded, true, nil
	case "cloud.list":
		browser, ok := provider.(cloudprovider.FileBrowser)
		if !ok {
			return nil, true, failBuiltin("CLOUD_CLIENT_NOT_SUPPORTED", "当前网盘客户端不支持浏览目录。")
		}
		accountID := builtinInt64(values, "accountId")
		_, credential, err := m.service.CloudAccountCredential(ctx, accountID)
		if err != nil {
			return nil, true, failBuiltin("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "网盘账号不存在。")
		}
		files, err := browser.ListFiles(ctx, credential, builtinString(values, "parentId"))
		if err != nil {
			return nil, true, err
		}
		encoded, _ := json.Marshal(files)
		return encoded, true, nil
	case "cloud.move":
		mover, ok := provider.(cloudprovider.FileMover)
		if !ok {
			return nil, true, failBuiltin("CLOUD_CLIENT_NOT_SUPPORTED", "当前网盘客户端不支持移动文件。")
		}
		accountID := builtinInt64(values, "accountId")
		_, credential, err := m.service.CloudAccountCredential(ctx, accountID)
		if err != nil {
			return nil, true, failBuiltin("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "网盘账号不存在。")
		}
		fileIDs := builtinStrings(values, "fileIds")
		if err := mover.MoveFiles(ctx, credential, fileIDs, builtinString(values, "targetPath")); err != nil {
			return nil, true, err
		}
		encoded, _ := json.Marshal(map[string]any{"moved": len(fileIDs)})
		return encoded, true, nil
	case "cloud.copy":
		copier, ok := provider.(cloudprovider.FileCopier)
		if !ok {
			return nil, true, failBuiltin("CLOUD_CLIENT_NOT_SUPPORTED", "当前网盘客户端不支持复制文件。")
		}
		accountID := builtinInt64(values, "accountId")
		_, credential, err := m.service.CloudAccountCredential(ctx, accountID)
		if err != nil {
			return nil, true, failBuiltin("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "网盘账号不存在。")
		}
		files := builtinCloudFiles(values, "files")
		if err := copier.CopyFiles(ctx, credential, files, builtinString(values, "targetPath")); err != nil {
			return nil, true, err
		}
		encoded, _ := json.Marshal(map[string]any{"copied": len(files)})
		return encoded, true, nil
	case "cloud.delete":
		deleter, ok := provider.(cloudprovider.FileDeleter)
		if !ok {
			return nil, true, failBuiltin("CLOUD_CLIENT_NOT_SUPPORTED", "当前网盘客户端不支持删除文件。")
		}
		accountID := builtinInt64(values, "accountId")
		_, credential, err := m.service.CloudAccountCredential(ctx, accountID)
		if err != nil {
			return nil, true, failBuiltin("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "网盘账号不存在。")
		}
		files := builtinCloudFiles(values, "files")
		if err := deleter.DeleteFiles(ctx, credential, files); err != nil {
			return nil, true, err
		}
		encoded, _ := json.Marshal(map[string]any{"deleted": len(files)})
		return encoded, true, nil
	case "cloud.rename":
		renamer, ok := provider.(cloudprovider.FileRenamer)
		if !ok {
			return nil, true, failBuiltin("CLOUD_CLIENT_NOT_SUPPORTED", "当前网盘客户端不支持重命名文件。")
		}
		accountID := builtinInt64(values, "accountId")
		_, credential, err := m.service.CloudAccountCredential(ctx, accountID)
		if err != nil {
			return nil, true, failBuiltin("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "网盘账号不存在。")
		}
		if err := renamer.RenameFile(ctx, credential, builtinString(values, "fileId"), builtinString(values, "newName")); err != nil {
			return nil, true, err
		}
		encoded, _ := json.Marshal(map[string]any{"renamed": true})
		return encoded, true, nil
	case "cloud.strm":
		accountID := builtinInt64(values, "accountId")
		_, credential, err := m.service.CloudAccountCredential(ctx, accountID)
		if err != nil {
			return nil, true, failBuiltin("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "网盘账号不存在。")
		}
		source, err := provider.Stream(ctx, credential, builtinString(values, "remoteFileId"))
		if err != nil {
			return nil, true, err
		}
		encoded, _ := json.Marshal(source)
		return encoded, true, nil
	case "cloud.validate", "cloudClient.request":
		accountID := builtinInt64(values, "accountId")
		_, credential, err := m.service.CloudAccountCredential(ctx, accountID)
		if err != nil {
			return nil, true, failBuiltin("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "网盘账号不存在。")
		}
		quota, err := provider.Validate(ctx, credential)
		if err != nil {
			return nil, true, err
		}
		encoded, _ := json.Marshal(quota)
		return encoded, true, nil
	}
	result, err := m.invokeBuiltinPlatform(ctx, pluginID, method, params)
	return result, true, err
}

func (m *Manager) saveCloudLogin(ctx context.Context, pluginID string, polled *cloudprovider.LoginPollResult, credentialType string, reconnectID *int64) (*domain.CloudAccountView, error) {
	return m.service.SaveCloudAccountLogin(
		ctx, pluginID, polled.Credential, credentialType, polled.DisplayName,
		reconnectID, polled.ExternalAccountID, polled.QuotaTotal, polled.QuotaUsed,
	)
}

func isBuiltinPlugin(id string) bool {
	for _, item := range builtinPlugins {
		if item.id == id {
			return true
		}
	}
	return false
}

func (m *Manager) invokeBuiltinPlatform(ctx context.Context, pluginID, method string, params json.RawMessage) (json.RawMessage, error) {
	switch method {
	case "plugin.initialize":
		row, err := m.store.GetPluginInstallation(ctx, pluginID)
		if err != nil {
			return nil, failBuiltin("PLUGIN_NOT_INSTALLED", "插件尚未安装。")
		}
		manifest, _ := m.Manifest(*row)
		encoded, _ := json.Marshal(map[string]any{"pluginId": pluginID, "manifest": manifest})
		return encoded, nil
	case "plugin.dataView":
		if pluginID == doubanWishPluginID {
			view, err := doubanWishDataView(ctx, m.store)
			if err != nil {
				return nil, err
			}
			encoded, _ := json.Marshal(view)
			return encoded, nil
		}
		view, err := m.builtinDataView(ctx, pluginID)
		if err != nil {
			return nil, err
		}
		encoded, _ := json.Marshal(view)
		return encoded, nil
	case "cloudAccounts.list":
		accounts, err := m.service.ListCloudAccounts(ctx)
		if err != nil {
			return nil, err
		}
		encoded, _ := json.Marshal(map[string]any{"accounts": accounts})
		return encoded, nil
	case "cloudFiles.list":
		var files []store.CloudFile
		_ = m.store.DB.WithContext(ctx).Order("updated_at desc").Limit(50).Find(&files).Error
		encoded, _ := json.Marshal(map[string]any{"files": files})
		return encoded, nil
	case "resource.search":
		return m.builtinResourceSearch(ctx, pluginID, params)
	case "resource.test":
		result, err := m.builtinResourceTest(ctx, pluginID, params)
		if err != nil {
			return nil, err
		}
		encoded, _ := json.Marshal(result)
		return encoded, nil
	case "metadataProvider.exploreOptions":
		var request struct {
			Filters map[string][]string `json:"filters"`
		}
		if len(params) > 0 && string(params) != "null" {
			if err := json.Unmarshal(params, &request); err != nil {
				return nil, failBuiltin("PLUGIN_INVALID_REQUEST", "探索筛选参数不合法。")
			}
		}
		options, err := m.service.BuiltinExploreOptions(ctx, pluginID, request.Filters)
		if err != nil {
			return nil, err
		}
		encoded, _ := json.Marshal(options)
		return encoded, nil
	case "metadataProvider.explore":
		var request domain.ExploreQuery
		if len(params) > 0 && string(params) != "null" {
			if err := json.Unmarshal(params, &request); err != nil {
				return nil, failBuiltin("PLUGIN_INVALID_REQUEST", "探索查询参数不合法。")
			}
		}
		page, err := m.service.BuiltinExploreMetadata(ctx, pluginID, request)
		if err != nil {
			return nil, err
		}
		encoded, _ := json.Marshal(page)
		return encoded, nil
	case "doubanWish.run", "task.run":
		if pluginID != doubanWishPluginID {
			return nil, failBuiltin("PLUGIN_NOT_SUPPORTED", "内置插件不支持该操作。")
		}
		values := map[string]any{}
		if len(params) > 0 && string(params) != "null" {
			_ = json.Unmarshal(params, &values)
		}
		trigger := "manual"
		if values["trigger"] == "scheduled" || values["trigger"] == "cron" {
			trigger = "scheduled"
		}
		summary, err := m.runDoubanWish(ctx, trigger)
		if err != nil {
			return nil, err
		}
		encoded, _ := json.Marshal(summary)
		return encoded, nil
	}
	return nil, failBuiltin("PLUGIN_NOT_SUPPORTED", "内置插件不支持该操作。")
}

func (m *Manager) builtinDataView(ctx context.Context, pluginID string) (map[string]any, error) {
	accounts, _ := m.service.ListCloudAccounts(ctx)
	filtered := make([]map[string]any, 0)
	for _, account := range accounts {
		if account.CloudClientID == pluginID {
			filtered = append(filtered, map[string]any{
				"name": account.DisplayName, "status": account.Status,
				"quotaUsed": account.QuotaUsed, "quotaTotal": account.QuotaTotal,
			})
		}
	}
	var files []store.CloudFile
	_ = m.store.DB.WithContext(ctx).Where("cloud_account_id IN (?)",
		m.store.DB.Model(&store.CloudAccount{}).Select("id").Where("cloud_client_id = ?", pluginID)).
		Order("updated_at desc").Limit(50).Find(&files).Error
	fileRows := make([]map[string]any, 0, len(files))
	for _, file := range files {
		fileRows = append(fileRows, map[string]any{
			"path": file.RemotePath, "state": file.State, "size": file.Size,
		})
	}
	return map[string]any{
		"title":       pluginID + " 数据",
		"generatedAt": time.Now().UTC().Format(time.RFC3339),
		"summary":     []map[string]any{{"label": "账号", "value": len(filtered)}, {"label": "文件", "value": len(fileRows)}},
		"sections": []map[string]any{
			{"title": "网盘账号", "rows": filtered, "emptyText": "还没有关联账号。"},
			{"title": "媒体文件", "rows": fileRows, "emptyText": "还没有媒体文件。"},
		},
	}, nil
}

// DataView returns the host-generated data view for a built-in plugin.
func (m *Manager) DataView(ctx context.Context, pluginID string) (map[string]any, error) {
	if pluginID == doubanWishPluginID {
		return doubanWishDataView(ctx, m.store)
	}
	return m.builtinDataView(ctx, pluginID)
}

func builtinString(values map[string]any, key string) string {
	value, _ := values[key].(string)
	return strings.TrimSpace(value)
}

func builtinStrings(values map[string]any, key string) []string {
	raw, ok := values[key].([]any)
	if !ok {
		return nil
	}
	output := make([]string, 0, len(raw))
	for _, item := range raw {
		if text, ok := item.(string); ok && strings.TrimSpace(text) != "" {
			output = append(output, strings.TrimSpace(text))
		}
	}
	return output
}

func builtinCloudFiles(values map[string]any, key string) []cloudprovider.File {
	raw, ok := values[key]
	if !ok {
		return nil
	}
	encoded, err := json.Marshal(raw)
	if err != nil {
		return nil
	}
	var files []cloudprovider.File
	if json.Unmarshal(encoded, &files) == nil && len(files) > 0 {
		return files
	}
	var fileIDs []string
	if json.Unmarshal(encoded, &fileIDs) != nil {
		return nil
	}
	files = make([]cloudprovider.File, 0, len(fileIDs))
	for _, fileID := range fileIDs {
		if strings.TrimSpace(fileID) != "" {
			files = append(files, cloudprovider.File{FID: strings.TrimSpace(fileID)})
		}
	}
	return files
}

func builtinInt64(values map[string]any, key string) int64 {
	switch typed := values[key].(type) {
	case float64:
		return int64(typed)
	case json.Number:
		parsed, _ := typed.Int64()
		return parsed
	case int64:
		return typed
	}
	return 0
}

func builtinOptionalInt64(values map[string]any, key string) *int64 {
	value, exists := values[key]
	if !exists || value == nil {
		return nil
	}
	parsed := builtinInt64(values, key)
	if parsed <= 0 {
		return nil
	}
	return &parsed
}

func failBuiltin(code, message string) error {
	return &HostError{Code: code, Message: message}
}

func providerError(err error) error {
	if err == nil {
		return nil
	}
	var typed *cloudprovider.Error
	if errors.As(err, &typed) {
		return domain.NewError(typed.Code, typed.Message)
	}
	return err
}

func randomBytes(size int) string {
	buffer := make([]byte, size)
	if _, err := rand.Read(buffer); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buffer)
}
