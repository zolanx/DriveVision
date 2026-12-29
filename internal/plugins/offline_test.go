package plugins

import (
	"context"
	"testing"

	"github.com/zolanx/drivevision/internal/cloudprovider"
	"github.com/zolanx/drivevision/internal/offline"
)

type testOfflineProvider struct {
	cloudprovider.Provider
	caps offline.Capabilities
}

func (p testOfflineProvider) OfflineCapabilities() offline.Capabilities { return p.caps }

func (p testOfflineProvider) Offline(ctx context.Context, credential, action string, req offline.Request) (offline.Result, error) {
	if credential != "test-cookie" {
		return offline.Result{}, &cloudprovider.Error{Code: "CLOUD_CLIENT_AUTH_EXPIRED"}
	}
	switch action {
	case "create":
		return offline.Result{RemoteID: req.Protocol + "-task", Status: "queued"}, nil
	case "status":
		return offline.Result{RemoteID: req.RemoteID, Status: "downloading"}, nil
	case "resolve":
		return offline.Result{Files: []offline.File{{ID: "1", Name: "video.mkv", Size: 128}}}, nil
	case "cancel":
		return offline.Result{Status: "cancelled"}, nil
	default:
		return offline.Result{}, nil
	}
}

func TestNativeOfflineClient(t *testing.T) {
	ctx := t.Context()
	m, _, _ := testManager(t)
	if err := m.SeedBuiltins(ctx); err != nil {
		t.Fatal(err)
	}
	account, err := m.service.SaveCloudAccount(ctx, "pan115", "test-cookie", "cookie", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	original := m.provider
	provider := testOfflineProvider{Provider: original("pan115"), caps: offline.Capabilities{
		Protocols: []string{"ed2k", "magnet", "unknown", "magnet"}, FileSelection: true, Progress: true, Cancel: true, RemoveTask: true,
	}}
	m.provider = func(id string) cloudprovider.Provider {
		if id == "pan115" {
			return provider
		}
		return original(id)
	}
	caps := m.CloudOfflineCapabilities(ctx, "pan115")
	if len(caps.Protocols) != 2 || !caps.FileSelection || !caps.Progress || !caps.RemoveTask || !caps.Cancel {
		t.Fatalf("full client: %+v", caps)
	}
	for _, protocol := range []string{"ed2k", "magnet"} {
		req := offline.Request{Protocol: protocol, URL: testOfflineLinks[protocol], TargetPath: "/test"}
		resolved, err := m.CloudOffline(ctx, account.ID, "resolve", req)
		if err != nil || len(resolved.Files) != 1 {
			t.Fatalf("resolve %s: %+v %v", protocol, resolved, err)
		}
		req.FileIDs = []string{resolved.Files[0].ID}
		created, err := m.CloudOffline(ctx, account.ID, "create", req)
		if err != nil || created.RemoteID != protocol+"-task" {
			t.Fatalf("create %s: %+v %v", protocol, created, err)
		}
		remote := offline.Request{Protocol: protocol, RemoteID: created.RemoteID}
		for action, want := range map[string]string{"status": "downloading", "cancel": "cancelled", "remove": ""} {
			got, err := m.CloudOffline(ctx, account.ID, action, remote)
			if err != nil || got.Status != want {
				t.Fatalf("%s %s: %+v %v", action, protocol, got, err)
			}
		}
	}
	provider.caps = offline.Capabilities{Protocols: []string{"magnet"}}
	for _, action := range []string{"delete", "cancel", "remove", "resolve"} {
		if _, err := m.CloudOffline(ctx, account.ID, action, offline.Request{Protocol: "magnet", RemoteID: "task", URL: testOfflineLinks["magnet"]}); err == nil {
			t.Errorf("accepted %s", action)
		}
	}
	for _, req := range []offline.Request{
		{Protocol: "ed2k", URL: testOfflineLinks["ed2k"], TargetPath: "/test"},
		{Protocol: "magnet", URL: testOfflineLinks["ed2k"], TargetPath: "/test"},
		{Protocol: "magnet", URL: testOfflineLinks["magnet"], TargetPath: "/../other"},
		{Protocol: "magnet", URL: testOfflineLinks["magnet"], TargetPath: "/test", FileIDs: []string{"1"}},
	} {
		if _, err := m.CloudOffline(ctx, account.ID, "create", req); err == nil {
			t.Error("accepted incompatible request")
		}
	}
	if err := m.SetEnabled(ctx, "pan115", false); err != nil {
		t.Fatal(err)
	}
	if _, err := m.CloudOffline(ctx, account.ID, "status", offline.Request{RemoteID: "task"}); err == nil {
		t.Error("disabled client called")
	}
}

var testOfflineLinks = map[string]string{
	"ed2k":   "ed2k://|file|video.mkv|128|0123456789abcdef0123456789abcdef|/",
	"magnet": "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
}

func TestPreviewOfflineProtocols(t *testing.T) {
	ctx := t.Context()
	m, _, _ := testManager(t)
	if err := m.SeedBuiltins(ctx); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"guangya", "pan123", "quark", "uc"} {
		if len(m.CloudOfflineCapabilities(ctx, id).Protocols) != 0 {
			t.Fatalf("%s enabled before opt-in", id)
		}
		if _, err := m.UpdateConfig(ctx, id, map[string]any{"offlineMagnet": true}); err != nil {
			t.Fatal(err)
		}
		caps := m.CloudOfflineCapabilities(ctx, id)
		if !caps.Supports("magnet") || caps.Supports("ed2k") || !caps.FileSelection || !caps.Progress {
			t.Fatalf("%s: %+v", id, caps)
		}
		if _, err := m.UpdateConfig(ctx, id, map[string]any{"offlineMagnet": false}); err != nil {
			t.Fatal(err)
		}
		if len(m.CloudOfflineCapabilities(ctx, id).Protocols) != 0 || !m.ExistingOfflineCapabilities(ctx, id).Supports("magnet") {
			t.Fatalf("%s existing tasks lost after opting out", id)
		}
	}
	if _, err := m.UpdateConfig(ctx, "guangya", map[string]any{"offlineED2K": true}); err != nil {
		t.Fatal(err)
	}
	if caps := m.CloudOfflineCapabilities(ctx, "guangya"); !caps.Supports("ed2k") || caps.Supports("magnet") {
		t.Fatalf("%+v", caps)
	}
	if len(m.CloudOfflineCapabilities(ctx, "tianyi").Protocols) != 0 {
		t.Fatal("tianyi has no verified native offline implementation")
	}
}
