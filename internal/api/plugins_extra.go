package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/plugins"
	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const maxPluginBackupBytes = 64 << 20

type pluginBackupKV struct {
	Collection string          `json:"collection"`
	Key        string          `json:"key"`
	Value      json.RawMessage `json:"value"`
	CreatedAt  time.Time       `json:"createdAt"`
	UpdatedAt  time.Time       `json:"updatedAt"`
}

type pluginBackup struct {
	SchemaVersion int                 `json:"schemaVersion"`
	PluginID      string              `json:"pluginId"`
	PluginVersion string              `json:"pluginVersion"`
	ExportedAt    time.Time           `json:"exportedAt"`
	Config        json.RawMessage     `json:"config"`
	KV            []pluginBackupKV    `json:"kv"`
	Secrets       map[string]string   `json:"secrets"`
	Audit         []store.PluginAudit `json:"audit"`
}

func (s *Server) handleGetPlugin(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	id := r.PathValue("id")
	row, err := s.plugins.Get(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusNotFound, "PLUGIN_NOT_FOUND", "插件尚未安装。")
		return
	}
	manifest, err := s.plugins.Manifest(*row)
	if err != nil {
		writeAppError(w, err)
		return
	}
	section := r.URL.Query().Get("section")
	switch section {
	case "settings":
		writeJSON(w, http.StatusOK, map[string]any{
			"manifest": manifest, "config": s.plugins.ConfigView(*row, manifest),
			"configured": s.plugins.Configured(*row, manifest),
		})
		return
	case "data":
		snapshot, err := s.pluginDataSnapshot(r, id)
		if err != nil {
			writeAppError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, snapshot)
		return
	}
	view := s.pluginView(*row)
	view["config"] = s.plugins.ConfigView(*row, manifest)
	capabilities, _ := s.store.ListPluginCapabilities(r.Context(), "")
	filtered := make([]store.PluginCapability, 0)
	for _, capability := range capabilities {
		if capability.PluginID == id {
			filtered = append(filtered, capability)
		}
	}
	view["capabilities"] = filtered
	audit, _ := s.store.ListPluginAudit(r.Context(), id, 50)
	view["audit"] = audit
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) pluginDataSnapshot(r *http.Request, id string) (map[string]any, error) {
	collections := []string{}
	_ = s.store.DB.WithContext(r.Context()).Model(&store.PluginKV{}).
		Where("plugin_id = ?", id).Distinct("collection").Order("collection").Pluck("collection", &collections).Error
	items := []map[string]any{}
	for _, collection := range collections {
		rows, err := s.store.ListPluginKV(r.Context(), id, collection, 200, 0)
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			items = append(items, map[string]any{
				"collection": row.Collection, "key": row.Key,
				"value": json.RawMessage(row.Value), "bytes": row.ValueBytes,
				"updatedAt": row.UpdatedAt,
			})
		}
	}
	count, bytes, err := s.store.PluginKVUsage(r.Context(), id)
	if err != nil {
		return nil, err
	}
	audit, _ := s.store.ListPluginAudit(r.Context(), id, 100)
	return map[string]any{
		"collections": collections, "items": items,
		"usage": map[string]any{"entries": count, "bytes": bytes},
		"audit": audit,
	}, nil
}

