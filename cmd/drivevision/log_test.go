package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zolanx/drivevision/internal/config"
)

func TestNewLoggerWritesToFixedFile(t *testing.T) {
	dir := t.TempDir()
	logger, closer, err := newLogger(&config.Config{LogDir: dir})
	if err != nil {
		t.Fatalf("new logger: %v", err)
	}
	logger.Info("log file smoke test")
	if err := closer.Close(); err != nil {
		t.Fatalf("close log file: %v", err)
	}

	body, err := os.ReadFile(filepath.Join(dir, "drivevision.log"))
	if err != nil {
		t.Fatalf("read log file: %v", err)
	}
	if !strings.Contains(string(body), "log file smoke test") {
		t.Fatalf("log file did not contain message: %q", string(body))
	}
}
