package appruntime

import (
	"context"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/instance"
)

func TestShutdownWaitsForBackgroundTask(t *testing.T) {
	t.Setenv("ADDR", "127.0.0.1:0")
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
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	runtime := New(Options{Config: cfg, Logger: logger})
	startCtx, startCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer startCancel()
	if err := runtime.Start(startCtx); err != nil {
		t.Fatalf("start: %v", err)
	}

	started := make(chan struct{})
	canceled := make(chan struct{})
	release := make(chan struct{})
	if err := runtime.tasks.Go(func(ctx context.Context) {
		close(started)
		<-ctx.Done()
		close(canceled)
		<-release
	}); err != nil {
		t.Fatalf("start background task: %v", err)
	}
	<-started

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutdownCancel()
	shutdownDone := make(chan error, 1)
	go func() {
		shutdownDone <- runtime.Shutdown(shutdownCtx)
	}()

	select {
	case <-canceled:
	case <-time.After(time.Second):
		t.Fatal("background task was not canceled")
	}
	select {
	case err := <-shutdownDone:
		t.Fatalf("shutdown returned before background task finished: %v", err)
	case <-time.After(30 * time.Millisecond):
	}

	close(release)
	if err := <-shutdownDone; err != nil {
		t.Fatalf("shutdown: %v", err)
	}
}

func TestShutdownTimeoutKeepsResourcesUntilRetrySucceeds(t *testing.T) {
	t.Setenv("ADDR", "127.0.0.1:0")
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
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	runtime := New(Options{Config: cfg, Logger: logger})
	startCtx, startCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer startCancel()
	if err := runtime.Start(startCtx); err != nil {
		t.Fatalf("start: %v", err)
	}

	release := make(chan struct{})
	if err := runtime.tasks.Go(func(ctx context.Context) {
		<-ctx.Done()
		<-release
	}); err != nil {
		t.Fatalf("start background task: %v", err)
	}

	shortCtx, shortCancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer shortCancel()
	if err := runtime.Shutdown(shortCtx); err == nil {
		t.Fatal("expected shutdown timeout")
	}

	lock, err := instance.Acquire(cfg.DataDir)
	if err == nil {
		lock.Close()
		t.Fatal("data directory was released before background task finished")
	}

	close(release)
	retryCtx, retryCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer retryCancel()
	if err := runtime.Shutdown(retryCtx); err != nil {
		t.Fatalf("retry shutdown: %v", err)
	}

	lock, err = instance.Acquire(cfg.DataDir)
	if err != nil {
		t.Fatalf("data directory was not released after retry: %v", err)
	}
	lock.Close()
}
