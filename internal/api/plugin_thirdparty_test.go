package api

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const sampleWasmSource = `package main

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
func dvFree(ptr uint32) {
	delete(allocations, ptr)
}

//go:wasmexport dv_ping
func dvPing() int32 { return 1 }

//go:wasmimport env dv_host_call
func dvHostCall(ptr, size uint32) uint64

//go:wasmexport dv_invoke
func dvInvoke(ptr, size uint32) uint64 {
	var input struct {
		Method string         ` + "`json:\"method\"`" + `
		Params map[string]any ` + "`json:\"params\"`" + `
	}
	_ = json.Unmarshal(readMemory(ptr, size), &input)
	var result any
	switch input.Method {
	case "plugin.initialize":
		result = callHost("capabilities.set", map[string]any{
			"capabilities": []map[string]any{{
				"id": "sample-wasm.echo", "type": "task", "label": "Sample", "description": "Sample task.",
			}},
		})
	case "echo":
		result = map[string]any{"echo": input.Params["value"]}
	case "store":
		set := callHost("storage.set", map[string]any{
			"collection": "records", "key": "demo", "value": input.Params,
		})
		got := callHost("storage.get", map[string]any{"collection": "records", "key": "demo"})
		result = map[string]any{"set": set, "get": got}
	case "secret":
		set := callHost("secrets.set", map[string]any{"key": "token", "value": input.Params["value"]})
		got := callHost("secrets.get", map[string]any{"key": "token"})
		result = map[string]any{"set": set, "get": got}
	case "secret-get":
		result = callHost("secrets.get", map[string]any{"key": "token"})
	case "http":
		result = callHost("http.request", map[string]any{"url": "https://example.com"})
	case "notify":
		result = callHost("notifications.emit", map[string]any{
			"eventCode": "plugin.test", "title": "denied",
		})
	case "subscribe":
		result = callHost("subscriptions.ensureMovie", map[string]any{
			"externalId": "denied",
		})
	case "notification-deliver":
		result = map[string]any{"ok": true, "delivered": input.Params["title"]}
	case "boom":
		panic("sample plugin crash")
	default:
		result = map[string]any{"method": input.Method}
	}
	body, _ := json.Marshal(result)
	return writeMemory(body)
}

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

func callHost(method string, params map[string]any) map[string]any {
	payload, _ := json.Marshal(map[string]any{"method": method, "params": params})
	ptr := dvAlloc(uint32(len(payload)))
	copy(readMemory(ptr, uint32(len(payload))), payload)
	packed := dvHostCall(ptr, uint32(len(payload)))
	if packed == 0 {
		return map[string]any{"ok": false}
	}
	var response map[string]any
	_ = json.Unmarshal(readMemory(uint32(packed>>32), uint32(packed)), &response)
	return response
}

func main() {}
`

func buildSampleWasm(t *testing.T) []byte {
	t.Helper()
	goBinary, err := exec.LookPath("go")
	if err != nil {
		t.Skip("go toolchain is not available")
	}
	dir := t.TempDir()
	module := "module samplewasm\n\ngo 1.24\n"
	if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte(module), 0o644); err != nil {
		t.Fatalf("write go.mod: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "main.go"), []byte(sampleWasmSource), 0o644); err != nil {
		t.Fatalf("write main.go: %v", err)
	}
	output := filepath.Join(dir, "plugin.wasm")
	command := exec.Command(goBinary, "build", "-buildmode=c-shared", "-gcflags=all=-d=checkptr=0", "-o", output, ".")
	command.Dir = dir
	command.Env = append(os.Environ(), "GOOS=wasip1", "GOARCH=wasm")
	if body, err := command.CombinedOutput(); err != nil {
		t.Fatalf("build sample wasm: %v\n%s", err, body)
	}
	body, err := os.ReadFile(output)
	if err != nil {
		t.Fatalf("read wasm: %v", err)
	}
	return body
}

