package plugins

import (
	"archive/tar"
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/robfig/cron/v3"
	"github.com/zolanx/drivevision/internal/cloudprovider"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/store"
)

const (
	maxPackageBytes = 64 << 20
	maxFileBytes    = 32 << 20
	maxFiles        = 512
)

type InstallStage string

const (
	InstallStageValidating   InstallStage = "validating"
	InstallStageInstalling   InstallStage = "installing"
	InstallStageInitializing InstallStage = "initializing"
)

type Manager struct {
	dataDir        string
	pluginDir      string
	store          *store.Store
	runtime        *Runtime
	service        *domain.Service
	encryptionKey  string
	logger         *slog.Logger
	provider       func(string) cloudprovider.Provider
	resource       *resourceSourceRuntime
	offlineClients sync.Map // plugin ID -> verifiedOfflineClient
	resourceLocks  sync.Map
	loginMu        sync.Mutex
	loginSessions  map[string]cloudLoginSession
}

type cloudLoginSession struct {
	reconnectAccountID *int64
}

func NewManager(cfg *config.Config, db *store.Store, runtime *Runtime, service *domain.Service, logger *slog.Logger) *Manager {
	if logger == nil {
		logger = slog.Default()
	}
	cloudprovider.SetLogger(logger)
	pluginDir := cfg.PluginDir
	if pluginDir == "" {
		pluginDir = filepath.Join(cfg.DataDir, "plugins")
	}
	manager := &Manager{
		dataDir: cfg.DataDir, pluginDir: pluginDir, store: db, runtime: runtime, service: service,
		encryptionKey: cfg.CredentialEncryptionKey, logger: logger,
		provider:      cloudprovider.NewRegistry().Get,
		resource:      newResourceSourceRuntime(),
		loginSessions: map[string]cloudLoginSession{},
	}
	if service != nil {
		service.ExploreMetadataProvider = manager.ExploreMetadata
		service.ExploreOptionsProvider = manager.ExploreOptions
	}
	return manager
}

func (m *Manager) Install(ctx context.Context, reader io.ReaderAt, size int64, source string) (*store.PluginInstallation, error) {
	return m.InstallWithProgress(ctx, reader, size, source, nil)
}

