package appruntime_test

import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/appruntime"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/instance"
)

func TestRuntimeStartsReadyAndReleasesDataDirOnShutdown(t *testing.T) {
	cfg := loadRuntimeConfig(t, "127.0.0.1:0")
	runtime := newTestRuntime(cfg)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	if err := runtime.Start(ctx); err != nil {
		t.Fatalf("start: %v", err)
	}
	if err := runtime.Ready(ctx); err != nil {
		t.Fatalf("ready: %v", err)
	}
	if !strings.HasPrefix(runtime.BaseURL(), "http://127.0.0.1:") {
		t.Fatalf("base url = %q", runtime.BaseURL())
	}

	response, err := http.Get(runtime.BaseURL() + "/api/health")
	if err != nil {
		t.Fatalf("health request: %v", err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("health status = %d", response.StatusCode)
	}

	if err := runtime.Shutdown(ctx); err != nil {
		t.Fatalf("shutdown: %v", err)
	}
	if err := runtime.Wait(ctx); err != nil {
		t.Fatalf("wait after shutdown: %v", err)
	}

	lock, err := instance.Acquire(cfg.DataDir)
	if err != nil {
		t.Fatalf("data directory was not released: %v", err)
	}
	lock.Close()
}

func TestRuntimeReleasesDataDirWhenBindFails(t *testing.T) {
	occupied, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("occupy port: %v", err)
	}
	defer occupied.Close()

	cfg := loadRuntimeConfig(t, occupied.Addr().String())
	runtime := newTestRuntime(cfg)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	if err := runtime.Start(ctx); err == nil {
		t.Fatal("expected bind failure")
	}

	lock, err := instance.Acquire(cfg.DataDir)
	if err != nil {
		t.Fatalf("data directory was not released after bind failure: %v", err)
	}
	lock.Close()
}

func loadRuntimeConfig(t *testing.T, addr string) *config.Config {
	t.Helper()
	t.Setenv("ADDR", addr)
	t.Setenv("DATA_DIR", t.TempDir())
	t.Setenv("DATABASE_URL", "")
	t.Setenv("API_TOKEN", "")
	t.Setenv("CONFIG_PATH", "")
	t.Setenv("ADMIN_USERNAME", "")
	t.Setenv("ADMIN_PASSWORD", "")
	t.Setenv("CREDENTIAL_ENCRYPTION_KEY", "")
	t.Setenv("TZ", "UTC")
	cfg, err := config.Load()
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	return cfg
}

func newTestRuntime(cfg *config.Config) *appruntime.Runtime {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	return appruntime.New(appruntime.Options{Config: cfg, Logger: logger})
}