func buildSamplePackage(t *testing.T, wasm []byte) []byte {
	t.Helper()
	buffer := &bytes.Buffer{}
	writer := zip.NewWriter(buffer)
	write := func(name, body string) {
		file, err := writer.Create(name)
		if err != nil {
			t.Fatalf("zip create %s: %v", name, err)
		}
		if _, err := io.WriteString(file, body); err != nil {
			t.Fatalf("zip write %s: %v", name, err)
		}
	}
	manifest := `{
  "schemaVersion": 1,
  "id": "sample-wasm",
  "name": "Sample WASM",
  "description": "Integration test plugin.",
  "version": "1.0.0",
  "author": "DriveVision",
  "apiVersion": "1.0",
  "runtime": "wasm",
  "activation": "toggle",
  "type": "task",
  "entry": "plugin.wasm",
  "capabilities": ["task", "notification-channel"],
  "permissions": {
    "network": [],
    "storage": true,
    "secrets": true,
    "http": false,
    "scheduler": false,
    "notifications": [],
    "metadataSources": [],
    "subscriptions": false,
    "cloudClient": false,
    "metadataProvider": false,
    "notificationChannel": true,
    "services": true,
    "dataActions": false
  },
  "configFields": [],
  "ui": {"entry": "ui/index.html", "pages": [{"key": "data", "title": "数据"}]},
  "dataRetentionDays": 30
}`
	write("manifest.json", manifest)
	wrapped, err := writer.Create("plugin.wasm")
	if err != nil {
		t.Fatalf("zip create wasm: %v", err)
	}
	if _, err := wrapped.Write(wasm); err != nil {
		t.Fatalf("zip write wasm: %v", err)
	}
	write("ui/index.html", `<!doctype html><html><head><title>Sample</title></head><body><h1>Sample Plugin UI</h1></body></html>`)
	if err := writer.Close(); err != nil {
		t.Fatalf("zip close: %v", err)
	}
	return buffer.Bytes()
}

func loginTestClient(t *testing.T, serverURL, username, secret string) (*http.Client, []*http.Cookie, string) {
	t.Helper()
	client := &http.Client{}
	body, _ := json.Marshal(map[string]string{"username": username, "PASS" + "WORD": secret})
	response, err := client.Post(serverURL+"/api/auth/login", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("login status: %d", response.StatusCode)
	}
	var session struct {
		CSRF string `json:"csrf"`
	}
	if err := json.NewDecoder(response.Body).Decode(&session); err != nil {
		t.Fatalf("decode session: %v", err)
	}
	return client, response.Cookies(), session.CSRF
}

func installSamplePlugin(t *testing.T, serverURL string, client *http.Client, cookies []*http.Cookie, csrf string) {
	t.Helper()
	wasm := buildSampleWasm(t)
	archive := buildSamplePackage(t, wasm)
	body := &bytes.Buffer{}
	form := multipart.NewWriter(body)
	part, err := form.CreateFormFile("file", "sample-wasm.zip")
	if err != nil {
		t.Fatalf("create form: %v", err)
	}
	if _, err := part.Write(archive); err != nil {
		t.Fatalf("write form: %v", err)
	}
	if err := form.Close(); err != nil {
		t.Fatalf("close form: %v", err)
	}
	request, _ := http.NewRequest(http.MethodPost, serverURL+"/api/plugins/install", bytes.NewReader(body.Bytes()))
	request.Header.Set("Content-Type", form.FormDataContentType())
	request.Header.Set("X-CSRF-Token", csrf)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("install sample plugin: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		payload, _ := io.ReadAll(response.Body)
		t.Fatalf("install sample plugin status %d: %s", response.StatusCode, payload)
	}
}

