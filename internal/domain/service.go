package domain

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/netproxy"
	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
	"github.com/zolanx/drivevision/internal/taskgroup"
)

type Service struct {
	Store                   *store.Store
	Config                  *config.Config
	Logger                  *slog.Logger
	CloudTransfer           CloudTransferFunc
	CloudValidate           CloudValidateFunc
	CloudList               CloudListFunc
	CloudMove               CloudMoveFunc
	CloudCopy               CloudCopyFunc
	CloudDelete             CloudDeleteFunc
	CloudRename             CloudRenameFunc
	CloudCapabilities       CloudCapabilitiesFunc
	ImportSearchMetadata    func(ctx context.Context, query string) ([]MetadataSummary, error)
	ImportMetadataDetail    func(ctx context.Context, mediaType, externalID string) (*MetadataDetail, error)
	ImportMetadataSeason    func(ctx context.Context, externalID string, seasonNumber int) ([]MetadataEpisode, error)
	SubscriptionSeason      func(ctx context.Context, source, externalID string, seasonNumber int) ([]MetadataEpisode, error)
	PluginNotification      PluginNotificationFunc
	NotificationObserver    func(NotificationView)
	ResourceSearch          ResourceSearchFunc
	ExploreMetadataProvider func(ctx context.Context, source string, query ExploreQuery) (ExplorePage, error)
	ExploreOptionsProvider  func(ctx context.Context, source string, filters map[string][]string) (ExploreOptions, error)
	HTTPClient              *http.Client
	Logs                    *applog.Writer
	Tasks                   *taskgroup.Group
	ImportVerifyRetries     int
	ImportVerifyInterval    time.Duration

	CloudOffline                func(ctx context.Context, accountID int64, action string, req offline.Request) (offline.Result, error)
	ExistingOfflineCapabilities func(ctx context.Context, pluginID string) offline.Capabilities
	CloudOfflineCapabilities    func(ctx context.Context, pluginID string) offline.Capabilities
	doubanBaseURL               string

	runMu      sync.Mutex
	runCancels map[int64]context.CancelFunc

	importMu          sync.Mutex
	importStops       map[int64]bool
	folderTrails      map[int64]map[string][]LibraryImportFolderCrumb
	importVerifySleep func(context.Context, time.Duration) error

	mediaMu      sync.Mutex
	mediaActive  map[int64]bool
	mediaCancels map[int64]context.CancelFunc

	accountLocksMu sync.Mutex
	accountLocks   map[int64]chan struct{}

	shuttingDown atomic.Bool
}

type PluginNotificationFunc func(ctx context.Context, pluginID string, config map[string]any, title, body string) error

type CloudValidateFunc func(ctx context.Context, accountID int64) (map[string]any, error)

type CloudEntry struct {
	ID       string `json:"id"`
	ParentID string `json:"parentId,omitempty"`
	Name     string `json:"name"`
	IsDir    bool   `json:"isDirectory"`
	Size     int64  `json:"size"`
}

type CloudListFunc func(ctx context.Context, accountID int64, parentID string) ([]CloudEntry, error)

type CloudMoveFunc func(ctx context.Context, accountID int64, fileIDs []string, targetPath string) error

type CloudCopyFunc func(ctx context.Context, accountID int64, files []CloudEntry, targetPath string) error

type CloudDeleteFunc func(ctx context.Context, accountID int64, files []CloudEntry) error

type CloudRenameFunc func(ctx context.Context, accountID int64, fileID, newName string) error

type CloudCapabilitiesFunc func(ctx context.Context, pluginID string) CloudFileCapabilities

func NewService(db *store.Store, cfg *config.Config, logger *slog.Logger) *Service {
	if logger == nil {
		logger = slog.Default()
	}
	return &Service{
		Store: db, Config: cfg, Logger: logger,
		runCancels:   map[int64]context.CancelFunc{},
		importStops:  map[int64]bool{},
		folderTrails: map[int64]map[string][]LibraryImportFolderCrumb{},
		mediaActive:  map[int64]bool{},
		mediaCancels: map[int64]context.CancelFunc{},
		accountLocks: map[int64]chan struct{}{},
	}
}

// BeginShutdown marks the service as shutting down. Resumable tasks keep their
// state so the next start continues them, other running tasks are recorded as interrupted.
func (s *Service) BeginShutdown() {
	s.shuttingDown.Store(true)
}

func (s *Service) ShuttingDown() bool {
	return s.shuttingDown.Load()
}

func (s *Service) registerRunCancel(runID int64, cancel context.CancelFunc) {
	_ = s.tryRegisterRunCancel(runID, cancel)
}

