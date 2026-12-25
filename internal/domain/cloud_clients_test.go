package domain

import (
	"context"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

func TestInstalledCloudClientPluginBecomesAvailableForAccounts(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	manifest := `{
  "schemaVersion": 1,
  "id": "third-cloud",
  "name": "第三方网盘",
  "description": "第三方客户端",
  "version": "1.0.0",
  "apiVersion": "1.0",
  "runtime": "wasm",
  "activation": "toggle",
  "type": "cloud-client",
  "entry": "plugin.wasm",
  "permissions": {"cloudClient": true, "cloudFiles": true},
  "cloudClient": {
    "available": true,
    "loginMethods": ["cookie"],
    "credentialTypes": ["cookie"],
    "shareHosts": ["third.example.com"],
    "capabilities": {"shareLink": true, "strm": false},
    "mark": "三",
    "accent": "#123456"
  }
}`
	if err := db.SavePluginInstallation(ctx, &store.PluginInstallation{
		PluginID: "third-cloud", Enabled: true, Config: "{}", Status: "installed",
		InstalledAt: now, Version: "1.0.0", Manifest: manifest, Source: "uploaded",
		CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatalf("save plugin: %v", err)
	}
	t.Cleanup(func() {
		_ = db.DB.Where("plugin_id = ?", "third-cloud").Delete(&store.PluginInstallation{}).Error
		RefreshCloudClientDefinitions(context.Background(), db)
	})

	clients, err := service.ListCloudClients(ctx)
	if err != nil {
		t.Fatalf("list clients: %v", err)
	}
	found := false
	for _, client := range clients {
		if client.ID == "third-cloud" {
			found = client.Name == "第三方网盘" && client.Enabled &&
				client.Capabilities["shareLink"]
		}
	}
	if !found {
		t.Fatalf("third-party cloud client missing from %+v", clients)
	}
	account, err := service.SaveCloudAccount(ctx, "third-cloud", "cookie-value", "cookie", "", nil)
	if err != nil {
		t.Fatalf("save third-party account: %v", err)
	}
	if account.CloudClientName != "第三方网盘" || account.CloudClientID != "third-cloud" {
		t.Fatalf("unexpected account: %+v", account)
	}
	if definition := FindCloudClient("third-cloud"); definition == nil || !definition.FileCapabilities["browse"] {
		t.Fatalf("third-party file capabilities missing: %+v", definition)
	}
}
