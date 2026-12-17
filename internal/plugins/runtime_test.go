package plugins

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestRuntimePing(t *testing.T) {
	goBinary, err := exec.LookPath("go")
	if err != nil {
		t.Skip("go toolchain is not available")
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte("module wasmtest\n\ngo 1.27\n"), 0o644); err != nil {
		t.Fatalf("write go.mod: %v", err)
	}
	source := `package main

//go:wasmexport dv_ping
func dvPing() int32 { return 1 }

func main() {}
`
	if err := os.WriteFile(filepath.Join(dir, "main.go"), []byte(source), 0o644); err != nil {
		t.Fatalf("write main.go: %v", err)
	}
	output := filepath.Join(dir, "plugin.wasm")
	command := exec.Command(goBinary, "build", "-buildmode=c-shared", "-o", output, ".")
	command.Dir = dir
	command.Env = append(os.Environ(), "GOOS=wasip1", "GOARCH=wasm")
	if body, err := command.CombinedOutput(); err != nil {
		t.Fatalf("build wasm: %v\n%s", err, body)
	}

	runtime, err := NewRuntime(context.Background(), nil)
	if err != nil {
		t.Fatalf("runtime: %v", err)
	}
	defer runtime.Close(context.Background())
	result, err := runtime.Ping(context.Background(), "test", output)
	if err != nil {
		t.Fatalf("ping: %v", err)
	}
	if result != "pong" {
		t.Fatalf("unexpected ping result: %s", result)
	}
}
