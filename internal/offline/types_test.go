package offline_test

import (
	"testing"

	"github.com/zolanx/drivevision/internal/offline"
)

func TestSupportsOnlyDeclaredOfflineProtocols(t *testing.T) {
	caps := offline.Capabilities{Protocols: []string{"magnet", "http"}}
	if !caps.Supports("magnet") || caps.Supports("ed2k") || caps.Supports("http") {
		t.Fatal("only the declared magnet protocol should be usable")
	}
}
