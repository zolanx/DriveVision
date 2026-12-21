package domain

import (
	"context"
	"strconv"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

func seedInspectionCloudPlugin(t *testing.T, db *store.Store, pluginID string, enabled bool) {
	t.Helper()
	now := time.Now().UTC()
	if err := db.SavePluginInstallation(context.Background(), &store.PluginInstallation{
		PluginID: pluginID, Enabled: enabled, Config: "{}", Status: "installed",
		InstalledAt: now, Version: "1.0.0", Manifest: "{}", Source: "builtin",
		CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatalf("save %s plugin: %v", pluginID, err)
	}
}

func seedInspectionCloudAccount(t *testing.T, db *store.Store, clientID, status string) store.CloudAccount {
	t.Helper()
	now := time.Now().UTC()
	account := store.CloudAccount{
		CloudClientID: clientID, DisplayName: clientID + "账号", CredentialType: "cookie",
		CredentialEncrypted: "encrypted", Status: status, CreatedAt: now, UpdatedAt: now,
	}
	if err := db.DB.Create(&account).Error; err != nil {
		t.Fatalf("create %s account: %v", clientID, err)
	}
	return account
}

func TestDefaultInspectionAccountFollowsGlobalDriveOrder(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, db, "pan115", true)
	seedInspectionCloudPlugin(t, db, "quark", true)
	panAccount := seedInspectionCloudAccount(t, db, "pan115", "connected")
	quarkFirst := seedInspectionCloudAccount(t, db, "quark", "connected")
	quarkSecond := seedInspectionCloudAccount(t, db, "quark", "connected")

	if _, err := service.SaveGlobalDriveOrder(ctx,
		[]string{"quark", "pan115"},
		[]string{
			strconv.FormatInt(quarkSecond.ID, 10),
			strconv.FormatInt(panAccount.ID, 10),
			strconv.FormatInt(quarkFirst.ID, 10),
		},
	); err != nil {
		t.Fatalf("save drive order: %v", err)
	}

	account, ok, err := service.DefaultInspectionAccount(ctx)
	if err != nil {
		t.Fatalf("resolve default account: %v", err)
	}
	if !ok {
		t.Fatal("expected a default inspection account")
	}
	if account.ID != quarkSecond.ID {
		t.Fatalf("selected account %d, want %d", account.ID, quarkSecond.ID)
	}
}

func TestDefaultInspectionAccountSkipsUnavailableAccounts(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, db, "uc", true)
	seedInspectionCloudPlugin(t, db, "unknown", true)
	seedInspectionCloudPlugin(t, db, "quark", false)
	seedInspectionCloudPlugin(t, db, "pan115", true)
	seedInspectionCloudAccount(t, db, "uc", "expired")
	seedInspectionCloudAccount(t, db, "unknown", "connected")
	seedInspectionCloudAccount(t, db, "quark", "connected")
	expected := seedInspectionCloudAccount(t, db, "pan115", "connected")

	if _, err := service.SaveGlobalDriveOrder(ctx,
		[]string{"uc", "unknown", "quark", "pan115"},
		[]string{},
	); err != nil {
		t.Fatalf("save drive order: %v", err)
	}

	account, ok, err := service.DefaultInspectionAccount(ctx)
	if err != nil {
		t.Fatalf("resolve default account: %v", err)
	}
	if !ok {
		t.Fatal("expected a compatible default account")
	}
	if account.ID != expected.ID {
		t.Fatalf("selected account %d, want %d", account.ID, expected.ID)
	}
}

func TestResolveInspectionAccountUsesDefaultOnlyWhenTargetIsMissing(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, db, "pan115", true)
	seedInspectionCloudPlugin(t, db, "quark", true)
	valid := seedInspectionCloudAccount(t, db, "pan115", "connected")
	expired := seedInspectionCloudAccount(t, db, "quark", "expired")

	if _, err := service.SaveGlobalDriveOrder(ctx, []string{"pan115", "quark"}, []string{}); err != nil {
		t.Fatalf("save drive order: %v", err)
	}

	account, err := service.resolveInspectionAccount(ctx, store.Subscription{})
	if err != nil {
		t.Fatalf("resolve missing target: %v", err)
	}
	if account.ID != valid.ID {
		t.Fatalf("selected account %d, want default account %d", account.ID, valid.ID)
	}

	_, err = service.resolveInspectionAccount(ctx, store.Subscription{TargetCloudAccountID: &expired.ID})
	appErr := AsAppError(err)
	if appErr == nil || appErr.Code != "NO_COMPATIBLE_CLOUD_ACCOUNT" {
		t.Fatalf("expected incompatible target error, got %v", err)
	}
	if appErr.Message != "指定的网盘账号不可用。" {
		t.Fatalf("unexpected target error message: %q", appErr.Message)
	}
}

func TestResolveInspectionAccountReportsWhenNoDefaultIsAvailable(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	seedInspectionCloudPlugin(t, db, "pan115", true)
	seedInspectionCloudAccount(t, db, "pan115", "expired")

	_, err := service.resolveInspectionAccount(ctx, store.Subscription{})
	appErr := AsAppError(err)
	if appErr == nil || appErr.Code != "NO_COMPATIBLE_CLOUD_ACCOUNT" {
		t.Fatalf("expected no compatible account error, got %v", err)
	}
	if appErr.Message != "没有可用的网盘账号。" {
		t.Fatalf("unexpected no-account error message: %q", appErr.Message)
	}
}
