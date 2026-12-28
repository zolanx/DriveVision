package plugins

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/zolanx/drivevision/internal/offline"
)

func installOfflineWASM(t *testing.T, m *Manager, variant string) {
	t.Helper()
	wasmPath := filepath.Join(t.TempDir(), "plugin.wasm")
	cmd := exec.Command("go", "build", "-buildmode=c-shared", "-ldflags", "-X main.variant="+variant, "-o", wasmPath, "./testdata/offline")
	cmd.Env = append(os.Environ(), "GOOS=wasip1", "GOARCH=wasm")
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build test client: %v %s", err, output)
	}
	wasm, err := os.ReadFile(wasmPath)
	if err != nil {
		t.Fatal(err)
	}
	descriptor := map[string]any{"available": true, "capabilities": map[string]bool{"shareLink": true, "magnet": true}}
	if variant != "legacy" {
		descriptor["offlineDownload"] = offline.Capabilities{Protocols: []string{"ed2k", "magnet"}, FileSelection: true, Progress: true, Cancel: true, RemoveTask: true}
	}
	manifest, err := json.Marshal(map[string]any{
		"schemaVersion": 1, "id": "test-cloud", "name": "Test Cloud", "version": "1.0.0",
		"apiVersion": "1.0", "runtime": "wasm", "activation": "toggle", "type": "cloud-client", "entry": "plugin.wasm",
		"permissions": map[string]any{"cloudClient": true, "network": []string{"https://cloud.example.com"}},
		"cloudClient": descriptor,
	})
	if err != nil {
		t.Fatal(err)
	}
	data := buildZipPackage(t, map[string]string{"manifest.json": string(manifest), "plugin.wasm": string(wasm)})
	if _, err := m.Install(t.Context(), bytes.NewReader(data), int64(len(data)), "uploaded"); err != nil {
		t.Fatal(err)
	}
}

func TestWASMOfflineCapabilitiesAndDispatch(t *testing.T) {
	ctx := t.Context()
	m, _, _ := testManager(t)
	installOfflineWASM(t, m, "full")
	m.service.CloudOfflineCapabilities = m.CloudOfflineCapabilities
	m.service.CloudOffline = m.CloudOffline
	account, err := m.service.SaveCloudAccount(ctx, "test-cloud", "test-cookie", "cookie", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	caps := account.OfflineDownload
	if len(caps.Protocols) != 2 || !caps.FileSelection || !caps.Progress || !caps.Cancel || !caps.RemoveTask {
		t.Fatalf("full client: %+v", caps)
	}
	for protocol, link := range testOfflineLinks {
		req := offline.Request{Protocol: protocol, URL: link, TargetPath: "/test"}
		resolved, err := m.CloudOffline(ctx, account.ID, "resolve", req)
		if err != nil || len(resolved.Files) != 1 || resolved.Files[0].ID != "2" {
			t.Fatalf("resolve: %+v %v", resolved, err)
		}
		req.FileIDs = []string{"2"}
		created, err := m.CloudOffline(ctx, account.ID, "create", req)
		if err != nil || created.RemoteID != protocol+"-task" {
			t.Fatalf("create: %+v %v", created, err)
		}
		remote := offline.Request{Protocol: protocol, RemoteID: created.RemoteID}
		status, err := m.CloudOffline(ctx, account.ID, "status", remote)
		if err != nil || status.Status != "downloading" || status.Progress == nil || *status.Progress != 0 || status.RemoteID != created.RemoteID {
			t.Fatalf("status: %+v %v", status, err)
		}
		cancelled, err := m.CloudOffline(ctx, account.ID, "cancel", remote)
		if err != nil || cancelled.Status != "cancelled" {
			t.Fatalf("cancel: %+v %v", cancelled, err)
		}
		if _, err := m.CloudOffline(ctx, account.ID, "remove", remote); err != nil {
			t.Fatal(err)
		}
	}
	installOfflineWASM(t, m, "partial")
	caps = m.CloudOfflineCapabilities(ctx, "test-cloud")
	if !caps.Supports("ed2k") || caps.Supports("magnet") || caps.FileSelection || caps.Cancel || caps.RemoveTask {
		t.Fatalf("missing magnet status: %+v", caps)
	}
	if _, err := m.CloudOffline(ctx, account.ID, "create", offline.Request{Protocol: "magnet", URL: testOfflineLinks["magnet"], TargetPath: "/test"}); err == nil {
		t.Fatal("accepted magnet without query")
	}
	installOfflineWASM(t, m, "legacy")
	if caps := m.CloudOfflineCapabilities(ctx, "test-cloud"); len(caps.Protocols) != 0 {
		t.Fatal("legacy client offered offline support")
	}
	if result, err := m.Invoke(ctx, "test-cloud", "cloud.transfer", map[string]any{"accountId": account.ID}); err != nil || string(result) != `{"shared":true}` {
		t.Fatalf("legacy share: %s %v", result, err)
	}
}