func (s *Service) tryRegisterRunCancel(runID int64, cancel context.CancelFunc) bool {
	s.runMu.Lock()
	defer s.runMu.Unlock()
	if s.runCancels == nil {
		s.runCancels = map[int64]context.CancelFunc{}
	}
	if _, exists := s.runCancels[runID]; exists {
		return false
	}
	s.runCancels[runID] = cancel
	return true
}

func (s *Service) releaseRunCancel(runID int64) {
	s.runMu.Lock()
	defer s.runMu.Unlock()
	delete(s.runCancels, runID)
}

func (s *Service) cancelRun(runID int64) bool {
	s.runMu.Lock()
	defer s.runMu.Unlock()
	cancel, ok := s.runCancels[runID]
	if ok {
		cancel()
	}
	return ok
}

func (s *Service) Encrypt(value string) (string, error) {
	return EncryptSecret(value, s.Config.CredentialEncryptionKey)
}

func (s *Service) Decrypt(value string) (string, error) {
	return DecryptSecret(value, s.Config.CredentialEncryptionKey)
}

func (s *Service) EnsureDefaults(ctx context.Context) error {
	defaults := map[string]any{
		"appBaseUrl":              "http://localhost:8080",
		"libraryRoot":             "/DriveVision",
		"strmEnabled":             false,
		"strmRoot":                "",
		"strmPlaybackMode":        "original",
		"timeZoneName":            "Asia/Shanghai",
		"customDirectoryRules":    DefaultDirectoryRules,
		"restrictedRatingScope":   "source",
		"inspectionTimes":         []string{"03:00", "15:00"},
		"inspectionConcurrency":   2,
		"defaultMetadataSource":   "tmdb",
		"searchMetadataSources":   []string{"tmdb", "douban"},
		"subtitleLanguages":       []string{"zh-CN", "zh-TW"},
		"sourcePreferences":       []string{},
		"folderNamingParts":       defaultFolderNamingParts(),
		"movieNamingParts":        defaultMovieNamingParts(),
		"namingParts":             defaultNamingParts(),
		"episodePadding":          2,
		"episodePaddingFields":    []string{"episodeE", "episodeNumber", "episodeZh"},
		"retryDelaysSeconds":      []int{60, 300, 900},
		"modelConfigs":            defaultModelConfigs(),
		"activeModelId":           "kilo-nvidia-nemotron-3-5-lightning-free",
		"metadataProviderConfigs": map[string]any{},
		"proxyUrl":                "",
		"proxyUsername":           "",
		"proxyPassword":           "",
		"githubProxyMode":         netproxy.GitHubModeGlobal,
		"githubProxyUrl":          "",
		"githubProxyUsername":     "",
		"githubProxyPassword":     "",
		"proxyNoProxy":            "",
	}
	for key, value := range defaults {
		if _, err := s.Store.GetSetting(ctx, key); err == nil {
			continue
		} else if !store.IsNotFound(err) {
			return err
		}
		if err := s.Store.PutSettingValue(ctx, key, value); err != nil {
			return err
		}
	}
	if err := s.migrateNamingDefaults(ctx); err != nil {
		return err
	}
	return nil
}

const DefaultDirectoryRules = `动漫:
  genre_ids: "16"

电影:
  media_type: "movie"

电视剧:
  media_type: "tv"`

func defaultNamingParts() []NamingPart {
	return []NamingPart{
		{Type: "field", Value: "titleZh"},
		{Type: "separator", Value: " "},
		{Type: "field", Value: "season"},
		{Type: "field", Value: "episodeE"},
		{Type: "separator", Value: " "},
		{Type: "field", Value: "resolution"},
		{Type: "separator", Value: " "},
		{Type: "field", Value: "videoCodec"},
	}
}

func defaultMovieNamingParts() []NamingPart {
	return []NamingPart{
		{Type: "field", Value: "titleZh"},
		{Type: "separator", Value: " "},
		{Type: "field", Value: "year"},
		{Type: "separator", Value: " "},
		{Type: "field", Value: "resolution"},
		{Type: "separator", Value: " "},
		{Type: "field", Value: "videoCodec"},
	}
}

func defaultFolderNamingParts() []NamingPart {
	return []NamingPart{
		{Type: "field", Value: "titleZh"},
		{Type: "separator", Value: " "},
		{Type: "separator", Value: "("},
		{Type: "field", Value: "year"},
		{Type: "separator", Value: ")"},
		{Type: "separator", Value: " "},
		{Type: "separator", Value: "{"},
		{Type: "field", Value: "externalId"},
		{Type: "separator", Value: "}"},
	}
}

const namingDefaultsVersion = 2