func (s *Server) handleExportPluginData(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	id := r.PathValue("id")
	row, err := s.plugins.Get(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusNotFound, "PLUGIN_NOT_FOUND", "插件尚未安装。")
		return
	}
	var rows []store.PluginKV
	if err := s.store.DB.WithContext(r.Context()).
		Where("plugin_id = ?", id).Order("collection, key").Find(&rows).Error; err != nil {
		writeAppError(w, err)
		return
	}
	items := make([]pluginBackupKV, 0, len(rows))
	for _, item := range rows {
		items = append(items, pluginBackupKV{
			Collection: item.Collection, Key: item.Key,
			Value: json.RawMessage(item.Value), CreatedAt: item.CreatedAt, UpdatedAt: item.UpdatedAt,
		})
	}
	var secretRows []store.PluginSecret
	if err := s.store.DB.WithContext(r.Context()).
		Where("plugin_id = ?", id).Order("key").Find(&secretRows).Error; err != nil {
		writeAppError(w, err)
		return
	}
	secrets := make(map[string]string, len(secretRows))
	for _, secret := range secretRows {
		if id == "re0" && (secret.Key == "session" || secret.Key == "pairing") {
			continue
		}
		plain, err := domain.DecryptSecret(secret.ValueEncrypted, s.cfg.CredentialEncryptionKey)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "PLUGIN_BACKUP_FAILED", "插件密钥无法解密，不能导出。")
			return
		}
		secrets[secret.Key] = plain
	}
	config := json.RawMessage("{}")
	if json.Valid([]byte(row.Config)) {
		config = json.RawMessage(row.Config)
	}
	_ = s.store.InsertPluginAudit(r.Context(), id, "export",
		fmt.Sprintf("schema=1 kv=%d secrets=%d", len(items), len(secrets)))
	audit, _ := s.store.ListPluginAudit(r.Context(), id, 1000)
	backup := pluginBackup{
		SchemaVersion: 1, PluginID: id, PluginVersion: row.Version,
		ExportedAt: time.Now().UTC(), Config: config, KV: items, Secrets: secrets, Audit: audit,
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="drivevision-plugin-backup.json"`)
	w.Header().Set("Cache-Control", "no-store")
	if err := json.NewEncoder(w).Encode(backup); err != nil {
		s.logger.Warn("export plugin backup", "plugin", id, "error", err)
	}
}

func (s *Server) handleImportPluginData(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id := r.PathValue("id")
	body, err := io.ReadAll(io.LimitReader(r.Body, maxPluginBackupBytes+1))
	if err != nil || int64(len(body)) > maxPluginBackupBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "PLUGIN_BACKUP_TOO_LARGE", "插件备份不能超过 64 MiB。")
		return
	}
	var backup pluginBackup
	if err := json.Unmarshal(body, &backup); err != nil {
		writeError(w, http.StatusBadRequest, "PLUGIN_BACKUP_INVALID", "插件备份不是合法的 JSON。")
		return
	}
	if backup.SchemaVersion != 1 || backup.PluginID != id {
		writeError(w, http.StatusBadRequest, "PLUGIN_BACKUP_INVALID", "插件备份版本或插件 ID 不匹配。")
		return
	}
	row, err := s.plugins.Get(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusNotFound, "PLUGIN_NOT_FOUND", "插件尚未安装。")
		return
	}
	config, err := normalizePluginBackupConfig(backup.Config)
	if err != nil {
		writeError(w, http.StatusBadRequest, "PLUGIN_BACKUP_INVALID", err.Error())
		return
	}
	if len(backup.KV) > 10000 {
		writeError(w, http.StatusBadRequest, "PLUGIN_BACKUP_INVALID", "插件备份条目超过 10000 条。")
		return
	}
	now := time.Now().UTC()
	kvRows := make([]store.PluginKV, 0, len(backup.KV))
	seen := map[string]bool{}
	var totalBytes int64
	for _, item := range backup.KV {
		if !plugins.ValidateStorageIdentity(item.Collection, item.Key) {
			writeError(w, http.StatusBadRequest, "PLUGIN_BACKUP_INVALID", "插件备份包含不合法的存储键。")
			return
		}
		identity := item.Collection + "\x00" + item.Key
		if seen[identity] {
			writeError(w, http.StatusBadRequest, "PLUGIN_BACKUP_INVALID", "插件备份包含重复的存储键。")
			return
		}
		seen[identity] = true
		if len(item.Value) == 0 || !json.Valid(item.Value) {
			writeError(w, http.StatusBadRequest, "PLUGIN_BACKUP_INVALID", "插件备份包含无效的存储值。")
			return
		}
		if len(item.Value) > 1<<20 {
			writeError(w, http.StatusBadRequest, "PLUGIN_BACKUP_INVALID", "单个插件存储值不能超过 1 MiB。")
			return
		}
		totalBytes += int64(len(item.Value))
		if totalBytes > 64<<20 {
			writeError(w, http.StatusBadRequest, "PLUGIN_BACKUP_INVALID", "插件存储数据超过 64 MiB 配额。")
			return
		}
		createdAt := item.CreatedAt
		if createdAt.IsZero() {
			createdAt = now
		}
		updatedAt := item.UpdatedAt
		if updatedAt.IsZero() {
			updatedAt = createdAt
		}
		kvRows = append(kvRows, store.PluginKV{
			PluginID: id, Collection: item.Collection, Key: item.Key,
			Value: string(item.Value), ValueBytes: len(item.Value),
			CreatedAt: createdAt, UpdatedAt: updatedAt,
		})
	}
	if len(backup.Secrets) > 1000 {
		writeError(w, http.StatusBadRequest, "PLUGIN_BACKUP_INVALID", "插件密钥数量超过 1000 个。")
		return
	}
	encryptedSecrets := make(map[string]string, len(backup.Secrets))
	for key, plain := range backup.Secrets {
		if !plugins.ValidateStorageIdentity("default", key) {
			writeError(w, http.StatusBadRequest, "PLUGIN_BACKUP_INVALID", "插件备份包含不合法的密钥名。")
			return
		}
		if len(plain) > 1<<20 {
			writeError(w, http.StatusBadRequest, "PLUGIN_BACKUP_INVALID", "单个插件密钥不能超过 1 MiB。")
			return
		}
		encrypted, err := domain.EncryptSecret(plain, s.cfg.CredentialEncryptionKey)
		if err != nil {
			writeAppError(w, err)
			return
		}
		encryptedSecrets[key] = encrypted
	}
	merge := r.URL.Query().Get("mode") == "merge"
	err = s.store.DB.WithContext(r.Context()).Transaction(func(tx *gorm.DB) error {
		if !merge {
			if err := tx.Where("plugin_id = ?", id).Delete(&store.PluginKV{}).Error; err != nil {
				return err
			}
			if err := tx.Where("plugin_id = ?", id).Delete(&store.PluginSecret{}).Error; err != nil {
				return err
			}
		}
		if len(kvRows) > 0 {
			if err := tx.Clauses(clause.OnConflict{
				Columns: []clause.Column{{Name: "plugin_id"}, {Name: "collection"}, {Name: "key"}},
				DoUpdates: clause.AssignmentColumns([]string{
					"value", "value_bytes", "created_at", "updated_at",
				}),
			}).Create(&kvRows).Error; err != nil {
				return err
			}
		}
		for key, encrypted := range encryptedSecrets {
			secret := store.PluginSecret{
				PluginID: id, Key: key, ValueEncrypted: encrypted,
				CreatedAt: now, UpdatedAt: now,
			}
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "plugin_id"}, {Name: "key"}},
				DoUpdates: clause.AssignmentColumns([]string{"value_encrypted", "updated_at"}),
			}).Create(&secret).Error; err != nil {
				return err
			}
		}
		return tx.Model(&store.PluginInstallation{}).Where("plugin_id = ?", id).
			Updates(map[string]any{"config": config, "updated_at": now}).Error
	})
	if err != nil {
		writeAppError(w, err)
		return
	}
	_ = s.store.InsertPluginAudit(r.Context(), id, "import",
		fmt.Sprintf("schema=1 kv=%d secrets=%d mode=%s version=%s",
			len(kvRows), len(encryptedSecrets), map[bool]string{true: "merge", false: "replace"}[merge], row.Version))
	writeJSON(w, http.StatusOK, map[string]any{
		"pluginId": id, "imported": true, "mode": map[bool]string{true: "merge", false: "replace"}[merge],
		"kv": len(kvRows), "secrets": len(encryptedSecrets),
	})
}

func normalizePluginBackupConfig(raw json.RawMessage) (string, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return "{}", nil
	}
	if len(raw) > 1<<20 {
		return "", errors.New("插件配置不能超过 1 MiB。")
	}
	var value map[string]any
	if err := json.Unmarshal(raw, &value); err != nil || value == nil {
		return "", errors.New("插件备份中的配置必须是 JSON 对象。")
	}
	body, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return string(body), nil
}

func (s *Server) handlePatchPlugin(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id := r.PathValue("id")
	var input struct {
		Enabled *bool `json:"enabled"`
	}
	if err := decodeJSON(r, &input); err != nil || input.Enabled == nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	if err := s.plugins.SetEnabled(r.Context(), id, *input.Enabled); err != nil {
		writeError(w, http.StatusBadRequest, "PLUGIN_STATE_FAILED", err.Error())
		return
	}
	s.handleGetPlugin(w, r)
}

func (s *Server) handleSavePluginConfig(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id := r.PathValue("id")
	var input map[string]any
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "插件设置不合法。")
		return
	}
	values, clearSecrets, err := decodePluginConfigInput(input)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "插件设置不合法。")
		return
	}
	row, err := s.plugins.UpdateConfigWithClear(r.Context(), id, values, clearSecrets)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s.pluginView(*row))
}

func decodePluginConfigInput(input map[string]any) (map[string]any, []string, error) {
	values := input
	clearSecrets := []string{}
	if rawValues, wrapped := input["values"]; wrapped {
		typed, ok := rawValues.(map[string]any)
		if !ok {
			return nil, nil, errors.New("插件配置 values 必须是对象。")
		}
		values = typed
		if rawClear, exists := input["clearSecrets"]; exists {
			items, ok := rawClear.([]any)
			if !ok {
				return nil, nil, errors.New("clearSecrets 必须是数组。")
			}
			for _, item := range items {
				key, ok := item.(string)
				if !ok {
					return nil, nil, errors.New("clearSecrets 只能包含字符串。")
				}
				clearSecrets = append(clearSecrets, key)
			}
		}
	} else if nested, ok := input["config"].(map[string]any); ok {
		values = nested
	}
	return values, clearSecrets, nil
}

func (s *Server) handleDeletePlugin(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id := r.PathValue("id")
	retainData := boolParam(r, "retainData") || boolParam(r, "retain")
	if err := s.plugins.Uninstall(r.Context(), id, !retainData); err != nil {
		writeError(w, http.StatusBadRequest, "PLUGIN_UNINSTALL_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "uninstalled": true, "retainData": retainData})
}

func (s *Server) handlePluginAction(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id := r.PathValue("id")
	var input struct {
		Action string         `json:"action"`
		Params map[string]any `json:"params"`
	}
	if err := decodeJSON(r, &input); err != nil || strings.TrimSpace(input.Action) == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	switch input.Action {
	case "resource.resolve":
		writeAppError(w, domain.NewError("FORBIDDEN", "仅巡检可请求资源解锁。"))
		return
	case "run":
		ctx, cancel := contextWithTimeout(r, 30*time.Second)
		defer cancel()
		result, err := s.plugins.Run(ctx, id)
		if err != nil {
			writeError(w, http.StatusBadRequest, "PLUGIN_RUN_FAILED", err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"actionId": input.Action, "result": result})
	case "purge":
		if err := s.plugins.PurgeData(r.Context(), id); err != nil {
			writeAppError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"actionId": input.Action, "result": map[string]any{"purged": true}})
	case "test":
		ctx, cancel := contextWithTimeout(r, 30*time.Second)
		defer cancel()
		result, err := s.plugins.TestResource(ctx, id, input.Params)
		if err != nil {
			writeAppError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"actionId": input.Action, "result": result})
	default:
		result, err := s.plugins.Invoke(r.Context(), id, input.Action, input.Params)
		if err != nil {
			writeAppError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"actionId": input.Action, "result": json.RawMessage(result)})
	}
}

func (s *Server) handlePurgePlugin(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id := r.PathValue("id")
	if err := s.plugins.PurgeData(r.Context(), id); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "purged": true})
}

func (s *Server) handleResetPlugin(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id := r.PathValue("id")
	if err := s.plugins.ResetConfig(r.Context(), id); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "reset": true})
}

func (s *Server) handlePluginRPC(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id := r.PathValue("id")
	var input struct {
		Method string          `json:"method"`
		Params json.RawMessage `json:"params"`
	}
	if err := decodeJSON(r, &input); err != nil || input.Method == "" {
		writeError(w, http.StatusBadRequest, "PLUGIN_INVALID_REQUEST", "插件调用参数不合法。")
		return
	}
	result, err := s.plugins.Invoke(r.Context(), id, input.Method, input.Params)
	if err != nil {
		writeAppError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(result)
}

func (s *Server) handlePluginReadme(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	row, err := s.plugins.Get(r.Context(), r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "PLUGIN_NOT_FOUND", "插件尚未安装。")
		return
	}
	for _, name := range []string{"README.md", "readme.md", "README.txt"} {
		body, err := s.plugins.ReadAsset(*row, name)
		if err == nil {
			writeJSON(w, http.StatusOK, map[string]any{"markdown": string(body)})
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"markdown": ""})
}

func (s *Server) handlePluginIcon(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	row, err := s.plugins.Get(r.Context(), r.PathValue("id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if row.PackagePath == nil {
		if body, contentType, ok := plugins.BuiltinIcon(row.PluginID); ok {
			w.Header().Set("Content-Type", contentType)
			w.Header().Set("Cache-Control", "private, max-age=600")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			_, _ = w.Write(body)
			return
		}
	}
	manifest, err := s.plugins.Manifest(*row)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	candidates := []string{}
	if manifest.Icon != "" {
		candidates = append(candidates, manifest.Icon)
	}
	candidates = append(candidates, "icon.svg", "icon.png", "ui/icon.svg", "ui/icon.png")
	for _, candidate := range candidates {
		body, err := s.plugins.ReadAsset(*row, candidate)
		if err != nil {
			continue
		}
		w.Header().Set("Content-Type", iconContentType(candidate))
		w.Header().Set("Cache-Control", "private, max-age=600")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		_, _ = w.Write(body)
		return
	}
	http.NotFound(w, r)
}

func iconContentType(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	default:
		return "image/svg+xml"
	}
}

func (s *Server) handleDeveloperMode(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		if !s.authenticate(w, r) {
			return
		}
	} else if !s.authenticateMutation(w, r) {
		return
	}
	if r.Method == http.MethodPatch {
		var input struct {
			Enabled bool `json:"enabled"`
		}
		if err := decodeJSON(r, &input); err != nil {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
			return
		}
		if err := s.store.PutSettingValue(r.Context(), "pluginDeveloperMode", input.Enabled); err != nil {
			writeAppError(w, err)
			return
		}
	}
	enabled := false
	if raw, err := s.store.GetSetting(r.Context(), "pluginDeveloperMode"); err == nil {
		_ = json.Unmarshal([]byte(raw), &enabled)
	}
	writeJSON(w, http.StatusOK, map[string]any{"enabled": enabled})
}

const (
	pluginMarketCacheHoursKey     = "pluginMarketCacheHours"
	pluginMarketCacheDefaultHours = 1
	pluginMarketFailureCooldown   = 10 * time.Minute
	pluginRepositoryIndexTimeout  = 60 * time.Second
)

func (s *Server) pluginMarketCacheTTL(ctx context.Context) int {
	raw, err := s.store.GetSetting(ctx, pluginMarketCacheHoursKey)
	if err != nil {
		return pluginMarketCacheDefaultHours
	}
	var hours int
	if err := json.Unmarshal([]byte(raw), &hours); err != nil {
		return pluginMarketCacheDefaultHours
	}
	if hours < 0 {
		return 0
	}
	if hours > 24 {
		return 24
	}
	return hours
}

type repositoryEntry struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Version     string `json:"version"`
	Author      string `json:"author"`
	Icon        string `json:"icon"`
	APIVersion  string `json:"apiVersion"`
	Release     bool   `json:"release"`
	Labels      any    `json:"labels"`
	Readme      string `json:"readme"`
	ReleaseTag  string `json:"releaseTag"`
	Asset       string `json:"asset"`
	SHA256      string `json:"sha256"`
}

type repositoryIndex struct {
	SchemaVersion int                        `json:"schemaVersion"`
	Plugins       map[string]repositoryEntry `json:"plugins"`
}

func (s *Server) handleListRepositories(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	rows, err := s.store.ListPluginRepositories(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	output := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		output = append(output, s.repositoryView(row))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"repositories":  output,
		"cacheTTLHours": s.pluginMarketCacheTTL(r.Context()),
	})
}

func (s *Server) handleUpdateMarketSettings(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		CacheTTLHours *int `json:"cacheTTLHours"`
	}
	if err := decodeJSON(r, &input); err != nil || input.CacheTTLHours == nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "市场缓存设置不合法。")
		return
	}
	hours := *input.CacheTTLHours
	if hours < 0 || hours > 24 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "市场缓存有效期必须是 0 到 24 之间的整数小时。")
		return
	}
	if err := s.store.PutSettingValue(r.Context(), pluginMarketCacheHoursKey, hours); err != nil {
		writeAppError(w, err)
		return
	}
	if hours == 0 {
		if err := s.store.ClearPluginRepositoryCaches(r.Context()); err != nil {
			writeAppError(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"cacheTTLHours": hours})
}

func (s *Server) repositoryView(row store.PluginRepository) map[string]any {
	index := repositoryIndex{Plugins: map[string]repositoryEntry{}}
	if row.IndexJSON != nil {
		var parsed repositoryIndex
		if err := json.Unmarshal([]byte(*row.IndexJSON), &parsed); err == nil && parsed.Plugins != nil {
			index = parsed
		}
	}
	return map[string]any{
		"id": row.ID, "owner": row.Owner, "repo": row.Repo, "url": row.URL,
		"label": row.Owner + "/" + row.Repo, "pluginCount": len(index.Plugins),
		"official": isOfficialPluginRepository(row.Owner, row.Repo),
		"plugins":  index.Plugins, "fetchedAt": row.FetchedAt, "failedAt": row.FailedAt, "error": row.FetchError,
	}
}

func (s *Server) repositoryIndexView(row store.PluginRepository, index repositoryIndex, fetchedAt time.Time) map[string]any {
	if index.Plugins == nil {
		index.Plugins = map[string]repositoryEntry{}
	}
	return map[string]any{
		"id": row.ID, "owner": row.Owner, "repo": row.Repo, "url": row.URL,
		"label": row.Owner + "/" + row.Repo, "pluginCount": len(index.Plugins),
		"official": isOfficialPluginRepository(row.Owner, row.Repo),
		"plugins":  index.Plugins, "fetchedAt": fetchedAt, "failedAt": nil, "error": nil,
	}
}

func pluginRepositoryCacheValid(row store.PluginRepository, ttlHours int, now time.Time) bool {
	if ttlHours <= 0 || row.IndexJSON == nil || row.FetchedAt == nil {
		return false
	}
	return now.Sub(*row.FetchedAt) < time.Duration(ttlHours)*time.Hour
}

func (s *Server) handleAddRepository(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		URL string `json:"url"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请输入 GitHub 仓库地址。")
		return
	}
	owner, repo, err := parseGitHubRepository(input.URL)
	if err != nil {
		writeError(w, http.StatusBadRequest, "PLUGIN_REPOSITORY_INVALID", err.Error())
		return
	}
	var count int64
	_ = s.store.DB.WithContext(r.Context()).Model(&store.PluginRepository{}).
		Where("owner = ? AND repo = ?", owner, repo).Count(&count).Error
	if count > 0 {
		writeError(w, http.StatusConflict, "PLUGIN_REPOSITORY_CONFLICT", "这个 GitHub 仓库已经添加。")
		return
	}
	row := &store.PluginRepository{Owner: owner, Repo: repo, URL: "https://github.com/" + owner + "/" + repo}
	if err := s.store.SavePluginRepository(r.Context(), row); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s.repositoryView(*row))
}

