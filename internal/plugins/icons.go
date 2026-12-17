package plugins

import "embed"

//go:embed builtin-icons/*
var builtinIconFS embed.FS

var builtinIconTypes = map[string]string{
	".svg":  "image/svg+xml",
	".png":  "image/png",
	".webp": "image/webp",
}

func BuiltinIcon(pluginID string) ([]byte, string, bool) {
	for ext, contentType := range builtinIconTypes {
		body, err := builtinIconFS.ReadFile("builtin-icons/" + pluginID + ext)
		if err == nil {
			return body, contentType, true
		}
	}
	return nil, "", false
}