func legacyDefaultNamingParts() []NamingPart {
	return []NamingPart{
		{Type: "field", Value: "titleZh"},
		{Type: "separator", Value: "."},
		{Type: "field", Value: "year"},
		{Type: "separator", Value: "."},
		{Type: "field", Value: "season"},
		{Type: "field", Value: "episodeE"},
	}
}

func legacyDefaultMovieNamingParts() []NamingPart {
	return []NamingPart{
		{Type: "field", Value: "titleZh"},
		{Type: "separator", Value: "."},
		{Type: "field", Value: "year"},
	}
}

func legacyDefaultFolderNamingParts() []NamingPart {
	return []NamingPart{
		{Type: "field", Value: "titleZh"},
		{Type: "separator", Value: "."},
		{Type: "field", Value: "year"},
		{Type: "separator", Value: "."},
		{Type: "field", Value: "externalId"},
	}
}

func (s *Service) migrateNamingDefaults(ctx context.Context) error {
	if raw, err := s.Store.GetSetting(ctx, "namingDefaultsVersion"); err == nil {
		if jsonInt(json.RawMessage(raw), 0) >= namingDefaultsVersion {
			return nil
		}
	} else if !store.IsNotFound(err) {
		return err
	}
	upgrades := []struct {
		key     string
		legacy  []NamingPart
		current []NamingPart
	}{
		{"folderNamingParts", legacyDefaultFolderNamingParts(), defaultFolderNamingParts()},
		{"movieNamingParts", legacyDefaultMovieNamingParts(), defaultMovieNamingParts()},
		{"namingParts", legacyDefaultNamingParts(), defaultNamingParts()},
	}
	for _, upgrade := range upgrades {
		raw, err := s.Store.GetSetting(ctx, upgrade.key)
		if err != nil {
			if store.IsNotFound(err) {
				continue
			}
			return err
		}
		var stored []NamingPart
		if err := json.Unmarshal([]byte(raw), &stored); err != nil {
			continue
		}
		if !namingPartsEqual(stored, upgrade.legacy) {
			continue
		}
		if err := s.Store.PutSettingValue(ctx, upgrade.key, upgrade.current); err != nil {
			return err
		}
	}
	return s.Store.PutSettingValue(ctx, "namingDefaultsVersion", namingDefaultsVersion)
}

func namingPartsEqual(a, b []NamingPart) bool {
	if len(a) != len(b) {
		return false
	}
	for index := range a {
		if a[index] != b[index] {
			return false
		}
	}
	return true
}

func defaultModelConfigs() []ModelConfig {
	return []ModelConfig{
		{ID: "kilo-nvidia-nemotron-3-5-lightning-free", Name: "NVIDIA Nemotron 3.5 Lightning", BaseURL: "https://api.kilo.ai/api/gateway", ModelID: "nvidia/nemotron-3.5-lightning:free", BuiltIn: true, Free: true},
		{ID: "kilo-auto-free", Name: "Kilo Auto Free", BaseURL: "https://api.kilo.ai/api/gateway", ModelID: "kilo-auto/free", BuiltIn: true, Free: true},
		{ID: "kilo-nvidia-nemotron-3-ultra-free", Name: "NVIDIA Nemotron 3 Ultra", BaseURL: "https://api.kilo.ai/api/gateway", ModelID: "nvidia/nemotron-3-ultra-550b-a55b:free", BuiltIn: true, Free: true},
		{ID: "kilo-openrouter-free", Name: "OpenRouter Free", BaseURL: "https://api.kilo.ai/api/gateway", ModelID: "openrouter/free", BuiltIn: true, Free: true},
	}
}

