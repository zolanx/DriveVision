package version

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

var semverPattern = regexp.MustCompile(`^\d+\.\d+\.\d+$`)

func TestVersionFormat(t *testing.T) {
	if !semverPattern.MatchString(Version) {
		t.Fatalf("version %q is not major.minor.patch", Version)
	}
}

func TestChannelLabel(t *testing.T) {
	previous := BuildChannel
	defer func() { BuildChannel = previous }()

	BuildChannel = ""
	if got := ChannelLabel(); got != "" {
		t.Fatalf("empty channel label = %q, want empty", got)
	}
	BuildChannel = "internal-preview"
	if got := ChannelLabel(); got != "内部预览（未签名）" {
		t.Fatalf("internal-preview label = %q", got)
	}
	BuildChannel = "other"
	if got := ChannelLabel(); got != "" {
		t.Fatalf("unknown channel label = %q, want empty", got)
	}
}

func TestPackagingMetadataUsesSharedVersion(t *testing.T) {
	root := filepath.Join("..", "..")

	var pkg struct {
		Version string `json:"version"`
	}
	readJSON(t, filepath.Join(root, "web", "package.json"), &pkg)
	if pkg.Version != Version {
		t.Fatalf("web/package.json version = %q, want %q", pkg.Version, Version)
	}

	var lock struct {
		Version  string `json:"version"`
		Packages map[string]struct {
			Version string `json:"version"`
		} `json:"packages"`
	}
	readJSON(t, filepath.Join(root, "web", "package-lock.json"), &lock)
	if lock.Version != Version {
		t.Fatalf("web/package-lock.json version = %q, want %q", lock.Version, Version)
	}
	if lock.Packages[""].Version != Version {
		t.Fatalf("web/package-lock.json root package version = %q, want %q", lock.Packages[""].Version, Version)
	}
}

func readJSON(t *testing.T, path string, target any) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	if err := json.Unmarshal(data, target); err != nil {
		t.Fatalf("parse %s: %v", path, err)
	}
}
