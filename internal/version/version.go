package version

import (
	_ "embed"
	"strings"
)

//go:embed VERSION
var raw string

var Version = strings.TrimSpace(raw)

// BuildChannel is injected at build time with -ldflags. Empty means a normal build.
var BuildChannel = ""

// ChannelLabel returns the display label for the build channel, or empty for normal builds.
func ChannelLabel() string {
	if BuildChannel == "internal-preview" {
		return "内部预览（未签名）"
	}
	return ""
}