func (s *Service) GetSettings(ctx context.Context) (*Settings, error) {
	raw, err := s.Store.AllSettings(ctx)
	if err != nil {
		return nil, err
	}
	get := func(key string) json.RawMessage { return raw[key] }
	settings := &Settings{
		OfflineDownload:       readOfflineSettings(get("offlineDownload")),
		AppBaseURL:            jsonString(get("appBaseUrl"), "http://localhost:8080"),
		LibraryRoot:           jsonString(get("libraryRoot"), "/DriveVision"),
		StrmEnabled:           jsonBool(get("strmEnabled"), false),
		StrmRoot:              jsonString(get("strmRoot"), ""),
		StrmPlaybackMode:      jsonString(get("strmPlaybackMode"), "original"),
		TimeZoneName:          jsonString(get("timeZoneName"), "Asia/Shanghai"),
		CustomDirectoryRules:  jsonString(get("customDirectoryRules"), DefaultDirectoryRules),
		RestrictedRatingScope: jsonString(get("restrictedRatingScope"), "source"),
		InspectionTimes:       jsonStringSlice(get("inspectionTimes"), []string{"03:00", "15:00"}),
		InspectionConcurrency: jsonInt(get("inspectionConcurrency"), 2),
		DefaultMetadataSource: jsonString(get("defaultMetadataSource"), "tmdb"),
		SearchMetadataSources: jsonStringSlice(get("searchMetadataSources"), []string{"tmdb", "douban"}),
		SubtitleLanguages:     jsonStringSlice(get("subtitleLanguages"), []string{"zh-CN", "zh-TW"}),
		SourcePreferences:     jsonStringSlice(get("sourcePreferences"), nil),
		EpisodePadding:        jsonInt(get("episodePadding"), 2),
		EpisodePaddingFields:  jsonStringSlice(get("episodePaddingFields"), []string{"episodeE", "episodeNumber", "episodeZh"}),
		RetryDelaysSeconds:    jsonIntSlice(get("retryDelaysSeconds"), []int{60, 300, 900}),
		ProxyURL:              jsonString(get("proxyUrl"), ""),
		ProxyUsername:         jsonString(get("proxyUsername"), ""),
		ProxyPassword:         jsonString(get("proxyPassword"), ""),
		GitHubProxyMode:       jsonString(get("githubProxyMode"), netproxy.GitHubModeGlobal),
		GitHubProxyURL:        jsonString(get("githubProxyUrl"), ""),
		GitHubProxyUsername:   jsonString(get("githubProxyUsername"), ""),
		GitHubProxyPassword:   jsonString(get("githubProxyPassword"), ""),
		ProxyNoProxy:          jsonString(get("proxyNoProxy"), ""),
	}
	settings.NamingParts = decodeNamingParts(get("namingParts"), defaultNamingParts())
	settings.MovieNamingParts = decodeNamingParts(get("movieNamingParts"), defaultMovieNamingParts())
	settings.FolderNamingParts = decodeNamingParts(get("folderNamingParts"), defaultFolderNamingParts())
	settings.ModelConfigs = decodeModelConfigs(get("modelConfigs"))
	settings.ActiveModelID = jsonString(get("activeModelId"), settings.ModelConfigs[0].ID)
	settings.ProxyPasswordSet = settings.ProxyPassword != ""
	settings.GitHubProxyPasswordSet = settings.GitHubProxyPassword != ""

	if err := s.loadMetadataSettings(ctx, settings, raw); err != nil {
		return nil, err
	}
	return settings, nil
}

func (s *Service) loadMetadataSettings(ctx context.Context, settings *Settings, raw map[string]json.RawMessage) error {
	settings.MetadataProviderConfigs = map[string]map[string]any{}
	var stored map[string]map[string]any
	if data := raw["metadataProviderConfigs"]; len(data) > 0 {
		_ = json.Unmarshal(data, &stored)
	}
	for key, value := range stored {
		settings.MetadataProviderConfigs[key] = value
	}
	settings.MetadataProviderSecrets = map[string]map[string]string{}
	for _, provider := range MetadataProviderDefinitions() {
		configValue := settings.MetadataProviderConfigs[provider.ID]
		if configValue == nil {
			configValue = map[string]any{}
		}
		if installation, err := s.Store.GetPluginInstallation(ctx, provider.ID); err == nil && installation.Status == "installed" {
			pluginConfig := map[string]any{}
			if err := json.Unmarshal([]byte(installation.Config), &pluginConfig); err == nil {
				for key, value := range pluginConfig {
					configValue[key] = value
				}
			}
		}
		secretValues := map[string]string{}
		for _, field := range provider.Fields {
			if !field.Secret {
				continue
			}
			encrypted, err := s.Store.GetPluginSecret(ctx, provider.ID, field.Key)
			if err != nil || encrypted == "" {
				continue
			}
			plain, err := s.Decrypt(encrypted)
			if err == nil && plain != "" {
				secretValues[field.Key] = plain
			}
		}
		if len(secretValues) > 0 {
			settings.MetadataProviderSecrets[provider.ID] = secretValues
		}
	}
	settings.MetadataProviderIDs = []string{"tmdb", "douban"}
	settings.MetadataProviders = make([]MetadataProviderView, 0, len(MetadataProviderDefinitions()))
	for _, definition := range MetadataProviderDefinitions() {
		values := map[string]any{}
		secretConfigured := map[string]bool{}
		for _, field := range definition.Fields {
			if field.Secret {
				_, present := settings.MetadataProviderSecrets[definition.ID][field.Key]
				secretConfigured[field.Key] = present
				continue
			}
			if value, ok := settings.MetadataProviderConfigs[definition.ID][field.Key]; ok {
				values[field.Key] = value
			} else if field.Default != nil {
				values[field.Key] = field.Default
			} else {
				values[field.Key] = ""
			}
		}
		settings.MetadataProviders = append(settings.MetadataProviders, MetadataProviderView{
			ID: definition.ID, Name: definition.Name, Description: definition.Description,
			Version: definition.Version, Required: definition.Required, CanDisable: definition.CanDisable,
			Capabilities: definition.Capabilities, Fields: definition.Fields,
			Values: values, SecretConfigured: secretConfigured,
		})
	}
	if !contains(settings.MetadataProviderIDs, settings.DefaultMetadataSource) {
		settings.DefaultMetadataSource = "tmdb"
	}
	settings.SearchMetadataSources = filterStrings(settings.SearchMetadataSources, settings.MetadataProviderIDs)
	if len(settings.SearchMetadataSources) == 0 {
		settings.SearchMetadataSources = []string{settings.DefaultMetadataSource}
	}
	return nil
}