func (m *Manager) InstallWithProgress(ctx context.Context, reader io.ReaderAt, size int64, source string, progress func(InstallStage)) (*store.PluginInstallation, error) {
	report := func(stage InstallStage) {
		if progress != nil {
			progress(stage)
		}
	}
	report(InstallStageValidating)
	if size <= 0 || size > maxPackageBytes {
		return nil, fmt.Errorf("plugin package must be between 1 byte and %d bytes", maxPackageBytes)
	}
	archive, zipErr := zip.NewReader(reader, size)
	var tarFiles map[string][]byte
	var err error
	if zipErr != nil {
		tarFiles, err = readTarPackage(reader, size)
		if err != nil {
			return nil, fmt.Errorf("read plugin package: zip: %v; tar: %w", zipErr, err)
		}
	} else if len(archive.File) == 0 || len(archive.File) > maxFiles {
		return nil, fmt.Errorf("plugin package must contain 1..%d files", maxFiles)
	}

	var manifest Manifest
	if archive != nil {
		manifestFile, err := findManifest(archive)
		if err != nil {
			return nil, err
		}
		manifest, err = readManifest(manifestFile)
		if err != nil {
			return nil, err
		}
	} else {
		manifest, err = readTarManifest(tarFiles)
		if err != nil {
			return nil, err
		}
	}
	if err := manifest.Validate(); err != nil {
		return nil, fmt.Errorf("invalid manifest: %w", err)
	}

	var previous *store.PluginInstallation
	if row, err := m.store.GetPluginInstallation(ctx, manifest.ID); err == nil {
		snapshot := *row
		previous = &snapshot
	}
	previousCapabilities, err := m.store.ListPluginCapabilitiesByPlugin(ctx, manifest.ID)
	if err != nil {
		return nil, fmt.Errorf("read plugin capabilities: %w", err)
	}

	targetDir := filepath.Join(m.pluginDir, manifest.ID, manifest.Version)
	parentDir := filepath.Dir(targetDir)
	if err := os.MkdirAll(parentDir, 0o755); err != nil {
		return nil, fmt.Errorf("create plugin dir: %w", err)
	}
	tempDir, err := os.MkdirTemp(parentDir, ".install-*")
	if err != nil {
		return nil, fmt.Errorf("create temp plugin dir: %w", err)
	}
	cleanup := func() { _ = os.RemoveAll(tempDir) }

	if archive != nil {
		err = extract(archive, tempDir)
	} else {
		err = extractTar(tarFiles, tempDir)
	}
	if err != nil {
		cleanup()
		return nil, err
	}
	if _, err := os.Stat(filepath.Join(tempDir, filepath.FromSlash(manifest.Entry))); err != nil {
		cleanup()
		return nil, errors.New("manifest.entry does not exist in package")
	}
	if manifest.UI.Entry != "" {
		if _, err := os.Stat(filepath.Join(tempDir, filepath.FromSlash(manifest.UI.Entry))); err != nil {
			cleanup()
			return nil, errors.New("manifest.ui.entry does not exist in package")
		}
	}

	report(InstallStageInstalling)
	backupDir := ""
	if _, err := os.Stat(targetDir); err == nil {
		backupDir = filepath.Join(parentDir, ".backup-"+manifest.Version+"-"+strconv.FormatInt(time.Now().UnixNano(), 10))
		if err := os.Rename(targetDir, backupDir); err != nil {
			cleanup()
			return nil, fmt.Errorf("backup plugin version: %w", err)
		}
	} else if !os.IsNotExist(err) {
		cleanup()
		return nil, fmt.Errorf("inspect plugin version: %w", err)
	}
	if err := os.Rename(tempDir, targetDir); err != nil {
		if backupDir != "" {
			_ = os.Rename(backupDir, targetDir)
		}
		cleanup()
		return nil, fmt.Errorf("activate plugin package: %w", err)
	}

	enabled := true
	if previous != nil && manifest.Activation == "toggle" {
		enabled = previous.Enabled
	}
	manifestJSON, err := json.Marshal(manifest)
	if err != nil {
		_ = os.RemoveAll(targetDir)
		if backupDir != "" {
			_ = os.Rename(backupDir, targetDir)
		}
		return nil, err
	}
	row := &store.PluginInstallation{
		PluginID:    manifest.ID,
		Enabled:     enabled,
		Config:      "{}",
		Status:      "installed",
		InstalledAt: time.Now().UTC(),
		Version:     manifest.Version,
		Manifest:    string(manifestJSON),
		Source:      source,
		PackagePath: &targetDir,
	}
	if previous != nil && manifest.ID == "re0" {
		row.Config = previous.Config
	}
	if err := m.store.SavePluginInstallation(ctx, row); err != nil {
		_ = os.RemoveAll(targetDir)
		if backupDir != "" {
			_ = os.Rename(backupDir, targetDir)
		}
		return nil, fmt.Errorf("save plugin installation: %w", err)
	}

	report(InstallStageInitializing)
	if manifest.Permissions.Services {
		host := &pluginHost{manager: m, manifest: manifest}
		entry := filepath.Join(targetDir, filepath.FromSlash(manifest.Entry))
		result, err := m.runtime.Invoke(ctx, manifest.ID, entry, host, "plugin.initialize", map[string]any{})
		if err == nil {
			var response struct {
				OK      *bool  `json:"ok"`
				Message string `json:"message"`
				Error   string `json:"error"`
			}
			if json.Unmarshal(result, &response) == nil && response.OK != nil && !*response.OK {
				message := strings.TrimSpace(response.Message)
				if message == "" {
					message = strings.TrimSpace(response.Error)
				}
				if message == "" {
					message = "plugin initialization failed"
				}
				err = errors.New(message)
			}
		}
		if err == nil && !host.capabilitiesRegistered {
			err = errors.New("plugin initialization did not register capabilities")
		}
		if err != nil {
			_ = os.RemoveAll(targetDir)
			if backupDir != "" {
				_ = os.Rename(backupDir, targetDir)
			}
			if previous != nil {
				_ = m.store.SavePluginInstallation(ctx, previous)
				_ = m.store.RestorePluginCapabilities(ctx, manifest.ID, previousCapabilities)
			} else {
				_ = m.store.DeletePluginInstallation(ctx, manifest.ID)
				_ = m.store.RestorePluginCapabilities(ctx, manifest.ID, nil)
			}
			return nil, fmt.Errorf("initialize plugin: %w", err)
		}
	}
	if backupDir != "" {
		_ = os.RemoveAll(backupDir)
	}
	_ = m.store.InsertPluginAudit(ctx, manifest.ID, "install", fmt.Sprintf("version=%s source=%s", manifest.Version, source))
	return row, nil
}