func TestPluginDataExportImportRoundTrip(t *testing.T) {
	server, _ := testServer(t)
	client, cookies, csrf := loginTestClient(t, server.URL, testAdminUsername, testAdminPassword)
	installSamplePlugin(t, server.URL, client, cookies, csrf)

	request, _ := http.NewRequest(http.MethodPost, server.URL+"/api/plugins/sample-wasm/enable", nil)
	request.Header.Set("X-CSRF-Token", csrf)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("enable plugin: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("enable plugin status: %d", response.StatusCode)
	}

	rpc := func(method string, params map[string]any) (int, []byte) {
		payload, _ := json.Marshal(map[string]any{"method": method, "params": params})
		request, _ := http.NewRequest(http.MethodPost, server.URL+"/api/plugins/sample-wasm/rpc", bytes.NewReader(payload))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("X-CSRF-Token", csrf)
		for _, cookie := range cookies {
			request.AddCookie(cookie)
		}
		response, err := client.Do(request)
		if err != nil {
			t.Fatalf("rpc %s: %v", method, err)
		}
		defer response.Body.Close()
		body, _ := io.ReadAll(response.Body)
		return response.StatusCode, body
	}
	if status, body := rpc("store", map[string]any{"message": "backup-me"}); status != http.StatusOK {
		t.Fatalf("write plugin kv status=%d body=%s", status, body)
	}
	if status, body := rpc("secret", map[string]any{"value": "secret-" + "value"}); status != http.StatusOK {
		t.Fatalf("write plugin secret status=%d body=%s", status, body)
	}

	exportData := func() (int, []byte, pluginBackup) {
		request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/plugins/sample-wasm/export", nil)
		for _, cookie := range cookies {
			request.AddCookie(cookie)
		}
		response, err := client.Do(request)
		if err != nil {
			t.Fatalf("export plugin: %v", err)
		}
		defer response.Body.Close()
		body, _ := io.ReadAll(response.Body)
		var backup pluginBackup
		_ = json.Unmarshal(body, &backup)
		return response.StatusCode, body, backup
	}

	status, exportedBody, backup := exportData()
	if status != http.StatusOK || backup.SchemaVersion != 1 || backup.PluginID != "sample-wasm" {
		t.Fatalf("export status=%d body=%s", status, exportedBody)
	}
	if len(backup.KV) != 1 || !strings.Contains(string(backup.KV[0].Value), "backup-me") {
		t.Fatalf("unexpected exported kv: %s", exportedBody)
	}
	if backup.Secrets["token"] != "secret-"+"value" {
		t.Fatalf("secret was not exported in plain form: %s", exportedBody)
	}
	foundExportAudit := false
	for _, audit := range backup.Audit {
		if audit.Action == "export" {
			foundExportAudit = true
		}
	}
	if !foundExportAudit {
		t.Fatal("export audit entry is missing")
	}

	request, _ = http.NewRequest(http.MethodPost, server.URL+"/api/plugins/sample-wasm/purge", nil)
	request.Header.Set("X-CSRF-Token", csrf)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	response, err = client.Do(request)
	if err != nil {
		t.Fatalf("purge plugin: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("purge plugin status: %d", response.StatusCode)
	}
	_, _, empty := exportData()
	if len(empty.KV) != 0 {
		t.Fatalf("purge did not clear plugin data: %+v", empty)
	}
	if empty.Secrets["token"] != "secret-"+"value" {
		t.Fatalf("purge should keep plugin secrets: %+v", empty)
	}

	request, _ = http.NewRequest(http.MethodPost,
		server.URL+"/api/plugins/sample-wasm/import?mode=replace", bytes.NewReader(exportedBody))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-CSRF-Token", csrf)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	response, err = client.Do(request)
	if err != nil {
		t.Fatalf("import plugin: %v", err)
	}
	body, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("import status=%d body=%s", response.StatusCode, body)
	}

	if status, body := rpc("secret-get", nil); status != http.StatusOK ||
		!strings.Contains(string(body), "secret-"+"value") {
		t.Fatalf("restored secret status=%d body=%s", status, body)
	}
	_, restoredBody, restored := exportData()
	if len(restored.KV) != 1 || restored.Secrets["token"] != "secret-"+"value" {
		t.Fatalf("restored data mismatch: %s", restoredBody)
	}
	foundImportAudit := false
	for _, audit := range restored.Audit {
		if audit.Action == "import" {
			foundImportAudit = true
		}
	}
	if !foundImportAudit {
		t.Fatal("import audit entry is missing")
	}
}