type MetadataProviderDefinition struct {
	ID           string
	Name         string
	Description  string
	Version      string
	Required     bool
	CanDisable   bool
	Capabilities map[string]bool
	Fields       []MetadataConfigField
}

func MetadataProviderDefinitions() []MetadataProviderDefinition {
	return []MetadataProviderDefinition{
		{
			ID: "tmdb", Name: "TMDB", Description: "The Movie Database，内置必需元数据源，负责发现、搜索、详情和季集。",
			Version: "1.1.1", Required: true, CanDisable: false,
			Capabilities: map[string]bool{"discover": true, "discoverAll": true, "search": true, "detail": true, "season": true, "imageUrl": true, "healthCheck": true, "explore": true},
			Fields: []MetadataConfigField{
				{Key: "apiKey", Label: "API Key", Type: "pass" + "word", Secret: true, Required: true, Help: "TMDB v3 API Key。"},
				{Key: "apiServer", Label: "API 地址", Type: "select", Default: "https://api.themoviedb.org", Help: "可选择预设地址，也可以直接填写自定义地址。", Options: []string{"https://api.themoviedb.org", "https://api.tmdb.org"}},
				{Key: "imageBaseUrl", Label: "图片服务地址", Type: "url", Default: "https://image.tmdb.org"},
				{Key: "language", Label: "语言", Type: "text", Default: "zh-CN"},
				{Key: "cacheTtlHours", Label: "缓存时长（小时）", Type: "number", Default: 24},
			},
		},
		{
			ID: "douban", Name: "豆瓣", Description: "豆瓣条目搜索与详情，支持按条目关联 TMDB。",
			Version: "1.0.0", Required: false, CanDisable: true,
			Capabilities: map[string]bool{"discover": true, "discoverAll": true, "search": true, "detail": true, "season": true, "imageUrl": true, "healthCheck": true, "explore": true},
			Fields:       []MetadataConfigField{},
		},
	}
}