func (m *Manager) List(ctx context.Context) ([]store.PluginInstallation, error) {
	return m.store.ListPluginInstallations(ctx)
}

func (m *Manager) SetEnabled(ctx context.Context, pluginID string, enabled bool) error {
	row, err := m.store.GetPluginInstallation(ctx, pluginID)
	if err != nil {
		return err
	}
	var manifest Manifest
	if err := json.Unmarshal([]byte(row.Manifest), &manifest); err != nil {
		return fmt.Errorf("parse stored manifest: %w", err)
	}
	if row.Source == "builtin" && manifest.Activation != "toggle" {
		return errors.New("plugin is always enabled")
	}
	if err := m.store.SetPluginEnabled(ctx, pluginID, enabled); err != nil {
		return err
	}
	action := "disable"
	if enabled {
		action = "enable"
	}
	_ = m.store.InsertPluginAudit(ctx, pluginID, action, "")
	return nil
}

func (m *Manager) Uninstall(ctx context.Context, pluginID string, purgeData bool) error {
	row, err := m.store.GetPluginInstallation(ctx, pluginID)
	if err != nil {
		return err
	}
	if row.Source == "builtin" {
		return errors.New("内置插件不能卸载，只能停用")
	}
	if row.RunningSince != nil {
		return errors.New("plugin is running")
	}
	if err := m.store.ReplacePluginCapabilities(ctx, pluginID, row.Version, nil); err != nil {
		return fmt.Errorf("delete plugin capabilities: %w", err)
	}
	if row.PackagePath != nil && *row.PackagePath != "" {
		_ = os.RemoveAll(*row.PackagePath)
	}
	if purgeData {
		if err := m.store.ClearPluginData(ctx, pluginID); err != nil {
			return err
		}
	}
	if pluginID == "re0" {
		for _, name := range []string{"session", "pairing"} {
			if err := m.store.DeletePluginSecret(ctx, pluginID, name); err != nil {
				return err
			}
		}
	}
	if err := m.store.DeletePluginInstallation(ctx, pluginID); err != nil {
		return err
	}
	_ = m.store.InsertPluginAudit(ctx, pluginID, "uninstall", fmt.Sprintf("purge=%t", purgeData))
	return nil
}

