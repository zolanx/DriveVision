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
)

const taskWasmSource = `package main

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

//go:wasmexport dv_ping
func dvPing() int32 { return 1 }

//go:wasmexport dv_invoke
func dvInvoke(ptr, size uint32) uint64 {
	var input struct {
		Method string         ` + "`json:\"method\"`" + `
		Params map[string]any ` + "`json:\"params\"`" + `
	}
	_ = json.Unmarshal(unsafe.Slice((*byte)(unsafe.Pointer(uintptr(ptr))), int(size)), &input)
	result := map[string]any{"method": input.Method}
	if input.Method == "task.run" {
		trigger, _ := input.Params["trigger"].(string)
		result = map[string]any{"ok": true, "message": "task ran: " + trigger, "trigger": trigger}
	}
	body, _ := json.Marshal(result)
	outPtr := dvAlloc(uint32(len(body)))
	copy(unsafe.Slice((*byte)(unsafe.Pointer(uintptr(outPtr))), len(body)), body)
	return uint64(outPtr)<<32 | uint64(len(body))
}

func main() {}
`

func buildTaskPluginPackage(t *testing.T) []byte {
	t.Helper()
	goBinary, err := exec.LookPath("go")
	if err != nil {
		t.Skip("go toolchain is not available")
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte("module taskwasm\n\ngo 1.24\n"), 0o644); err != nil {
		t.Fatalf("write go.mod: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "main.go"), []byte(taskWasmSource), 0o644); err != nil {
		t.Fatalf("write main.go: %v", err)
	}
	wasmPath := filepath.Join(dir, "plugin.wasm")
	command := exec.Command(goBinary, "build", "-buildmode=c-shared", "-gcflags=all=-d=checkptr=0", "-o", wasmPath, ".")
	command.Dir = dir
	command.Env = append(os.Environ(), "GOOS=wasip1", "GOARCH=wasm")
	if body, err := command.CombinedOutput(); err != nil {
		t.Fatalf("build wasm: %v\n%s", err, body)
	}
	wasm, err := os.ReadFile(wasmPath)
	if err != nil {
		t.Fatalf("read wasm: %v", err)
	}

	buffer := &bytes.Buffer{}
	writer := zip.NewWriter(buffer)
	write := func(name, body string) {
		entry, err := writer.Create(name)
		if err != nil {
			t.Fatalf("zip create %s: %v", name, err)
		}
		if _, err := entry.Write([]byte(body)); err != nil {
			t.Fatalf("zip write %s: %v", name, err)
		}
	}
	write("manifest.json", `{
  "schemaVersion": 1,
  "id": "task-plugin",
  "name": "Task Plugin",
  "description": "Third-party task plugin test.",
  "version": "1.0.0",
  "author": "test",
  "apiVersion": "1.0",
  "runtime": "wasm",
  "activation": "toggle",
  "type": "task",
  "entry": "plugin.wasm",
  "capabilities": ["task"],
  "permissions": {
    "network": [],
    "storage": true,
    "secrets": true,
    "http": false,
    "scheduler": true,
    "notifications": [],
    "metadataSources": [],
    "subscriptions": false,
    "cloudClient": false,
    "metadataProvider": false,
    "notificationChannel": false,
    "services": false,
    "dataActions": false
  },
  "configFields": [
    {"key": "scheduleEnabled", "label": "Enable schedule", "type": "boolean", "defaultValue": true},
    {"key": "cron", "label": "Cron", "type": "text", "defaultValue": "*/30 * * * *"}
  ],
  "ui": {"entry": "ui/index.html", "pages": []},
  "dataRetentionDays": 30
}`)
	wrapped, err := writer.Create("plugin.wasm")
	if err != nil {
		t.Fatalf("zip create wasm: %v", err)
	}
	if _, err := wrapped.Write(wasm); err != nil {
		t.Fatalf("zip write wasm: %v", err)
	}
	write("ui/index.html", "<!doctype html><title>task</title>")
	if err := writer.Close(); err != nil {
		t.Fatalf("zip close: %v", err)
	}
	return buffer.Bytes()
}

func TestThirdPartyTaskPluginManualAndScheduledRun(t *testing.T) {
	manager, _, _ := testManager(t)
	ctx := context.Background()
	body := buildTaskPluginPackage(t)
	if _, err := manager.Install(ctx, bytes.NewReader(body), int64(len(body)), "upload"); err != nil {
		t.Fatalf("install: %v", err)
	}
	if err := manager.SetEnabled(ctx, "task-plugin", true); err != nil {
		t.Fatalf("enable: %v", err)
	}

	manual, err := manager.Run(ctx, "task-plugin")
	if err != nil {
		t.Fatalf("manual run: %v", err)
	}
	if !strings.Contains(manual, "task ran: manual") {
		t.Fatalf("unexpected manual result: %s", manual)
	}

	scheduled, err := manager.RunScheduledTask(ctx, "task-plugin")
	if err != nil {
		t.Fatalf("scheduled run: %v", err)
	}
	if !strings.Contains(scheduled, "task ran: scheduled") {
		t.Fatalf("unexpected scheduled result: %s", scheduled)
	}

	row, err := manager.Get(ctx, "task-plugin")
	if err != nil {
		t.Fatalf("get plugin: %v", err)
	}
	if row.LastRunStatus == nil || *row.LastRunStatus != "success" {
		t.Fatalf("last run status = %v, want success", row.LastRunStatus)
	}

	if _, err := manager.UpdateConfig(ctx, "task-plugin", map[string]any{"scheduleEnabled": false}); err != nil {
		t.Fatalf("disable schedule: %v", err)
	}
	for _, task := range manager.ScheduledTasks(ctx) {
		if task.PluginID == "task-plugin" {
			t.Fatal("plugin with scheduleEnabled=false must not be scheduled")
		}
	}
}

func TestInstallJyingCheckinPackage(t *testing.T) {
	path := os.Getenv("DV_JYING_PACKAGE")
	if path == "" {
		t.Skip("DV_JYING_PACKAGE is not set")
	}
	body, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("plugin package not available: %v", err)
	}
	manager, _, _ := testManager(t)
	ctx := context.Background()
	row, err := manager.Install(ctx, bytes.NewReader(body), int64(len(body)), "upload")
	if err != nil {
		t.Fatalf("install jying-checkin: %v", err)
	}
	if row.PluginID != "jying-checkin" || row.Enabled {
		t.Fatalf("unexpected row: %+v", row)
	}
	manifest, err := manager.Manifest(*row)
	if err != nil {
		t.Fatalf("manifest: %v", err)
	}
	if !manifest.HasCapability("task") {
		t.Fatalf("manifest capabilities = %v, want task", manifest.Capabilities)
	}
	if err := manager.SetEnabled(ctx, "jying-checkin", true); err != nil {
		t.Fatalf("enable: %v", err)
	}
	if _, err := manager.UpdateConfig(ctx, "jying-checkin", map[string]any{"apiKey": "invalid-probe-key"}); err != nil {
		t.Fatalf("config: %v", err)
	}
	if _, err := manager.Run(ctx, "jying-checkin"); err == nil || !strings.Contains(err.Error(), "API Key") {
		t.Fatalf("run with invalid key error = %v, want API Key message", err)
	}
}
