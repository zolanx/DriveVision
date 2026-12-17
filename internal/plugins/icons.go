package plugins

import "embed"

//go:embed builtin-icons/*.svg
var builtinIconFS embed.FS

func BuiltinIcon(pluginID string) ([]byte, bool) {
	body, err := builtinIconFS.ReadFile("builtin-icons/" + pluginID + ".svg")
	if err != nil {
		return nil, false
	}
	return body, true
}
