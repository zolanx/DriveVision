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

const installHandshakeWasmSource = `package main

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

//go:wasmexport dv_invoke
func dvInvoke(ptr, size uint32) uint64 {
	var input struct {
		Method string         ` + "`json:\"method\"`" + `
		Params map[string]any ` + "`json:\"params\"`" + `
	}
	_ = json.Unmarshal(readMemory(ptr, size), &input)
	if input.Method == "plugin.initialize" && "REGISTER_CAPABILITIES" == "true" {
		payload, _ := json.Marshal(map[string]any{
			"method": "capabilities.set",
			"params": map[string]any{"capabilities": []map[string]any{{
				"id": "handshake-plugin.task", "type": "task", "label": "Handshake",
			}}},
		})
		hostPtr := dvAlloc(uint32(len(payload)))
		copy(readMemory(hostPtr, uint32(len(payload))), payload)
		_ = dvHostCall(hostPtr, uint32(len(payload)))
	}
	body, _ := json.Marshal(map[string]any{"ok": true})
	return writeMemory(body)
}

func main() {}
`

func buildInstallHandshakePackageWithID(t *testing.T, pluginID, registeredID string) []byte {
	t.Helper()
	goBinary, err := exec.LookPath("go")
	if err != nil {
		t.Skip("go toolchain is not available")
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte("module handshakewasm\n\ngo 1.24\n"), 0o644); err != nil {
		t.Fatalf("write go.mod: %v", err)
	}
	source := strings.Replace(installHandshakeWasmSource, "handshake-plugin.task", registeredID, 1)
	register := "false"
	if registeredID != "" {
		register = "true"
	}
	source = strings.Replace(source, `"REGISTER_CAPABILITIES" == "true"`, register, 1)
	if err := os.WriteFile(filepath.Join(dir, "main.go"), []byte(source), 0o644); err != nil {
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
  "id": "`+pluginID+`",
  "name": "Handshake Plugin",
  "version": "1.0.0",
  "apiVersion": "1.0",
  "runtime": "wasm",
  "activation": "toggle",
  "type": "task",
  "entry": "plugin.wasm",
  "capabilities": ["task"],
  "permissions": {"network": [], "storage": true, "scheduler": true, "services": true}
}`)
	entry, err := writer.Create("plugin.wasm")
	if err != nil {
		t.Fatalf("zip create wasm: %v", err)
	}
	if _, err := entry.Write(wasm); err != nil {
		t.Fatalf("zip write wasm: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("zip close: %v", err)
	}
	return buffer.Bytes()
}

func buildInstallHandshakePackage(t *testing.T) []byte {
	return buildInstallHandshakePackageWithID(t, "handshake-plugin", "handshake-plugin.task")
}

func TestInstallRunsHandshakeAndReportsStages(t *testing.T) {
	manager, db, _ := testManager(t)
	body := buildInstallHandshakePackage(t)
	stages := make([]string, 0)
	row, err := manager.InstallWithProgress(context.Background(), bytes.NewReader(body), int64(len(body)), "upload", func(stage InstallStage) {
		stages = append(stages, string(stage))
	})
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	if row.PluginID != "handshake-plugin" {
		t.Fatalf("plugin id = %s", row.PluginID)
	}
	if got := strings.Join(stages, ","); got != "validating,installing,initializing" {
		t.Fatalf("stages = %s", got)
	}
	capabilities, err := db.ListPluginCapabilities(context.Background(), "")
	if err != nil {
		t.Fatalf("list capabilities: %v", err)
	}
	found := false
	for _, capability := range capabilities {
		if capability.PluginID == "handshake-plugin" && capability.CapabilityID == "handshake-plugin.task" {
			found = true
		}
	}
	if !found {
		t.Fatalf("registered capabilities = %+v", capabilities)
	}
}

func TestInstallRollsBackWhenHandshakeFails(t *testing.T) {
	manager, db, dataDir := testManager(t)
	broken := buildInstallHandshakePackageWithID(t, "handshake-broken", "")
	_, err := manager.InstallWithProgress(context.Background(), bytes.NewReader(broken), int64(len(broken)), "upload", nil)
	if err == nil || !strings.Contains(err.Error(), "did not register capabilities") {
		t.Fatalf("install error = %v", err)
	}
	if _, err := manager.Get(context.Background(), "handshake-broken"); err == nil {
		t.Fatal("failed install left an installation record")
	}
	if _, err := os.Stat(filepath.Join(dataDir, "plugins", "handshake-broken", "1.0.0")); !os.IsNotExist(err) {
		t.Fatalf("failed install left package files: %v", err)
	}
	capabilities, err := db.ListPluginCapabilitiesByPlugin(context.Background(), "handshake-broken")
	if err != nil {
		t.Fatalf("list capabilities: %v", err)
	}
	if len(capabilities) != 0 {
		t.Fatalf("failed install left capabilities: %+v", capabilities)
	}
}
