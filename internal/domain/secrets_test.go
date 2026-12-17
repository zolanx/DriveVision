package domain

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/store"
)

func testSecretStore(t *testing.T) *store.Store {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{DataDir: dir, SQLitePath: filepath.Join(dir, "test.db")}
	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return db
}

func TestMigrateSecretsReEncryptsWithLegacyKey(t *testing.T) {
	ctx := context.Background()
	db := testSecretStore(t)
	legacy := "legacy-key"
	current := "current-key"
	plain := "cookie-value"
	encrypted, err := EncryptSecret(plain, legacy)
	if err != nil {
		t.Fatalf("encrypt: %v", err)
	}
	now := time.Now().UTC()
	if err := db.DB.Create(&store.CloudAccount{
		CloudClientID: "pan115", DisplayName: "115", CredentialEncrypted: encrypted,
		Status: "connected", CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("cloud account: %v", err)
	}
	if err := db.DB.Create(&store.PluginSecret{
		PluginID: "plugin", Key: "secret", ValueEncrypted: encrypted, CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("plugin secret: %v", err)
	}
	if err := db.DB.Create(&store.NotificationChannel{
		Kind: "wecom_robot", Name: "wecom", Enabled: true, ConfigEncrypted: encrypted,
		EventCodes: "[]", CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("channel: %v", err)
	}
	if err := db.PutSettingValue(ctx, "jyingApiKeyEncrypted", encrypted); err != nil {
		t.Fatalf("jying setting: %v", err)
	}

	report, err := MigrateSecrets(ctx, db, current, legacy, nil)
	if err != nil {
		t.Fatalf("migrate secrets: %v", err)
	}
	if report.MigratedCloudAccounts != 1 || report.MigratedPluginSecrets != 1 || report.MigratedChannels != 1 {
		t.Fatalf("unexpected report: %+v", report)
	}

	var account store.CloudAccount
	if err := db.DB.First(&account).Error; err != nil {
		t.Fatalf("read account: %v", err)
	}
	decoded, err := DecryptSecret(account.CredentialEncrypted, current)
	if err != nil || decoded != plain {
		t.Fatalf("decrypt account: %q err=%v", decoded, err)
	}
	var secret store.PluginSecret
	if err := db.DB.First(&secret).Error; err != nil {
		t.Fatalf("read secret: %v", err)
	}
	decoded, err = DecryptSecret(secret.ValueEncrypted, current)
	if err != nil || decoded != plain {
		t.Fatalf("decrypt plugin secret: %q err=%v", decoded, err)
	}
}

func TestMigrateSecretsClearsUnreadableValues(t *testing.T) {
	ctx := context.Background()
	db := testSecretStore(t)
	now := time.Now().UTC()
	if err := db.DB.Create(&store.CloudAccount{
		CloudClientID: "pan115", DisplayName: "115", CredentialEncrypted: "not-encrypted",
		Status: "connected", CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("cloud account: %v", err)
	}
	if err := db.DB.Create(&store.PluginSecret{
		PluginID: "plugin", Key: "secret", ValueEncrypted: "not-encrypted", CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("plugin secret: %v", err)
	}
	if err := db.DB.Create(&store.NotificationChannel{
		Kind: "wecom_robot", Name: "wecom", Enabled: true, ConfigEncrypted: "not-encrypted",
		EventCodes: "[]", CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatalf("channel: %v", err)
	}
	if err := db.PutSettingValue(ctx, "jyingApiKeyEncrypted", "not-encrypted"); err != nil {
		t.Fatalf("jying setting: %v", err)
	}

	report, err := MigrateSecrets(ctx, db, "current-key", "", nil)
	if err != nil {
		t.Fatalf("migrate secrets: %v", err)
	}
	if report.ClearedCloudAccounts != 1 || report.ClearedPluginSecrets != 1 || report.ClearedChannels != 1 || !report.ClearedJyingKey {
		t.Fatalf("unexpected report: %+v", report)
	}
	var account store.CloudAccount
	if err := db.DB.First(&account).Error; err != nil {
		t.Fatalf("read account: %v", err)
	}
	if account.CredentialEncrypted != "" || account.Status != "expired" {
		t.Fatalf("unexpected account: %+v", account)
	}
	var secrets int64
	if err := db.DB.Model(&store.PluginSecret{}).Count(&secrets).Error; err != nil {
		t.Fatalf("count secrets: %v", err)
	}
	if secrets != 0 {
		t.Fatalf("plugin secrets = %d", secrets)
	}
	var channel store.NotificationChannel
	if err := db.DB.First(&channel).Error; err != nil {
		t.Fatalf("read channel: %v", err)
	}
	if channel.ConfigEncrypted != "" || channel.Enabled {
		t.Fatalf("unexpected channel: %+v", channel)
	}
}