func (s *Service) SaveSettings(ctx context.Context, patch map[string]any) (*Settings, error) {
	current, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	if value, ok := patch["offlineDownload"]; ok {
		raw, err := json.Marshal(value)
		next := current.OfflineDownload
		if err != nil || string(raw) == "null" || json.Unmarshal(raw, &next) != nil || !next.valid() {
			return nil, NewError("VALIDATION_ERROR", "离线下载设置不合法。")
		}
		patch["offlineDownload"] = next
	}
	if err := validateProxyPatch(*current, patch); err != nil {
		return nil, err
	}
	for key, value := range patch {
		if key == "timeZone" {
			if _, exists := patch["timeZoneName"]; !exists {
				key = "timeZoneName"
			}
		}
		switch key {
		case "proxyUrl", "githubProxyUrl":
			value = strings.TrimSpace(fmt.Sprint(value))
		case "githubProxyMode":
			mode := strings.ToLower(strings.TrimSpace(fmt.Sprint(value)))
			value = mode
		case "proxyNoProxy":
			value = strings.TrimSpace(fmt.Sprint(value))
		case "proxyUsername", "githubProxyUsername":
			value = strings.TrimSpace(fmt.Sprint(value))
		case "proxyPassword", "githubProxyPassword":
			continue
		case "clearProxyPassword":
			continue
		case "clearGithubProxyPassword":
			continue
		case "panSouEnabled", "panSouBaseUrl", "jyingEnabled", "jyingApiKey", "jyingApiKeyConfigured", "jyingApiKeyEncrypted":
			continue
		case "metadataProviders":
			continue
		case "metadataProviderSecrets":
			if values, ok := value.(map[string]any); ok {
				if err := s.saveMetadataSecrets(ctx, values); err != nil {
					return nil, err
				}
			}
			continue
		case "metadataProviderConfigs":
			if values, ok := value.(map[string]any); ok {
				if err := s.saveMetadataConfigs(ctx, values); err != nil {
					return nil, err
				}
			}
			continue
		case "modelConfigs":
			models, ok := decodeModelConfigPatch(value)
			if !ok {
				return nil, fmt.Errorf("modelConfigs 不合法")
			}
			merged := mergeModelConfigs(models, current.ModelConfigs, s)
			if err := s.Store.PutSettingValue(ctx, "modelConfigs", merged); err != nil {
				return nil, err
			}
			continue
		case "appBaseUrl":
			if text, ok := value.(string); ok && !strings.HasPrefix(text, "http://") && !strings.HasPrefix(text, "https://") {
				return nil, fmt.Errorf("请输入有效的 http(s) 地址")
			}
		case "inspectionTimes":
			times, ok := stringSlice(value)
			if !ok || len(times) == 0 {
				return nil, fmt.Errorf("巡检时间不合法")
			}
			for _, item := range times {
				if _, err := time.Parse("15:04", item); err != nil {
					return nil, fmt.Errorf("巡检时间不合法：%s", item)
				}
			}
		case "timeZoneName":
			text, _ := value.(string)
			if _, err := time.LoadLocation(strings.TrimSpace(text)); err != nil {
				return nil, fmt.Errorf("时区不合法：%s", text)
			}
		case "namingParts", "movieNamingParts":
			parts, ok := decodeParts(value)
			if !ok || len(parts) == 0 {
				return nil, fmt.Errorf("命名规则不合法")
			}
			value = parts
		case "folderNamingParts":
			parts, ok := decodeParts(value)
			if !ok || len(parts) == 0 {
				return nil, fmt.Errorf("文件夹命名规则不合法")
			}
			if err := validateFolderNamingParts(parts); err != nil {
				return nil, err
			}
			value = parts
		case "strmEnabled":
			enabled, _ := value.(bool)
			root := current.StrmRoot
			if incoming, ok := patch["strmRoot"].(string); ok {
				root = strings.TrimSpace(incoming)
			}
			if (enabled || root != "") && root == "" {
				return nil, fmt.Errorf("开启 STRM 时必须填写 STRM 文件根目录")
			}
		}
		if err := s.Store.PutSettingValue(ctx, key, value); err != nil {
			return nil, err
		}
	}
	if err := s.saveProxyPasswords(ctx, patch); err != nil {
		return nil, err
	}
	if _, ok := patch["activeModelId"]; !ok {
		_ = s.Store.PutSettingValue(ctx, "activeModelId", current.ActiveModelID)
	}
	updated, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	if err := validateProxySettings(*updated); err != nil {
		return nil, err
	}
	netproxy.Configure(ProxyConfig(*updated))
	return updated, nil
}

func validateProxyPatch(current Settings, patch map[string]any) error {
	candidate := current
	if value, ok := patch["proxyUrl"]; ok {
		candidate.ProxyURL = strings.TrimSpace(fmt.Sprint(value))
	}
	if value, ok := patch["proxyUsername"]; ok {
		candidate.ProxyUsername = strings.TrimSpace(fmt.Sprint(value))
	}
	if value, ok := patch["proxyPassword"].(string); ok && value != "" {
		candidate.ProxyPassword = value
	}
	if value, ok := patch["clearProxyPassword"].(bool); ok && value {
		candidate.ProxyPassword = ""
	}
	if value, ok := patch["githubProxyMode"]; ok {
		candidate.GitHubProxyMode = strings.ToLower(strings.TrimSpace(fmt.Sprint(value)))
	}
	if value, ok := patch["githubProxyUrl"]; ok {
		candidate.GitHubProxyURL = strings.TrimSpace(fmt.Sprint(value))
	}
	if value, ok := patch["githubProxyUsername"]; ok {
		candidate.GitHubProxyUsername = strings.TrimSpace(fmt.Sprint(value))
	}
	if value, ok := patch["githubProxyPassword"].(string); ok && value != "" {
		candidate.GitHubProxyPassword = value
	}
	if value, ok := patch["clearGithubProxyPassword"].(bool); ok && value {
		candidate.GitHubProxyPassword = ""
	}
	if value, ok := patch["proxyNoProxy"]; ok {
		candidate.ProxyNoProxy = strings.TrimSpace(fmt.Sprint(value))
	}
	for key, raw := range map[string]string{
		"全局代理地址": candidate.ProxyURL, "GitHub 代理地址": candidate.GitHubProxyURL,
	} {
		if _, err := netproxy.ValidateURL(raw); err != nil {
			return fmt.Errorf("%s无效：%s", key, err.Error())
		}
	}
	if candidate.GitHubProxyMode != netproxy.GitHubModeGlobal &&
		candidate.GitHubProxyMode != netproxy.GitHubModeDirect &&
		candidate.GitHubProxyMode != netproxy.GitHubModeCustom {
		return fmt.Errorf("GitHub 代理模式不合法")
	}
	if err := netproxy.ValidateBypass(candidate.ProxyNoProxy); err != nil {
		return fmt.Errorf("不代理地址无效：%s", err.Error())
	}
	return validateProxySettings(candidate)
}

