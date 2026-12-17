package domain

import (
	"context"
	"encoding/json"
	"log/slog"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

type SecretMigrationReport struct {
	MigratedCloudAccounts int
	ClearedCloudAccounts  int
	MigratedCandidates    int
	ClearedCandidates     int
	MigratedPluginSecrets int
	ClearedPluginSecrets  int
	MigratedChannels      int
	ClearedChannels       int
	ClearedJyingKey       bool
}

func (r SecretMigrationReport) Empty() bool {
	return r.MigratedCloudAccounts == 0 && r.ClearedCloudAccounts == 0 &&
		r.MigratedCandidates == 0 && r.ClearedCandidates == 0 &&
		r.MigratedPluginSecrets == 0 && r.ClearedPluginSecrets == 0 &&
		r.MigratedChannels == 0 && r.ClearedChannels == 0 && !r.ClearedJyingKey
}

func (r SecretMigrationReport) Log(logger *slog.Logger) {
	if logger == nil || r.Empty() {
		return
	}
	logger.Warn("secret migration completed",
		"migratedCloudAccounts", r.MigratedCloudAccounts,
		"clearedCloudAccounts", r.ClearedCloudAccounts,
		"migratedCandidates", r.MigratedCandidates,
		"clearedCandidates", r.ClearedCandidates,
		"migratedPluginSecrets", r.MigratedPluginSecrets,
		"clearedPluginSecrets", r.ClearedPluginSecrets,
		"migratedChannels", r.MigratedChannels,
		"clearedChannels", r.ClearedChannels,
		"clearedJyingKey", r.ClearedJyingKey,
	)
}

// MigrateSecrets re-encrypts readable secrets with the current key and clears
// values that cannot be decrypted with either the current or legacy key.
func MigrateSecrets(ctx context.Context, db *store.Store, currentKey, legacyKey string, logger *slog.Logger) (SecretMigrationReport, error) {
	report := SecretMigrationReport{}
	now := time.Now().UTC()

	var accounts []store.CloudAccount
	if err := db.DB.WithContext(ctx).Where("credential_encrypted <> ''").Find(&accounts).Error; err != nil {
		return report, err
	}
	for _, account := range accounts {
		payload, action, err := migrateSecret(account.CredentialEncrypted, currentKey, legacyKey)
		if err != nil {
			return report, err
		}
		switch action {
		case "migrated":
			if err := db.DB.WithContext(ctx).Model(&store.CloudAccount{}).Where("id = ?", account.ID).
				Updates(map[string]any{"credential_encrypted": payload, "updated_at": now}).Error; err != nil {
				return report, err
			}
			report.MigratedCloudAccounts++
		case "cleared":
			if err := db.DB.WithContext(ctx).Model(&store.CloudAccount{}).Where("id = ?", account.ID).
				Updates(map[string]any{"credential_encrypted": "", "status": "expired", "updated_at": now}).Error; err != nil {
				return report, err
			}
			report.ClearedCloudAccounts++
		}
	}

	var candidates []store.Candidate
	if err := db.DB.WithContext(ctx).Where("share_url_encrypted <> ''").Find(&candidates).Error; err != nil {
		return report, err
	}
	for _, candidate := range candidates {
		sharePayload, shareAction, err := migrateSecret(candidate.ShareURLEncrypted, currentKey, legacyKey)
		if err != nil {
			return report, err
		}
		accessPayload := ""
		accessAction := "empty"
		if candidate.AccessCodeEncrypted != nil && *candidate.AccessCodeEncrypted != "" {
			accessPayload, accessAction, err = migrateSecret(*candidate.AccessCodeEncrypted, currentKey, legacyKey)
			if err != nil {
				return report, err
			}
		}
		if shareAction == "cleared" || accessAction == "cleared" {
			if err := db.DB.WithContext(ctx).Model(&store.Candidate{}).Where("id = ?", candidate.ID).
				Updates(map[string]any{"share_url_encrypted": "", "access_code_encrypted": nil, "updated_at": now}).Error; err != nil {
				return report, err
			}
			report.ClearedCandidates++
			continue
		}
		if shareAction == "migrated" || accessAction == "migrated" {
			updates := map[string]any{"updated_at": now}
			if shareAction == "migrated" {
				updates["share_url_encrypted"] = sharePayload
			}
			if accessAction == "migrated" {
				updates["access_code_encrypted"] = accessPayload
			}
			if err := db.DB.WithContext(ctx).Model(&store.Candidate{}).Where("id = ?", candidate.ID).
				Updates(updates).Error; err != nil {
				return report, err
			}
			report.MigratedCandidates++
		}
	}

	var pluginSecrets []store.PluginSecret
	if err := db.DB.WithContext(ctx).Where("value_encrypted <> ''").Find(&pluginSecrets).Error; err != nil {
		return report, err
	}
	for _, secret := range pluginSecrets {
		payload, action, err := migrateSecret(secret.ValueEncrypted, currentKey, legacyKey)
		if err != nil {
			return report, err
		}
		switch action {
		case "migrated":
			if err := db.DB.WithContext(ctx).Model(&store.PluginSecret{}).
				Where("plugin_id = ? AND key = ?", secret.PluginID, secret.Key).
				Updates(map[string]any{"value_encrypted": payload, "updated_at": now}).Error; err != nil {
				return report, err
			}
			report.MigratedPluginSecrets++
		case "cleared":
			if err := db.DB.WithContext(ctx).
				Where("plugin_id = ? AND key = ?", secret.PluginID, secret.Key).
				Delete(&store.PluginSecret{}).Error; err != nil {
				return report, err
			}
			report.ClearedPluginSecrets++
		}
	}

	var channels []store.NotificationChannel
	if err := db.DB.WithContext(ctx).Where("config_encrypted <> ''").Find(&channels).Error; err != nil {
		return report, err
	}
	for _, channel := range channels {
		payload, action, err := migrateSecret(channel.ConfigEncrypted, currentKey, legacyKey)
		if err != nil {
			return report, err
		}
		switch action {
		case "migrated":
			if err := db.DB.WithContext(ctx).Model(&store.NotificationChannel{}).Where("id = ?", channel.ID).
				Updates(map[string]any{"config_encrypted": payload, "updated_at": now}).Error; err != nil {
				return report, err
			}
			report.MigratedChannels++
		case "cleared":
			if err := db.DB.WithContext(ctx).Model(&store.NotificationChannel{}).Where("id = ?", channel.ID).
				Updates(map[string]any{"config_encrypted": "", "enabled": false, "updated_at": now}).Error; err != nil {
				return report, err
			}
			report.ClearedChannels++
		}
	}

	raw, err := db.GetSetting(ctx, "jyingApiKeyEncrypted")
	if err == nil {
		var payload string
		if json.Unmarshal([]byte(raw), &payload) == nil && payload != "" {
			updated, action, err := migrateSecret(payload, currentKey, legacyKey)
			if err != nil {
				return report, err
			}
			switch action {
			case "migrated":
				if err := db.PutSettingValue(ctx, "jyingApiKeyEncrypted", updated); err != nil {
					return report, err
				}
			case "cleared":
				if err := db.PutSettingValue(ctx, "jyingApiKeyEncrypted", ""); err != nil {
					return report, err
				}
				report.ClearedJyingKey = true
			}
		}
	}

	report.Log(logger)
	return report, nil
}

func migrateSecret(payload, currentKey, legacyKey string) (string, string, error) {
	if payload == "" {
		return "", "empty", nil
	}
	if _, err := DecryptSecret(payload, currentKey); err == nil {
		return payload, "ok", nil
	}
	if legacyKey != "" {
		if plain, err := DecryptSecret(payload, legacyKey); err == nil {
			encrypted, err := EncryptSecret(plain, currentKey)
			if err != nil {
				return "", "", err
			}
			return encrypted, "migrated", nil
		}
	}
	return "", "cleared", nil
}
