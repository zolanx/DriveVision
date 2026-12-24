package desktop

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadConfigDefaultsTo18480(t *testing.T) {
	cfg, err := LoadConfig(t.TempDir())
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if cfg.Port != 18480 {
		t.Fatalf("default port = %d, want 18480", cfg.Port)
	}
}

func TestSavePortPersists(t *testing.T) {
	dir := t.TempDir()
	if err := SavePort(dir, 19480); err != nil {
		t.Fatalf("save port: %v", err)
	}
	cfg, err := LoadConfig(dir)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if cfg.Port != 19480 {
		t.Fatalf("port = %d, want 19480", cfg.Port)
	}
	body, err := os.ReadFile(filepath.Join(dir, "desktop.json"))
	if err != nil {
		t.Fatalf("read desktop.json: %v", err)
	}
	if len(body) == 0 {
		t.Fatal("desktop.json is empty")
	}
}

func TestSavePortRejectsInvalidPort(t *testing.T) {
	dir := t.TempDir()
	for _, port := range []int{0, -1, 65536} {
		if err := SavePort(dir, port); err == nil {
			t.Fatalf("port %d was accepted", port)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "desktop.json")); !os.IsNotExist(err) {
		t.Fatalf("invalid port must not write desktop.json: %v", err)
	}
}

func TestPortHelpers(t *testing.T) {
	if Addr(18480) != "127.0.0.1:18480" {
		t.Fatalf("addr = %q", Addr(18480))
	}
	if BaseURL(18480) != "http://127.0.0.1:18480" {
		t.Fatalf("base url = %q", BaseURL(18480))
	}
	port, err := PortFromAddr("127.0.0.1:18481")
	if err != nil || port != 18481 {
		t.Fatalf("port from addr = %d, %v", port, err)
	}
}

func TestWindowStateAndCloseHintPersist(t *testing.T) {
	dir := t.TempDir()
	state := WindowState{HasBounds: true, Width: 1200, Height: 800, X: 40, Y: 60, Maximised: true}
	if err := SaveWindowState(dir, state); err != nil {
		t.Fatalf("save window state: %v", err)
	}
	if err := MarkCloseHintShown(dir); err != nil {
		t.Fatalf("mark close hint: %v", err)
	}
	if err := SavePort(dir, 18481); err != nil {
		t.Fatalf("save port: %v", err)
	}
	cfg, err := LoadConfig(dir)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if cfg.Window != state {
		t.Fatalf("window state = %+v, want %+v", cfg.Window, state)
	}
	if !cfg.CloseHintShown {
		t.Fatal("close hint was not persisted")
	}
	if cfg.Port != 18481 {
		t.Fatalf("port = %d, want 18481", cfg.Port)
	}
}

func TestChecklistDismissedPersists(t *testing.T) {
	dir := t.TempDir()
	cfg, err := LoadConfig(dir)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if cfg.ChecklistDismissed {
		t.Fatal("checklist should default to visible")
	}
	if err := MarkChecklistDismissed(dir); err != nil {
		t.Fatalf("mark checklist dismissed: %v", err)
	}
	cfg, err = LoadConfig(dir)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if !cfg.ChecklistDismissed {
		t.Fatal("checklist dismissed state was not persisted")
	}
}
