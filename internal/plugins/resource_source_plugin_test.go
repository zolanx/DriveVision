package plugins

import (
	"archive/zip"
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zolanx/drivevision/internal/domain"
)

const resourceSourcePluginWasmSource = `package main

import (
	"encoding/json"
	"unsafe"
)

var allocations = map[uint32][]byte{}

//go:wasmexport dv_alloc
func dvAlloc(size uint32) uint32 {
	if size == 0 {
		size = 1
	}
	buffer := make([]byte, size)
	ptr := uint32(uintptr(unsafe.Pointer(&buffer[0])))
	allocations[ptr] = buffer
	return ptr
}

//go:wasmexport dv_free
func dvFree(ptr uint32) { delete(allocations, ptr) }

//go:wasmimport env dv_host_call
func dvHostCall(ptr, size uint32) uint64

func readMemory(ptr, size uint32) []byte {
	if size == 0 {
		return nil
	}
	return unsafe.Slice((*byte)(unsafe.Pointer(uintptr(ptr))), int(size))
}

func writeMemory(body []byte) uint64 {
	ptr := dvAlloc(uint32(len(body)))
	copy(readMemory(ptr, uint32(len(body))), body)
	return uint64(ptr)<<32 | uint64(len(body))
}

func hostCall(method string, params any) json.RawMessage {
	payload, _ := json.Marshal(map[string]any{"method": method, "params": params})
	ptr := dvAlloc(uint32(len(payload)))
	copy(readMemory(ptr, uint32(len(payload))), payload)
	packed := dvHostCall(ptr, uint32(len(payload)))
	if packed == 0 {
		return nil
	}
	var response struct {
		OK     bool            ` + "`json:\"ok\"`" + `
		Result json.RawMessage ` + "`json:\"result\"`" + `
	}
	if json.Unmarshal(readMemory(uint32(packed>>32), uint32(packed)), &response) != nil || !response.OK {
		return nil
	}
	return response.Result
}

func hostSecret(key string) string {
	var payload struct {
		Value string ` + "`json:\"value\"`" + `
	}
	_ = json.Unmarshal(hostCall("secrets.get", map[string]any{"key": key}), &payload)
	return payload.Value
}

func hostConfig() map[string]any {
	var payload map[string]any
	_ = json.Unmarshal(hostCall("config.get", map[string]any{}), &payload)
	return payload
}

//go:wasmexport dv_invoke
func dvInvoke(ptr, size uint32) uint64 {
	var input struct {
		Method string         ` + "`json:\"method\"`" + `
		Params map[string]any ` + "`json:\"params\"`" + `
	}
	_ = json.Unmarshal(readMemory(ptr, size), &input)
	var response any
	switch input.Method {
	case "plugin.initialize":
		_ = hostCall("capabilities.set", map[string]any{
			"capabilities": []map[string]any{{
				"id": "third-source.resource", "type": "resource-source", "label": "Third Source",
			}},
		})
		response = map[string]any{"ok": true}
	case "resource.search":
		query, _ := input.Params["query"].(string)
		response = map[string]any{
			"candidates": []map[string]any{{
				"cloudClientId": "quark",
				"shareUrl":      "https://pan.quark.cn/s/third-source",
				"title":         query + " 4K",
				"size":          "12 GiB",
				"episodeRange":  "S01E01-E08",
				"raw":           map[string]any{"plugin": "third"},
			}},
		}
	case "resource.test":
		secret := hostSecret("apiKey")
		config := hostConfig()
		writeBlocked := hostCall("secrets.set", map[string]any{"key": "persisted", "value": "should-not-save"}) == nil
		message := "缺少密钥"
		if secret != "" {
			message = "连接成功"
		}
		response = map[string]any{
			"ok":      secret != "",
			"message": message,
			"details": map[string]any{"baseUrl": config["baseUrl"], "apiKey": secret, "writeBlocked": writeBlocked},
		}
	default:
		response = map[string]any{"ok": true}
	}
	body, _ := json.Marshal(response)
	return writeMemory(body)
}

func main() {}
`