func (m *Manager) Run(ctx context.Context, pluginID string) (string, error) {
	row, err := m.store.GetPluginInstallation(ctx, pluginID)
	if err != nil {
		return "", err
	}
	if !row.Enabled {
		return "", errors.New("plugin is disabled")
	}
	if row.PackagePath == nil {
		if isBuiltinPlugin(pluginID) {
			if _, err := m.invokeBuiltinPlatform(ctx, pluginID, "plugin.initialize", nil); err != nil {
				_ = m.store.MarkPluginRun(ctx, pluginID, "failed", err.Error())
				return "", err
			}
			if pluginID == doubanWishPluginID {
				summary, err := m.runDoubanWish(ctx, "manual")
				if err != nil {
					_ = m.store.MarkPluginRun(ctx, pluginID, "failed", err.Error())
					return "", err
				}
				encoded, _ := json.Marshal(summary)
				result := fmt.Sprintf("豆瓣想看同步完成：新增 %d，已存在 %d，失败 %d，跳过 %d",
					summary.Subscribed, summary.Existing, summary.Failed, summary.Skipped)
				if summary.Status == "failed" {
					_ = m.store.MarkPluginRun(ctx, pluginID, "failed", result)
					return string(encoded), errors.New(result)
				}
				_ = m.store.MarkPluginRun(ctx, pluginID, "success", result)
				return string(encoded), nil
			}
			_ = m.store.MarkPluginRun(ctx, pluginID, "success", "原生内置插件运行正常")
			return "原生内置插件运行正常", nil
		}
		return "", errors.New("plugin package path is missing")
	}
	var manifest Manifest
	if err := json.Unmarshal([]byte(row.Manifest), &manifest); err != nil {
		return "", fmt.Errorf("parse stored manifest: %w", err)
	}
	if manifest.HasCapability("task") {
		raw, err := m.invokeTask(ctx, pluginID, manifest, "manual")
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
	entry := filepath.Join(*row.PackagePath, filepath.FromSlash(manifest.Entry))
	result, err := m.runtime.Ping(ctx, pluginID, entry)
	if err != nil {
		_ = m.store.MarkPluginRun(ctx, pluginID, "failed", err.Error())
		return "", err
	}
	_ = m.store.MarkPluginRun(ctx, pluginID, "success", result)
	return result, nil
}

func (m *Manager) invokeTask(ctx context.Context, pluginID string, manifest Manifest, trigger string) (json.RawMessage, error) {
	if !manifest.HasCapability("task") {
		return nil, domain.NewError("PLUGIN_NOT_SUPPORTED", "插件未声明任务能力。")
	}
	if !manifest.Permissions.Scheduler {
		return nil, domain.NewError("PLUGIN_UNAUTHORIZED", "插件未声明调度权限。")
	}
	row, err := m.store.GetPluginInstallation(ctx, pluginID)
	if err != nil {
		return nil, domain.NewError("PLUGIN_NOT_FOUND", "插件尚未安装。")
	}
	if row.PackagePath == nil {
		return nil, domain.NewError("PLUGIN_NOT_INSTALLED", "插件包缺失。")
	}
	entry := filepath.Join(*row.PackagePath, filepath.FromSlash(manifest.Entry))
	host := &pluginHost{manager: m, manifest: manifest}
	callCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	return m.runtime.Invoke(callCtx, pluginID, entry, host, "task.run", map[string]any{"trigger": trigger})
}

// parseTaskResult reads the conventional task.run response. Plugins report
// failure with {"ok": false, "message": "..."} and success with a message or
// any other JSON payload.
func parseTaskResult(raw json.RawMessage) (string, bool) {
	var payload struct {
		Message string `json:"message"`
		OK      *bool  `json:"ok"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		text := strings.TrimSpace(string(raw))
		if text == "" {
			return "插件任务已完成", true
		}
		return text, true
	}
	message := strings.TrimSpace(payload.Message)
	if message == "" {
		message = "插件任务已完成"
	}
	if payload.OK != nil && !*payload.OK {
		return message, false
	}
	return message, true
}

func (m *Manager) Get(ctx context.Context, pluginID string) (*store.PluginInstallation, error) {
	return m.store.GetPluginInstallation(ctx, pluginID)
}

func (m *Manager) Invoke(ctx context.Context, pluginID, method string, params any) (json.RawMessage, error) {
	if pluginID == "re0" && strings.HasPrefix(method, "auth.") {
		defer m.lockResource(pluginID)()
	}
	return m.invoke(ctx, pluginID, method, params, false, nil, nil)
}

func (m *Manager) invoke(
	ctx context.Context,
	pluginID, method string,
	params any,
	allowDisabled bool,
	configOverride map[string]any,
	secretOverride map[string]string,
) (json.RawMessage, error) {
	row, err := m.store.GetPluginInstallation(ctx, pluginID)
	if err != nil {
		return nil, domain.NewError("PLUGIN_NOT_FOUND", "插件尚未安装。")
	}
	if !row.Enabled && !allowDisabled {
		return nil, domain.NewError("PLUGIN_DISABLED", "插件已禁用。")
	}
	encodedParams, err := json.Marshal(params)
	if err != nil {
		return nil, err
	}
	if result, handled, builtinErr := m.invokeBuiltin(ctx, pluginID, method, encodedParams); handled {
		return result, providerError(builtinErr)
	}
	if row.PackagePath == nil {
		return nil, domain.NewError("PLUGIN_NOT_INSTALLED", "插件包缺失。")
	}
	var manifest Manifest
	if err := json.Unmarshal([]byte(row.Manifest), &manifest); err != nil {
		return nil, err
	}
	entry := filepath.Join(*row.PackagePath, filepath.FromSlash(manifest.Entry))
	host := &pluginHost{
		manager: m, manifest: manifest,
		configOverride: configOverride, secretOverride: secretOverride,
		readOnly:   method == "resource.test",
		invocation: method,
	}
	callCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	return m.runtime.Invoke(callCtx, pluginID, entry, host, method, params)
}

func (m *Manager) PackageDir(row store.PluginInstallation) string {
	if row.PackagePath == nil {
		return ""
	}
	return *row.PackagePath
}

func (m *Manager) Manifest(row store.PluginInstallation) (Manifest, error) {
	var manifest Manifest
	err := json.Unmarshal([]byte(row.Manifest), &manifest)
	return manifest, err
}

func (m *Manager) UpdateConfig(ctx context.Context, pluginID string, patch map[string]any) (*store.PluginInstallation, error) {
	return m.UpdateConfigWithClear(ctx, pluginID, patch, nil)
}

func (m *Manager) UpdateConfigWithClear(ctx context.Context, pluginID string, patch map[string]any, clearSecrets []string) (*store.PluginInstallation, error) {
	if pluginID == "re0" {
		defer m.lockResource(pluginID)()
	}
	row, err := m.store.GetPluginInstallation(ctx, pluginID)
	if err != nil {
		return nil, domain.NewError("PLUGIN_NOT_FOUND", "插件尚未安装。")
	}
	manifest, err := m.Manifest(*row)
	if err != nil {
		return nil, err
	}
	config := map[string]any{}
	if strings.TrimSpace(row.Config) != "" {
		_ = json.Unmarshal([]byte(row.Config), &config)
	}
	secretFields := map[string]bool{}
	fields := map[string]ConfigField{}
	for _, field := range manifest.ConfigFields {
		fields[field.Key] = field
		if field.Secret {
			secretFields[field.Key] = true
		}
	}
	cleared := map[string]bool{}
	for _, rawKey := range clearSecrets {
		key := strings.TrimSpace(rawKey)
		if key == "" {
			continue
		}
		if !secretFields[key] {
			return nil, domain.NewError("PLUGIN_CONFIG_INVALID", fmt.Sprintf("密钥字段 %s 不存在。", key))
		}
		cleared[key] = true
	}
	newSecrets := map[string]string{}
	for key, value := range patch {
		if secretFields[key] {
			text, ok := value.(string)
			if !ok && value != nil {
				return nil, domain.NewError("PLUGIN_CONFIG_INVALID", fmt.Sprintf("%s必须是文本。", fields[key].Label))
			}
			text = strings.TrimSpace(text)
			if text != "" {
				newSecrets[key] = text
			}
			continue
		}
		if value == nil {
			delete(config, key)
			continue
		}
		if text, ok := value.(string); ok &&
			(fields[key].Type == "url" || key == "apiServer" || key == "imageBaseUrl") {
			value = normalizeEndpointURL(text)
		}
		config[key] = value
	}
	if err := validateCronConfig(manifest, config); err != nil {
		return nil, err
	}
	if err := validateResourceSourceConfig(manifest, config); err != nil {
		return nil, err
	}
	if pluginID == "re0" {
		if _, err := resourceLimits(config); err != nil {
			return nil, err
		}
		mode, site, _ := strings.Cut(re0Binding(config), "|")
		endpoint, parseErr := url.Parse(site)
		if (mode != "网页会话" && mode != "官方统一授权") || parseErr != nil || endpoint.Scheme != "https" || endpoint.User != nil || endpoint.Path != "" || endpoint.RawQuery != "" || endpoint.Fragment != "" || endpoint.Host == "" {
			return nil, domain.NewError("PLUGIN_CONFIG_INVALID", "请选择接入方式并填写 HTTPS 站点根地址。")
		}
		var previous map[string]any
		_ = json.Unmarshal([]byte(row.Config), &previous)
		if re0Binding(previous) != re0Binding(config) {
			for _, key := range []string{"session", "pairing"} {
				if err := m.store.DeletePluginSecret(ctx, pluginID, key); err != nil {
					return nil, err
				}
			}
		}
	}
	for key, text := range newSecrets {
		encrypted, err := domain.EncryptSecret(text, m.encryptionKey)
		if err != nil {
			return nil, err
		}
		if err := m.store.PutPluginSecret(ctx, pluginID, key, encrypted); err != nil {
			return nil, err
		}
	}
	for key := range cleared {
		if err := m.store.DeletePluginSecret(ctx, pluginID, key); err != nil {
			return nil, err
		}
	}
	body, err := json.Marshal(config)
	if err != nil {
		return nil, err
	}
	if err := m.store.ReplacePluginConfig(ctx, pluginID, string(body)); err != nil {
		return nil, err
	}
	_ = m.store.InsertPluginAudit(ctx, pluginID, "config", "updated")
	return m.store.GetPluginInstallation(ctx, pluginID)
}

func validateResourceSourceConfig(manifest Manifest, config map[string]any) error {
	if manifest.Type != "resource-source" && !manifest.HasCapability("resource-source") {
		return nil
	}
	for _, field := range manifest.ConfigFields {
		if field.Secret || !field.Required {
			continue
		}
		value, exists := config[field.Key]
		if !exists {
			if field.DefaultValue != nil {
				continue
			}
			return domain.NewError("PLUGIN_CONFIG_INVALID", fmt.Sprintf("%s不能为空。", field.Label))
		}
		if !configValuePresent(value) {
			return domain.NewError("PLUGIN_CONFIG_INVALID", fmt.Sprintf("%s不能为空。", field.Label))
		}
		if field.Type == "url" {
			text, _ := value.(string)
			parsed, err := url.Parse(strings.TrimSpace(text))
			if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
				return domain.NewError("PLUGIN_CONFIG_INVALID", fmt.Sprintf("%s不是合法的 http(s) 地址。", field.Label))
			}
		}
	}
	return nil
}

func configValuePresent(value any) bool {
	switch typed := value.(type) {
	case nil:
		return false
	case string:
		return strings.TrimSpace(typed) != ""
	case []any:
		return len(typed) > 0
	case map[string]any:
		return len(typed) > 0
	default:
		return true
	}
}

func normalizeEndpointURL(value string) string {
	text := strings.TrimSpace(value)
	if text == "" {
		return ""
	}
	if !strings.Contains(text, "://") {
		text = "https://" + text
	}
	return strings.TrimRight(text, "/")
}

func validateCronConfig(manifest Manifest, config map[string]any) error {
	for _, field := range manifest.ConfigFields {
		if field.Type != "cron" {
			continue
		}
		value, _ := config[field.Key].(string)
		value = strings.TrimSpace(value)
		if value == "" {
			if field.Required {
				return domain.NewError("PLUGIN_CONFIG_INVALID", fmt.Sprintf("%s不能为空。", field.Label))
			}
			continue
		}
		if len(strings.Fields(value)) != 5 {
			return domain.NewError("PLUGIN_CONFIG_INVALID", fmt.Sprintf("%s不是合法的 5 位 cron 表达式。", field.Label))
		}
		if _, err := cron.ParseStandard(value); err != nil {
			return domain.NewError("PLUGIN_CONFIG_INVALID", fmt.Sprintf("%s不是合法的 5 位 cron 表达式。", field.Label))
		}
	}
	return nil
}

func (m *Manager) PurgeData(ctx context.Context, pluginID string) error {
	if _, err := m.store.GetPluginInstallation(ctx, pluginID); err != nil {
		return domain.NewError("PLUGIN_NOT_FOUND", "插件尚未安装。")
	}
	if err := m.store.ClearPluginKV(ctx, pluginID); err != nil {
		return err
	}
	_ = m.store.InsertPluginAudit(ctx, pluginID, "purge", "")
	return nil
}

func (m *Manager) ResetConfig(ctx context.Context, pluginID string) error {
	row, err := m.store.GetPluginInstallation(ctx, pluginID)
	if err != nil {
		return domain.NewError("PLUGIN_NOT_FOUND", "插件尚未安装。")
	}
	manifest, err := m.Manifest(*row)
	if err != nil {
		return err
	}
	if !manifest.Reset {
		return domain.NewError("PLUGIN_RESET_UNSUPPORTED", "该插件不支持重置设置。")
	}
	if err := m.store.ReplacePluginConfig(ctx, pluginID, "{}"); err != nil {
		return err
	}
	if err := m.store.ClearPluginSecrets(ctx, pluginID); err != nil {
		return err
	}
	_ = m.store.InsertPluginAudit(ctx, pluginID, "reset", "")
	return nil
}

func HasReadme(row store.PluginInstallation) bool {
	if row.PackagePath == nil || *row.PackagePath == "" {
		return false
	}
	for _, name := range []string{"README.md", "readme.md", "README.txt"} {
		if info, err := os.Stat(filepath.Join(*row.PackagePath, name)); err == nil && !info.IsDir() {
			return true
		}
	}
	return false
}

func (m *Manager) ReadAsset(row store.PluginInstallation, relative string) ([]byte, error) {
	if row.PackagePath == nil || !safeRelative(relative) {
		return nil, errors.New("asset not found")
	}
	return os.ReadFile(filepath.Join(*row.PackagePath, filepath.FromSlash(relative)))
}

func (m *Manager) ConfigView(row store.PluginInstallation, manifest Manifest) map[string]any {
	values := map[string]any{}
	_ = json.Unmarshal([]byte(row.Config), &values)
	secrets := map[string]bool{}
	for _, field := range manifest.ConfigFields {
		if !field.Secret {
			if _, ok := values[field.Key]; !ok && field.DefaultValue != nil {
				values[field.Key] = field.DefaultValue
			}
			continue
		}
		encrypted, err := m.store.GetPluginSecret(context.Background(), row.PluginID, field.Key)
		secrets[field.Key] = err == nil && encrypted != ""
	}
	return map[string]any{"values": values, "secretConfigured": secrets}
}

func (m *Manager) Configured(row store.PluginInstallation, manifest Manifest) bool {
	if row.PluginID == "re0" {
		return m.re0SessionReady(row)
	}
	values := map[string]any{}
	_ = json.Unmarshal([]byte(row.Config), &values)
	for _, field := range manifest.ConfigFields {
		if !field.Required {
			continue
		}
		if field.Secret {
			encrypted, err := m.store.GetPluginSecret(context.Background(), row.PluginID, field.Key)
			if err != nil || strings.TrimSpace(encrypted) == "" {
				return false
			}
			continue
		}
		value, exists := values[field.Key]
		if !exists {
			if field.DefaultValue == nil || !configValuePresent(field.DefaultValue) {
				return false
			}
			continue
		}
		if !configValuePresent(value) {
			return false
		}
	}
	return true
}

func readTarPackage(reader io.ReaderAt, size int64) (map[string][]byte, error) {
	archive := tar.NewReader(io.NewSectionReader(reader, 0, size))
	files := make(map[string][]byte)
	for {
		header, err := archive.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		if header.Typeflag == tar.TypeDir {
			continue
		}
		if header.Typeflag != tar.TypeReg && header.Typeflag != tar.TypeRegA {
			return nil, fmt.Errorf("file %s is not a regular file", header.Name)
		}
		name := strings.TrimPrefix(header.Name, "./")
		if !safeRelative(name) {
			return nil, fmt.Errorf("unsafe file path %q", header.Name)
		}
		if _, exists := files[name]; exists {
			return nil, fmt.Errorf("duplicate file %s", name)
		}
		if len(files) >= maxFiles {
			return nil, fmt.Errorf("plugin package must contain 1..%d files", maxFiles)
		}
		if header.Size < 0 || header.Size > maxFileBytes {
			return nil, fmt.Errorf("file %s exceeds %d bytes", name, maxFileBytes)
		}
		body, err := io.ReadAll(io.LimitReader(archive, maxFileBytes+1))
		if err != nil {
			return nil, err
		}
		if len(body) > maxFileBytes {
			return nil, fmt.Errorf("file %s exceeds %d bytes", name, maxFileBytes)
		}
		files[name] = body
	}
	if len(files) == 0 {
		return nil, fmt.Errorf("plugin package must contain 1..%d files", maxFiles)
	}
	return files, nil
}

func readTarManifest(files map[string][]byte) (Manifest, error) {
	body, ok := files["manifest.json"]
	if !ok {
		return Manifest{}, errors.New("manifest.json not found at package root")
	}
	if len(body) > 1<<20 {
		return Manifest{}, errors.New("manifest.json is too large")
	}
	var manifest Manifest
	if err := json.Unmarshal(body, &manifest); err != nil {
		return Manifest{}, fmt.Errorf("decode manifest.json: %w", err)
	}
	return manifest, nil
}

func extractTar(files map[string][]byte, target string) error {
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if !safeRelative(name) {
			return fmt.Errorf("unsafe file path %q", name)
		}
		path := filepath.Join(target, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(path, files[name], 0o644); err != nil {
			return err
		}
	}
	return nil
}

func findManifest(archive *zip.Reader) (*zip.File, error) {
	for _, file := range archive.File {
		if file.Name == "manifest.json" {
			return file, nil
		}
	}
	return nil, errors.New("manifest.json not found at package root")
}

func readManifest(file *zip.File) (Manifest, error) {
	if file.UncompressedSize64 > 1<<20 {
		return Manifest{}, errors.New("manifest.json is too large")
	}
	reader, err := file.Open()
	if err != nil {
		return Manifest{}, err
	}
	defer reader.Close()
	var manifest Manifest
	if err := json.NewDecoder(io.LimitReader(reader, 1<<20)).Decode(&manifest); err != nil {
		return Manifest{}, fmt.Errorf("decode manifest.json: %w", err)
	}
	return manifest, nil
}

func extract(archive *zip.Reader, target string) error {
	names := make([]string, 0, len(archive.File))
	for _, file := range archive.File {
		names = append(names, file.Name)
	}
	sort.Strings(names)

	for _, file := range archive.File {
		name := file.Name
		if !safeRelative(name) || strings.HasSuffix(name, "/") {
			continue
		}
		if file.UncompressedSize64 > maxFileBytes {
			return fmt.Errorf("file %s exceeds %d bytes", name, maxFileBytes)
		}
		if file.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("file %s is a symlink", name)
		}
		path := filepath.Join(target, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}
		reader, err := file.Open()
		if err != nil {
			return err
		}
		writer, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			reader.Close()
			return err
		}
		_, copyErr := io.Copy(writer, io.LimitReader(reader, maxFileBytes+1))
		closeErr := writer.Close()
		reader.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return nil
}