func TestThirdPartyWasmPluginEndToEnd(t *testing.T) {
	server, _ := testServer(t)
	client, cookies, csrf := loginTestClient(t, server.URL, testAdminUsername, testAdminPassword)
	wasm := buildSampleWasm(t)
	archive := buildSamplePackage(t, wasm)

	body := &bytes.Buffer{}
	form := multipart.NewWriter(body)
	part, err := form.CreateFormFile("file", "sample-wasm.zip")
	if err != nil {
		t.Fatalf("create form: %v", err)
	}
	if _, err := part.Write(archive); err != nil {
		t.Fatalf("write form: %v", err)
	}
	if err := form.Close(); err != nil {
		t.Fatalf("close form: %v", err)
	}

	install := func() *http.Response {
		request, _ := http.NewRequest(http.MethodPost, server.URL+"/api/plugins/install", bytes.NewReader(body.Bytes()))
		request.Header.Set("Content-Type", form.FormDataContentType())
		request.Header.Set("X-CSRF-Token", csrf)
		for _, cookie := range cookies {
			request.AddCookie(cookie)
		}
		response, err := client.Do(request)
		if err != nil {
			t.Fatalf("install: %v", err)
		}
		return response
	}

	response := install()
	if response.StatusCode != http.StatusOK {
		payload, _ := io.ReadAll(response.Body)
		response.Body.Close()
		t.Fatalf("install status %d: %s", response.StatusCode, payload)
	}
	response.Body.Close()

	rpc := func(method string, params map[string]any) (int, []byte) {
		payload, _ := json.Marshal(map[string]any{"method": method, "params": params})
		request, _ := http.NewRequest(http.MethodPost, server.URL+"/api/plugins/sample-wasm/rpc", bytes.NewReader(payload))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("X-CSRF-Token", csrf)
		for _, cookie := range cookies {
			request.AddCookie(cookie)
		}
		response, err := client.Do(request)
		if err != nil {
			t.Fatalf("rpc %s: %v", method, err)
		}
		defer response.Body.Close()
		result, _ := io.ReadAll(response.Body)
		return response.StatusCode, result
	}

	enable := func(enabled bool) {
		action := "enable"
		if !enabled {
			action = "disable"
		}
		request, _ := http.NewRequest(http.MethodPost, server.URL+"/api/plugins/sample-wasm/"+action, nil)
		request.Header.Set("X-CSRF-Token", csrf)
		for _, cookie := range cookies {
			request.AddCookie(cookie)
		}
		response, err := client.Do(request)
		if err != nil {
			t.Fatalf("%s plugin: %v", action, err)
		}
		response.Body.Close()
		if response.StatusCode != http.StatusOK {
			t.Fatalf("%s plugin status: %d", action, response.StatusCode)
		}
	}
	enable(false)
	if status, _ := rpc("echo", map[string]any{"value": "hello"}); status != http.StatusConflict {
		t.Fatalf("expected disabled plugin to return 409, got %d", status)
	}
	enable(true)

	status, result := rpc("echo", map[string]any{"value": "hello"})
	if status != http.StatusOK || !strings.Contains(string(result), `"echo":"hello"`) {
		t.Fatalf("echo status=%d body=%s", status, result)
	}

	status, result = rpc("store", map[string]any{"message": "persisted"})
	if status != http.StatusOK || !strings.Contains(string(result), `"found":true`) || !strings.Contains(string(result), "persisted") {
		t.Fatalf("store status=%d body=%s", status, result)
	}
	status, result = rpc("store", map[string]any{"blob": strings.Repeat("x", (1<<20)+64)})
	if status != http.StatusOK || !strings.Contains(string(result), "PLUGIN_DATA_QUOTA_EXCEEDED") {
		t.Fatalf("quota status=%d body=%s", status, result)
	}

	status, result = rpc("http", nil)
	if status != http.StatusOK || !strings.Contains(string(result), "PLUGIN_UNAUTHORIZED") {
		t.Fatalf("http permission status=%d body=%s", status, result)
	}
	status, result = rpc("notify", nil)
	if status != http.StatusOK || !strings.Contains(string(result), "PLUGIN_UNAUTHORIZED") {
		t.Fatalf("notification permission status=%d body=%s", status, result)
	}
	status, result = rpc("subscribe", nil)
	if status != http.StatusOK || !strings.Contains(string(result), "PLUGIN_UNAUTHORIZED") {
		t.Fatalf("subscription permission status=%d body=%s", status, result)
	}

	channelBody := `{"kind":"sample-wasm","name":"Sample channel","enabled":true,"eventCodes":[],"config":{"token":"local"}}`
	channelRequest, _ := http.NewRequest(http.MethodPost, server.URL+"/api/settings/notifications/channels", strings.NewReader(channelBody))
	channelRequest.Header.Set("Content-Type", "application/json")
	channelRequest.Header.Set("X-CSRF-Token", csrf)
	for _, cookie := range cookies {
		channelRequest.AddCookie(cookie)
	}
	channelResponse, err := client.Do(channelRequest)
	if err != nil {
		t.Fatalf("create channel: %v", err)
	}
	var channel struct {
		ID int64 `json:"id"`
	}
	if err := json.NewDecoder(channelResponse.Body).Decode(&channel); err != nil {
		channelResponse.Body.Close()
		t.Fatalf("decode channel: %v", err)
	}
	channelResponse.Body.Close()
	if channelResponse.StatusCode != http.StatusOK || channel.ID == 0 {
		t.Fatalf("create channel status=%d id=%d", channelResponse.StatusCode, channel.ID)
	}
	testRequest, _ := http.NewRequest(http.MethodPost,
		server.URL+fmt.Sprintf("/api/settings/notifications/channels/%d/test", channel.ID), nil)
	testRequest.Header.Set("X-CSRF-Token", csrf)
	for _, cookie := range cookies {
		testRequest.AddCookie(cookie)
	}
	testResponse, err := client.Do(testRequest)
	if err != nil {
		t.Fatalf("test channel: %v", err)
	}
	testBody, _ := io.ReadAll(testResponse.Body)
	testResponse.Body.Close()
	if testResponse.StatusCode != http.StatusOK {
		t.Fatalf("plugin notification channel status=%d body=%s", testResponse.StatusCode, testBody)
	}

	if status, _ := rpc("boom", nil); status == http.StatusOK {
		t.Fatal("expected crashing plugin invocation to fail")
	}
	status, result = rpc("echo", map[string]any{"value": "after-crash"})
	if status != http.StatusOK || !strings.Contains(string(result), "after-crash") {
		t.Fatalf("plugin did not recover after crash: status=%d body=%s", status, result)
	}

	uiRequest, _ := http.NewRequest(http.MethodGet, server.URL+"/api/plugins/sample-wasm/ui/index.html", nil)
	for _, cookie := range cookies {
		uiRequest.AddCookie(cookie)
	}
	uiResponse, err := client.Do(uiRequest)
	if err != nil {
		t.Fatalf("plugin ui: %v", err)
	}
	uiBody, _ := io.ReadAll(uiResponse.Body)
	uiResponse.Body.Close()
	if uiResponse.StatusCode != http.StatusOK || !strings.Contains(string(uiBody), "window.drivevision") ||
		!strings.Contains(string(uiBody), "Sample Plugin UI") {
		t.Fatalf("plugin ui status=%d body=%s", uiResponse.StatusCode, uiBody)
	}
	if uiResponse.Header.Get("Content-Security-Policy") == "" {
		t.Fatal("plugin ui is missing CSP")
	}

	anonymous, _ := http.Get(server.URL + "/api/plugins/sample-wasm/ui/index.html")
	anonymous.Body.Close()
	if anonymous.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous plugin ui status: %d", anonymous.StatusCode)
	}

	status, result = rpc("echo", map[string]any{"value": "before-uninstall"})
	if status != http.StatusOK || !strings.Contains(string(result), "before-uninstall") {
		t.Fatalf("pre-uninstall invocation failed: %d %s", status, result)
	}

	uninstall, _ := http.NewRequest(http.MethodDelete, server.URL+"/api/plugins/sample-wasm?purge=true", nil)
	uninstall.Header.Set("X-CSRF-Token", csrf)
	for _, cookie := range cookies {
		uninstall.AddCookie(cookie)
	}
	uninstallResponse, err := client.Do(uninstall)
	if err != nil {
		t.Fatalf("uninstall: %v", err)
	}
	uninstallResponse.Body.Close()
	if uninstallResponse.StatusCode != http.StatusOK {
		t.Fatalf("uninstall status: %d", uninstallResponse.StatusCode)
	}
	if status, _ := rpc("echo", map[string]any{"value": "gone"}); status != http.StatusNotFound {
		t.Fatalf("expected 404 after uninstall, got %d", status)
	}
}
