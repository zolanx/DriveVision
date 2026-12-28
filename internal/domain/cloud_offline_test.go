package domain

import (
	"context"
	"testing"

	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
)

func TestOfflineLabelsFollowAvailableClientAndConnectedAccount(t *testing.T) {
	ctx := t.Context()
	service, db, _ := notificationTestService(t)
	if err := db.SavePluginInstallation(ctx, &store.PluginInstallation{
		PluginID: "pan115", Enabled: true, Status: "installed", Source: "builtin", Manifest: "{}", Config: "{}", Version: "1.0.0",
	}); err != nil {
		t.Fatal(err)
	}
	check := func(want bool) {
		t.Helper()
		clients, err := service.ListCloudClients(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, client := range clients {
			if client.ID != "pan115" {
				continue
			}
			caps := client.OfflineDownload
			if caps.Protocols == nil || caps.Supports("magnet") != want || caps.Supports("ed2k") ||
				client.Capabilities["magnet"] != want || client.Capabilities["ed2k"] || !client.Capabilities["shareLink"] {
				t.Fatalf("unexpected client labels: %+v / %+v", caps, client.Capabilities)
			}
			return
		}
		t.Fatal("missing pan115")
	}
	check(false)
	service.CloudOfflineCapabilities = func(context.Context, string) offline.Capabilities {
		return offline.Capabilities{Protocols: []string{"magnet"}, Cancel: true}
	}
	service.CloudOffline = func(context.Context, int64, string, offline.Request) (offline.Result, error) {
		return offline.Result{}, nil
	}
	check(true)
	account, err := service.SaveCloudAccount(ctx, "pan115", "test-cookie", "cookie", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if !account.OfflineDownload.Supports("magnet") || !account.OfflineDownload.Cancel {
		t.Fatalf("missing account labels: %+v", account)
	}
	if err := service.SetCloudClientEnabled(ctx, "pan115", false); err != nil {
		t.Fatal(err)
	}
	check(false)
	accounts, err := service.ListCloudAccounts(ctx)
	if err != nil || len(accounts) != 1 || accounts[0].OfflineDownload.Cancel || len(accounts[0].OfflineDownload.Protocols) != 0 || accounts[0].OfflineDownload.Protocols == nil {
		t.Fatalf("disabled account labels: %+v, %v", accounts, err)
	}
}