func isOfficialPluginRepository(owner, repo string) bool {
	return strings.EqualFold(owner, "zolanx") && strings.EqualFold(repo, "DriveVision-Plugins")
}

func (s *Server) handleFetchRepositoryPlugins(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	row, err := s.repositoryByID(r.Context(), id)
	if err != nil {
		writeAppError(w, err)
		return
	}
	force := boolParam(r, "refresh")
	ttl := s.pluginMarketCacheTTL(r.Context())
	now := time.Now().UTC()
	if !force {
		if pluginRepositoryCacheValid(*row, ttl, now) {
			view := s.repositoryView(*row)
			view["cached"] = true
			view["persisted"] = true
			writeJSON(w, http.StatusOK, view)
			return
		}
		if row.FailedAt != nil && now.Sub(*row.FailedAt) < pluginMarketFailureCooldown {
			message := "获取插件失败。"
			if row.FetchError != nil && strings.TrimSpace(*row.FetchError) != "" {
				message = *row.FetchError
			}
			writeError(w, http.StatusBadGateway, "PLUGIN_REPOSITORY_INVALID", message)
			return
		}
	}
	index, fetchedAt, persisted, err := s.refreshRepositoryIndex(r.Context(), *row)
	if err != nil {
		writeError(w, http.StatusBadGateway, "PLUGIN_REPOSITORY_INVALID", err.Error())
		return
	}
	view := s.repositoryIndexView(*row, index, fetchedAt)
	view["cached"] = false
	view["persisted"] = persisted
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleDeleteRepository(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	if err := s.store.DeletePluginRepository(r.Context(), id); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"removed": true})
}