func TestThirdPartyResourceSourceLifecycle(t *testing.T) {
	manager, db, _ := testManager(t)
	ctx := context.Background()
	body := buildResourceSourcePackage(t)
	row, err := manager.Install(ctx, bytes.NewReader(body), int64(len(body)), "upload")
	if err != nil {
		t.Fatalf("install third-party resource source: %v", err)
	}
	if row.PluginID != "third-source" || !row.Enabled {
		t.Fatalf("installed row = %+v", row)
	}
	manifest, err := manager.Manifest(*row)
	if err != nil {
		t.Fatalf("manifest: %v", err)
	}
	if manifest.Type != "resource-source" || !manifest.Permissions.ResourceSource || !manifest.HasCapability("resource-source") {
		t.Fatalf("unexpected manifest: %+v", manifest)
	}
	if manager.Configured(*row, manifest) {
		t.Fatal("third-party resource source should be unconfigured without its required key")
	}
	capabilities, err := db.ListPluginCapabilitiesByPlugin(ctx, "third-source")
	if err != nil {
		t.Fatalf("list capabilities: %v", err)
	}
	if len(capabilities) != 1 || capabilities[0].CapabilityID != "third-source.resource" || capabilities[0].Type != "resource-source" {
		t.Fatalf("registered capabilities = %+v", capabilities)
	}

	row, err = manager.UpdateConfigWithClear(ctx, "third-source", map[string]any{
		"baseUrl": "https://saved.example",
		"apiKey":  "saved-key",
	}, nil)
	if err != nil {
		t.Fatalf("configure third-party resource source: %v", err)
	}
	if !manager.Configured(*row, manifest) {
		t.Fatal("third-party resource source should be configured after saving its key")
	}
	response, err := manager.SearchResources(ctx, domain.ResourceSearchRequest{
		Query: "示例", CloudClientIDs: []string{"quark"}, MediaType: "tv",
	})
	if err != nil {
		t.Fatalf("search third-party resource source: %v", err)
	}
	if response.AvailableSources != 1 || len(response.Candidates) != 1 {
		t.Fatalf("unexpected search response: %+v", response)
	}
	candidate := response.Candidates[0]
	if candidate.Source != "third-source.resource" || candidate.CloudClientID != "quark" ||
		!strings.Contains(candidate.ShareURL, "/s/third-source") || !strings.Contains(candidate.Title, "示例") {
		t.Fatalf("unexpected third-party candidate: %+v", candidate)
	}

	result, err := manager.TestResource(ctx, "third-source", map[string]any{
		"config":  map[string]any{"baseUrl": "https://draft.example"},
		"secrets": map[string]string{"apiKey": "draft-key"},
	})
	if err != nil {
		t.Fatalf("test third-party resource source: %v", err)
	}
	details, _ := result.Details.(map[string]any)
	if !result.OK || details["baseUrl"] != "https://draft.example" || details["apiKey"] != "draft-key" {
		t.Fatalf("unexpected third-party test result: %+v", result)
	}
	if details["writeBlocked"] != true {
		t.Fatalf("resource.test was allowed to write plugin data: %+v", result)
	}
	if _, err := manager.store.GetPluginSecret(ctx, "third-source", "persisted"); err == nil {
		t.Fatal("resource.test persisted a secret")
	}
	row, _ = manager.Get(ctx, "third-source")
	values, _ := manager.ConfigView(*row, manifest)["values"].(map[string]any)
	if values["baseUrl"] != "https://saved.example" {
		t.Fatalf("draft config was persisted: %#v", values["baseUrl"])
	}
	encrypted, err := manager.store.GetPluginSecret(ctx, "third-source", "apiKey")
	if err != nil {
		t.Fatalf("read third-party secret: %v", err)
	}
	plain, err := domain.DecryptSecret(encrypted, manager.encryptionKey)
	if err != nil || plain != "saved-key" {
		t.Fatalf("draft secret was persisted: plain=%q err=%v", plain, err)
	}

	if err := manager.SetEnabled(ctx, "third-source", false); err != nil {
		t.Fatalf("disable third-party resource source: %v", err)
	}
	response, err = manager.SearchResources(ctx, domain.ResourceSearchRequest{
		Query: "示例", CloudClientIDs: []string{"quark"}, MediaType: "tv",
	})
	if err != nil {
		t.Fatalf("search disabled third-party resource source: %v", err)
	}
	if response.AvailableSources != 0 || len(response.Reports) != 1 || response.Reports[0].Status != "skipped" {
		t.Fatalf("disabled third-party search response: %+v", response)
	}
	if err := manager.SetEnabled(ctx, "third-source", true); err != nil {
		t.Fatalf("re-enable third-party resource source: %v", err)
	}
	if err := manager.Uninstall(ctx, "third-source", false); err != nil {
		t.Fatalf("uninstall third-party resource source: %v", err)
	}
	capabilities, err = db.ListPluginCapabilitiesByPlugin(ctx, "third-source")
	if err != nil {
		t.Fatalf("list capabilities after uninstall: %v", err)
	}
	if len(capabilities) != 0 {
		t.Fatalf("uninstall left capabilities: %+v", capabilities)
	}
	response, err = manager.SearchResources(ctx, domain.ResourceSearchRequest{Query: "示例"})
	if err != nil {
		t.Fatalf("search after uninstall: %v", err)
	}
	if response.AvailableSources != 0 || len(response.Reports) != 0 {
		t.Fatalf("uninstalled resource source is still discoverable: %+v", response)
	}
}

