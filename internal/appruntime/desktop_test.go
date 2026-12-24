package appruntime

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/api"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/desktop"
)

func TestDesktopRuntimeHidesGeneratedAdminPassword(t *testing.T) {
	cfg, err := config.LoadDesktop(t.TempDir())
	if err != nil {
		t.Fatalf("load desktop config: %v", err)
	}
	cfg.Addr = "127.0.0.1:0"

	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, nil))
	bootstrap, err := desktop.NewBootstrap(time.Minute)
	if err != nil {
		t.Fatalf("new bootstrap: %v", err)
	}
	runtime := New(Options{
		Config:  cfg,
		Logger:  logger,
		Desktop: &api.DesktopMode{Bootstrap: bootstrap},
	})
	startCtx, startCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer startCancel()
	if err := runtime.Start(startCtx); err != nil {
		t.Fatalf("start: %v", err)
	}
	defer func() {
		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer shutdownCancel()
		_ = runtime.Shutdown(shutdownCtx)
	}()
	readyCtx, readyCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer readyCancel()
	if err := runtime.Ready(readyCtx); err != nil {
		t.Fatalf("ready: %v", err)
	}

	if strings.Contains(logs.String(), "PASS"+"WORD") || strings.Contains(logs.String(), "initialized admin user") {
		t.Fatalf("desktop startup logged generated admin credentials: %s", logs.String())
	}

	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Get(runtime.BaseURL() + "/desktop/bootstrap?code=" + bootstrap.Code())
	if err != nil {
		t.Fatalf("bootstrap request: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusFound {
		t.Fatalf("bootstrap status = %d, want 302", response.StatusCode)
	}
}

func TestDesktopRuntimeDerivesAppBaseURLFromPort(t *testing.T) {
	cfg, err := config.LoadDesktop(t.TempDir())
	if err != nil {
		t.Fatalf("load desktop config: %v", err)
	}
	cfg.Addr = "127.0.0.1:0"
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	bootstrap, err := desktop.NewBootstrap(time.Minute)
	if err != nil {
		t.Fatalf("new bootstrap: %v", err)
	}
	runtime := New(Options{
		Config:  cfg,
		Logger:  logger,
		Desktop: &api.DesktopMode{Bootstrap: bootstrap},
	})
	startCtx, startCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer startCancel()
	if err := runtime.Start(startCtx); err != nil {
		t.Fatalf("start: %v", err)
	}
	defer func() {
		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer shutdownCancel()
		_ = runtime.Shutdown(shutdownCtx)
	}()

	settings, err := runtime.Service().GetSettings(context.Background())
	if err != nil {
		t.Fatalf("get settings: %v", err)
	}
	want := "http://" + runtime.Addr()
	if settings.AppBaseURL != want {
		t.Fatalf("appBaseUrl = %q, want %q", settings.AppBaseURL, want)
	}
}