func (s *Service) saveProxyPasswords(ctx context.Context, patch map[string]any) error {
	if value, ok := patch["clearProxyPassword"].(bool); ok && value {
		if err := s.Store.PutSettingValue(ctx, "proxyPassword", ""); err != nil {
			return err
		}
	}
	if value, ok := patch["proxyPassword"].(string); ok && value != "" {
		if err := s.Store.PutSettingValue(ctx, "proxyPassword", value); err != nil {
			return err
		}
	}
	if value, ok := patch["clearGithubProxyPassword"].(bool); ok && value {
		if err := s.Store.PutSettingValue(ctx, "githubProxyPassword", ""); err != nil {
			return err
		}
	}
	if value, ok := patch["githubProxyPassword"].(string); ok && value != "" {
		if err := s.Store.PutSettingValue(ctx, "githubProxyPassword", value); err != nil {
			return err
		}
	}
	return nil
}

func validateProxySettings(settings Settings) error {
	config := ProxyConfig(settings)
	if (config.Global.Username == "") != (config.Global.Password == "") {
		return fmt.Errorf("全局代理的用户名和密码必须同时填写或同时留空")
	}
	if (config.GitHub.Username == "") != (config.GitHub.Password == "") {
		return fmt.Errorf("GitHub 代理的用户名和密码必须同时填写或同时留空")
	}
	if config.GitHubMode == netproxy.GitHubModeCustom && strings.TrimSpace(config.GitHub.URL) == "" {
		return fmt.Errorf("GitHub 单独代理必须填写代理地址")
	}
	return nil
}

func ProxyConfig(settings Settings) netproxy.Config {
	return netproxy.Config{
		Global: netproxy.Endpoint{
			URL: settings.ProxyURL, Username: settings.ProxyUsername, Password: settings.ProxyPassword,
		},
		GitHub: netproxy.Endpoint{
			URL: settings.GitHubProxyURL, Username: settings.GitHubProxyUsername, Password: settings.GitHubProxyPassword,
		},
		GitHubMode: settings.GitHubProxyMode,
		Bypass:     settings.ProxyNoProxy,
	}
}

func (s *Service) saveMetadataSecrets(ctx context.Context, values map[string]any) error {
	for providerID, raw := range values {
		entries, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		for key, value := range entries {
			text, _ := value.(string)
			text = strings.TrimSpace(text)
			if text == "" {
				continue
			}
			encrypted, err := s.Encrypt(text)
			if err != nil {
				return err
			}
			if err := s.Store.PutPluginSecret(ctx, providerID, key, encrypted); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Service) saveMetadataConfigs(ctx context.Context, values map[string]any) error {
	stored := map[string]any{}
	if raw, err := s.Store.GetSetting(ctx, "metadataProviderConfigs"); err == nil {
		_ = json.Unmarshal([]byte(raw), &stored)
	}
	for key, value := range values {
		stored[key] = value
	}
	return s.Store.PutSettingValue(ctx, "metadataProviderConfigs", stored)
}

func mergeModelConfigs(input []ModelConfig, current []ModelConfig, s *Service) []ModelConfig {
	byID := map[string]ModelConfig{}
	for _, model := range current {
		byID[model.ID] = model
	}
	output := make([]ModelConfig, 0, len(input)+len(current))
	seen := map[string]bool{}
	for _, model := range input {
		if seen[model.ID] {
			continue
		}
		seen[model.ID] = true
		existing := byID[model.ID]
		if model.ClearAPIKey {
			model.APIKey = ""
		} else if model.APIKey == "" && !model.BuiltIn {
			model.APIKey = existing.APIKey
		}
		model.ClearAPIKey = false
		if model.BuiltIn {
			model.APIKey = ""
		}
		model.APIKeyConfigured = model.APIKey != ""
		output = append(output, model)
	}
	for _, model := range current {
		if !seen[model.ID] {
			if model.BuiltIn {
				model.APIKey = ""
			}
			model.APIKeyConfigured = model.APIKey != ""
			output = append(output, model)
		}
	}
	return output
}

func decodeModelConfigs(raw json.RawMessage) []ModelConfig {
	var models []ModelConfig
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &models)
	}
	if len(models) == 0 {
		return defaultModelConfigs()
	}
	for index := range models {
		if models[index].BuiltIn {
			models[index].APIKey = ""
		}
		models[index].APIKeyConfigured = models[index].APIKey != ""
	}
	return models
}