func buildResourceSourcePackage(t *testing.T) []byte {
	t.Helper()
	goBinary, err := exec.LookPath("go")
	if err != nil {
		t.Skip("go toolchain is not available")
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte("module resourcesourcewasm\n\ngo 1.24\n"), 0o644); err != nil {
		t.Fatalf("write go.mod: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "main.go"), []byte(resourceSourcePluginWasmSource), 0o644); err != nil {
		t.Fatalf("write main.go: %v", err)
	}
	wasmPath := filepath.Join(dir, "plugin.wasm")
	command := exec.Command(goBinary, "build", "-buildmode=c-shared", "-gcflags=all=-d=checkptr=0", "-o", wasmPath, ".")
	command.Dir = dir
	command.Env = append(os.Environ(), "GOOS=wasip1", "GOARCH=wasm")
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("build wasm: %v\n%s", err, output)
	}
	wasm, err := os.ReadFile(wasmPath)
	if err != nil {
		t.Fatalf("read wasm: %v", err)
	}

	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	write := func(name string, body []byte) {
		entry, err := writer.Create(name)
		if err != nil {
			t.Fatalf("zip create %s: %v", name, err)
		}
		if _, err := entry.Write(body); err != nil {
			t.Fatalf("zip write %s: %v", name, err)
		}
	}
	write("manifest.json", []byte(`{
  "schemaVersion": 1,
  "id": "third-source",
  "name": "Third Source",
  "version": "1.0.0",
  "apiVersion": "1.0",
  "runtime": "wasm",
  "activation": "toggle",
  "type": "resource-source",
  "entry": "plugin.wasm",
  "capabilities": ["resource-source"],
  "permissions": {
    "network": ["https://example.com"],
    "storage": true,
    "secrets": true,
    "http": true,
    "services": true,
    "resourceSource": true
  },
  "configFields": [
    {"key": "baseUrl", "label": "Base URL", "type": "url", "required": true, "defaultValue": "https://default.example"},
    {"key": "apiKey", "label": "API Key", "type": "pass`+`word", "secret": true, "required": true}
  ],
  "reset": true
}`))
	write("plugin.wasm", wasm)
	if err := writer.Close(); err != nil {
		t.Fatalf("zip close: %v", err)
	}
	return buffer.Bytes()
}
