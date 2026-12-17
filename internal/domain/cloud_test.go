package domain

import (
	"context"
	"testing"

	"github.com/zolanx/drivevision/internal/store"
)

func TestListCloudClientsSeparatesAvailableAndEnabled(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	for _, id := range []string{"pan115", "quark", "uc", "guangya", "tianyi", "pan123"} {
		row := &store.PluginInstallation{
			PluginID: id, Enabled: id != "pan123", Config: "{}", Status: "installed",
			Version: "1.0.0", Manifest: `{}`, Source: "builtin",
		}
		if err := db.SavePluginInstallation(ctx, row); err != nil {
			t.Fatalf("seed %s: %v", id, err)
		}
	}
	clients, err := service.ListCloudClients(ctx)
	if err != nil {
		t.Fatalf("list clients: %v", err)
	}
	for _, client := range clients {
		if !client.Available {
			t.Fatalf("client %s should be available", client.ID)
		}
		if client.ID == "pan123" && client.Enabled {
			t.Fatal("pan123 should be disabled")
		}
		if client.ID == "pan115" && !client.Enabled {
			t.Fatal("pan115 should be enabled")
		}
	}
}

func TestSaveCloudAccountLoginRejectsMismatchBeforeReconnect(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	original := "account-12345"
	row := store.CloudAccount{
		CloudClientID: "pan115", DisplayName: "旧账号", CredentialType: "cookie",
		CredentialEncrypted: "old", Status: "expired", ExternalAccountID: &original,
	}
	if err := db.DB.Create(&row).Error; err != nil {
		t.Fatalf("create account: %v", err)
	}
	_, err := service.SaveCloudAccountLogin(ctx, "pan115", "new-cookie", "cookie", "", &row.ID, "account-99999", nil, nil)
	if err == nil {
		t.Fatal("expected account mismatch")
	}
	var stored store.CloudAccount
	if err := db.DB.First(&stored, row.ID).Error; err != nil {
		t.Fatalf("reload account: %v", err)
	}
	if stored.CredentialEncrypted != "old" || stored.Status != "expired" {
		t.Fatalf("account changed before validation: %+v", stored)
	}
}

func TestSaveCloudAccountLoginReconnectAndMaskAccountID(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	original := "user@example.com"
	row := store.CloudAccount{
		CloudClientID: "pan115", DisplayName: "旧账号", CredentialType: "cookie",
		CredentialEncrypted: "old", Status: "expired", ExternalAccountID: &original,
	}
	if err := db.DB.Create(&row).Error; err != nil {
		t.Fatalf("create account: %v", err)
	}
	view, err := service.SaveCloudAccountLogin(ctx, "pan115", "new-cookie", "cookie", "", &row.ID, original, nil, nil)
	if err != nil {
		t.Fatalf("reconnect: %v", err)
	}
	if view.Status != "connected" || view.MaskedAccountID != "u***@example.com" {
		t.Fatalf("unexpected reconnect view: %+v", view)
	}
}