func (s *Server) handleInstallRepositoryPlugin(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		RepositoryID int64  `json:"repositoryId"`
		PluginID     string `json:"pluginId"`
	}
	if err := decodeJSON(r, &input); err != nil || input.RepositoryID <= 0 || input.PluginID == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	row, err := s.repositoryByID(r.Context(), input.RepositoryID)
	if err != nil {
		writeAppError(w, err)
		return
	}
	ttl := s.pluginMarketCacheTTL(r.Context())
	index := repositoryIndex{Plugins: map[string]repositoryEntry{}}
	switch {
	case pluginRepositoryCacheValid(*row, ttl, time.Now().UTC()):
		if err := json.Unmarshal([]byte(*row.IndexJSON), &index); err != nil {
			writeError(w, http.StatusBadRequest, "PLUGIN_REPOSITORY_INVALID", "仓库索引不可用。")
			return
		}
		if index.Plugins == nil {
			index.Plugins = map[string]repositoryEntry{}
		}
	case ttl > 0:
		fetched, _, _, err := s.refreshRepositoryIndex(r.Context(), *row)
		if err != nil {
			writeError(w, http.StatusBadGateway, "PLUGIN_REPOSITORY_INVALID", "获取插件失败。")
			return
		}
		index = fetched
	default:
		fetched, err := s.downloadRepositoryIndex(r.Context(), row.Owner, row.Repo)
		if err != nil {
			writeError(w, http.StatusBadGateway, "PLUGIN_REPOSITORY_INVALID", "获取插件失败，无法安装。")
			return
		}
		index = fetched
	}
	entry, ok := index.Plugins[input.PluginID]
	if !ok || !entry.Release || entry.ReleaseTag == "" || entry.Asset == "" {
		writeError(w, http.StatusBadRequest, "PLUGIN_REPOSITORY_INVALID", "该插件当前没有发布可安装版本。")
		return
	}
	task := s.createPluginInstallTask(row.ID, input.PluginID, entry.Name)
	run := func(ctx context.Context) {
		s.runPluginRepositoryInstall(ctx, task, *row, input.PluginID, entry)
	}
	if s.Tasks != nil {
		if err := s.Tasks.Go(run); err != nil {
			task.fail("服务正在关闭。")
			writeError(w, http.StatusServiceUnavailable, "SERVICE_STOPPING", "服务正在关闭。")
			return
		}
	} else {
		go run(context.Background())
	}
	writeJSON(w, http.StatusAccepted, task.view())
}

