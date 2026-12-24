package main

import (
	"bytes"
	"strings"
	"testing"

	"github.com/zolanx/drivevision/internal/version"
)

func TestPrintVersionUsesSharedVersion(t *testing.T) {
	var out bytes.Buffer
	if code := printVersion(&out); code != 0 {
		t.Fatalf("printVersion exit code = %d, want 0", code)
	}
	if got := strings.TrimSpace(out.String()); got != version.Version {
		t.Fatalf("version output = %q, want %q", got, version.Version)
	}
}