func decodeModelConfigPatch(value any) ([]ModelConfig, bool) {
	body, err := json.Marshal(value)
	if err != nil {
		return nil, false
	}
	var raw []struct {
		ID      string `json:"id"`
		Name    string `json:"name"`
		BaseURL string `json:"baseUrl"`
		ModelID string `json:"modelId"`
		APIKey  string `json:"apiKey"`
		Clear   bool   `json:"clearApiKey"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, false
	}
	output := make([]ModelConfig, 0, len(raw))
	for _, item := range raw {
		apiKey := item.APIKey
		if item.Clear {
			apiKey = ""
		}
		output = append(output, ModelConfig{
			ID: item.ID, Name: item.Name, BaseURL: item.BaseURL, ModelID: item.ModelID,
			APIKey: apiKey, ClearAPIKey: item.Clear, BuiltIn: isBuiltinModelID(item.ID), Free: isBuiltinModelID(item.ID),
		})
	}
	return output, true
}

func isBuiltinModelID(id string) bool {
	for _, model := range defaultModelConfigs() {
		if model.ID == id {
			return true
		}
	}
	return false
}

func decodeNamingParts(raw json.RawMessage, fallback []NamingPart) []NamingPart {
	parts, ok := decodeParts(raw)
	if !ok || len(parts) == 0 {
		return fallback
	}
	return parts
}

func decodeParts(value any) ([]NamingPart, bool) {
	if value == nil {
		return nil, false
	}
	body, err := json.Marshal(value)
	if err != nil {
		return nil, false
	}
	var parts []NamingPart
	if err := json.Unmarshal(body, &parts); err != nil {
		return nil, false
	}
	for _, part := range parts {
		if part.Type != "field" && part.Type != "separator" {
			return nil, false
		}
	}
	return parts, true
}

func validateFolderNamingParts(parts []NamingPart) error {
	fields := map[string]bool{"titleZh": true, "titleEn": true, "year": true, "externalId": true}
	separators := map[string]bool{".": true, "-": true, " ": true, "(": true, ")": true, "{": true, "}": true}
	for _, part := range parts {
		switch part.Type {
		case "field":
			if !fields[part.Value] {
				return fmt.Errorf("文件夹命名不支持字段：%s", part.Value)
			}
		case "separator":
			if !separators[part.Value] {
				return fmt.Errorf("文件夹命名不支持分隔符：%s", part.Value)
			}
		}
	}
	return nil
}

func jsonString(raw json.RawMessage, fallback string) string {
	if len(raw) == 0 {
		return fallback
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return fallback
	}
	return value
}

func jsonBool(raw json.RawMessage, fallback bool) bool {
	if len(raw) == 0 {
		return fallback
	}
	var value bool
	if err := json.Unmarshal(raw, &value); err != nil {
		return fallback
	}
	return value
}

func jsonInt(raw json.RawMessage, fallback int) int {
	if len(raw) == 0 {
		return fallback
	}
	var value int
	if err := json.Unmarshal(raw, &value); err != nil {
		return fallback
	}
	return value
}

func jsonStringSlice(raw json.RawMessage, fallback []string) []string {
	if len(raw) == 0 {
		return fallback
	}
	var value []string
	if err := json.Unmarshal(raw, &value); err != nil {
		return fallback
	}
	return value
}

func jsonIntSlice(raw json.RawMessage, fallback []int) []int {
	if len(raw) == 0 {
		return fallback
	}
	var value []int
	if err := json.Unmarshal(raw, &value); err != nil {
		return fallback
	}
	return value
}

func stringSlice(value any) ([]string, bool) {
	body, err := json.Marshal(value)
	if err != nil {
		return nil, false
	}
	var output []string
	if err := json.Unmarshal(body, &output); err != nil {
		return nil, false
	}
	return output, true
}

func contains(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func filterStrings(values, allowed []string) []string {
	seen := map[string]bool{}
	output := make([]string, 0, len(values))
	for _, value := range values {
		if contains(allowed, value) && !seen[value] {
			seen[value] = true
			output = append(output, value)
		}
	}
	return output
}

func (s *Service) DataFile(parts ...string) string {
	all := append([]string{s.Config.DataDir}, parts...)
	return filepath.Join(all...)
}

func (s *Service) TaskLog(level applog.Level, taskType string, taskID int64, message string, details ...string) {
	if s == nil || s.Logs == nil || taskID <= 0 {
		return
	}
	if len(details) > 0 {
		message = strings.TrimSpace(message + " " + strings.Join(details, " "))
	}
	s.Logs.WriteRecord(applog.Record{
		At: time.Now(), Level: level, Scope: taskType, Message: message,
		TaskType: taskType, TaskID: taskID,
	})
}