func (s *Server) handleRepositoryIcon(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	path := r.URL.Query().Get("path")
	if path == "" || strings.HasPrefix(path, "/") || strings.Contains(path, "..") {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "缺少图标路径。")
		return
	}
	row, err := s.repositoryByID(r.Context(), id)
	if err != nil {
		writeAppError(w, err)
		return
	}
	segments := strings.Split(path, "/")
	encoded := make([]string, 0, len(segments))
	for _, segment := range segments {
		encoded = append(encoded, url.PathEscape(segment))
	}
	iconURL := fmt.Sprintf("https://raw.githubusercontent.com/%s/%s/HEAD/%s",
		url.PathEscape(row.Owner), url.PathEscape(row.Repo), strings.Join(encoded, "/"))
	body, err := downloadContext(r.Context(), iconURL, 512<<10)
	if err != nil {
		writeError(w, http.StatusBadGateway, "PLUGIN_REPOSITORY_INVALID", "图标下载失败。")
		return
	}
	w.Header().Set("Content-Type", iconContentType(path))
	w.Header().Set("Cache-Control", "private, max-age=600")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = w.Write(body)
}

func (s *Server) repositoryByID(ctx context.Context, id int64) (*store.PluginRepository, error) {
	row, err := s.store.GetPluginRepository(ctx, id)
	if err != nil {
		return nil, domain.NewError("PLUGIN_REPOSITORY_INVALID", "插件仓库不存在。")
	}
	return row, nil
}

