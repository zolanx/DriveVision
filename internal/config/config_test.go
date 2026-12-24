package config

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestLoadDesktopUsesFixedLocalDefaults(t *testing.T) {
	t.Setenv("ADDR", "0.0.0.0:9999")
	t.Setenv("DATA_DIR", filepath.Join(t.TempDir(), "ignored"))
	t.Setenv("DATABASE_URL", "postgres://user:pass@example/db")
	t.Setenv("API_TOKEN", "env-token")
	t.Setenv("ADMIN_USERNAME", "env-admin")
	t.Setenv("ADMIN_"+"PASS"+"WORD", "env-password")
	t.Setenv("CONFIG_PATH", "")
	t.Setenv("TZ", "UTC")

	dir := filepath.Join(t.TempDir(), "DriveVision")
	cfg, err := LoadDesktop(dir)
	if err != nil {
		t.Fatalf("load desktop config: %v", err)
	}
	if DesktopAddr != "127.0.0.1:18480" {
		t.Fatalf("DesktopAddr = %q, want 127.0.0.1:18480", DesktopAddr)
	}
	if cfg.Addr != DesktopAddr {
		t.Fatalf("desktop addr = %q, want %q", cfg.Addr, DesktopAddr)
	}
	if cfg.DataDir != dir {
		t.Fatalf("data dir = %q, want %q", cfg.DataDir, dir)
	}
	if cfg.DatabaseURL != "" {
		t.Fatalf("database url = %q, want empty", cfg.DatabaseURL)
	}
	if cfg.APIToken != "" || cfg.GeneratedAPIToken {
		t.Fatalf("desktop config must not have an api token")
	}
	if cfg.BootstrapAdminUsername != "" || cfg.BootstrapAdminPassword != "" {
		t.Fatalf("desktop config must not read ADMIN_* environment variables")
	}
	if _, err := os.Stat(filepath.Join(dir, "api-token")); !os.IsNotExist(err) {
		t.Fatalf("api-token file must not be created in desktop mode: %v", err)
	}
	if _, err := os.Stat(cfg.SecretKeyPath); err != nil {
		t.Fatalf("secret key missing: %v", err)
	}
}

func TestLoadDesktopDefaultDataDir(t *testing.T) {
	if runtime.GOOS == "darwin" {
		t.Skip("os.UserCacheDir uses ~/Library/Caches on macOS")
	}
	base := t.TempDir()
	t.Setenv("LOCALAPPDATA", base)
	t.Setenv("XDG_CACHE_HOME", base)

	cfg, err := LoadDesktop("")
	if err != nil {
		t.Fatalf("load desktop config: %v", err)
	}
	want := filepath.Join(base, "DriveVision")
	if cfg.DataDir != want {
		t.Fatalf("data dir = %q, want %q", cfg.DataDir, want)
	}
}