func (s *Server) refreshRepositoryIndex(ctx context.Context, row store.PluginRepository) (repositoryIndex, time.Time, bool, error) {
	index, err := s.downloadRepositoryIndex(ctx, row.Owner, row.Repo)
	now := time.Now().UTC()
	persistCtx := context.WithoutCancel(ctx)
	if err != nil {
		message := repositoryFetchErrorMessage(err)
		_ = s.store.SetPluginRepositoryFetchFailure(persistCtx, row.ID, message, now)
		return repositoryIndex{}, now, false, errors.New(message)
	}
	if s.pluginMarketCacheTTL(persistCtx) > 0 {
		normalized, _ := json.Marshal(index)
		if err := s.store.SetPluginRepositoryFetchSuccess(persistCtx, row.ID, string(normalized), now); err != nil {
			return repositoryIndex{}, now, false, err
		}
		return index, now, true, nil
	}
	if err := s.store.SetPluginRepositoryFetchUncached(persistCtx, row.ID, now); err != nil {
		return repositoryIndex{}, now, false, err
	}
	return index, now, false, nil
}

func (s *Server) downloadRepositoryIndex(ctx context.Context, owner, repo string) (repositoryIndex, error) {
	indexURL := fmt.Sprintf("https://raw.githubusercontent.com/%s/%s/HEAD/plugins.json",
		url.PathEscape(owner), url.PathEscape(repo))
	if s.pluginIndexURL != nil {
		indexURL = s.pluginIndexURL(owner, repo)
	}
	body, err := downloadContextWithTimeout(ctx, indexURL, 2<<20, pluginRepositoryIndexTimeout)
	if err != nil {
		return repositoryIndex{}, err
	}
	index := repositoryIndex{}
	if err := json.Unmarshal(body, &index); err != nil || index.SchemaVersion != 1 {
		return repositoryIndex{}, errors.New("plugins.json 不合法")
	}
	if index.Plugins == nil {
		index.Plugins = map[string]repositoryEntry{}
	}
	return index, nil
}

func repositoryFetchErrorMessage(err error) string {
	if errors.Is(err, context.DeadlineExceeded) {
		return "获取插件超时。"
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return "获取插件超时。"
	}
	return err.Error()
}

func parseGitHubRepository(input string) (string, string, error) {
	parsed, err := url.Parse(strings.TrimSpace(input))
	if err != nil || parsed.Scheme != "https" || strings.ToLower(parsed.Hostname()) != "github.com" {
		return "", "", errors.New("只支持公开 GitHub 仓库地址，例如 https://github.com/owner/repo。")
	}
	segments := strings.Split(strings.Trim(parsed.Path, "/"), "/")
	if len(segments) != 2 || segments[0] == "" || segments[1] == "" {
		return "", "", errors.New("只支持公开 GitHub 仓库地址，例如 https://github.com/owner/repo。")
	}
	repo := strings.TrimSuffix(segments[1], ".git")
	return segments[0], repo, nil
}

func (s *Server) handlePluginRouter(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api/plugins/")
	path = strings.Trim(path, "/")
	if path == "" {
		http.NotFound(w, r)
		return
	}
	segments := strings.Split(path, "/")
	id := segments[0]
	if id == "repositories" && len(segments) > 1 {
		switch {
		case len(segments) == 2 && segments[1] == "install" && r.Method == http.MethodPost:
			s.handleInstallRepositoryPlugin(w, r)
		case len(segments) == 2 && r.Method == http.MethodPost:
			r.SetPathValue("id", segments[1])
			s.handleFetchRepositoryPlugins(w, r)
		case len(segments) == 2 && r.Method == http.MethodDelete:
			r.SetPathValue("id", segments[1])
			s.handleDeleteRepository(w, r)
		case len(segments) == 3 && segments[2] == "icon" && r.Method == http.MethodGet:
			r.SetPathValue("id", segments[1])
			s.handleRepositoryIcon(w, r)
		default:
			http.NotFound(w, r)
		}
		return
	}
	r.SetPathValue("id", id)
	if len(segments) == 1 {
		switch r.Method {
		case http.MethodGet:
			s.handleGetPlugin(w, r)
		case http.MethodPatch:
			s.handlePatchPlugin(w, r)
		case http.MethodPut:
			s.handleSavePluginConfig(w, r)
		case http.MethodDelete:
			s.handleDeletePlugin(w, r)
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
		return
	}
	switch segments[1] {
	case "action":
		s.handlePluginAction(w, r)
	case "rpc":
		s.handlePluginRPC(w, r)
	case "export":
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		s.handleExportPluginData(w, r)
	case "import":
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		s.handleImportPluginData(w, r)
	case "purge":
		s.handlePurgePlugin(w, r)
	case "reset":
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		s.handleResetPlugin(w, r)
	case "readme":
		s.handlePluginReadme(w, r)
	case "icon":
		s.handlePluginIcon(w, r)
	case "enable":
		s.handleEnablePlugin(w, r)
	case "disable":
		s.handleDisablePlugin(w, r)
	case "uninstall":
		s.handleUninstallPlugin(w, r)
	case "run":
		s.handleRunPlugin(w, r)
	case "ui":
		if len(segments) >= 3 {
			r.SetPathValue("path", strings.Join(segments[2:], "/"))
		}
		s.handlePluginUI(w, r)
	default:
		http.NotFound(w, r)
	}
}

func downloadContext(ctx context.Context, address string, limit int64) ([]byte, error) {
	return downloadContextWithTimeout(ctx, address, limit, 20*time.Second)
}

func downloadContextWithTimeout(ctx context.Context, address string, limit int64, timeout time.Duration) ([]byte, error) {
	requestCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	request, err := http.NewRequestWithContext(requestCtx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(body)) > limit {
		return nil, errors.New("response too large")
	}
	return body, nil
}
