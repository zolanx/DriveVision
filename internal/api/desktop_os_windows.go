//go:build windows

package api

import "os/exec"

func openLocalPath(path string) error {
	return exec.Command("explorer.exe", path).Start()
}

func openExternalURL(rawURL string) error {
	return exec.Command("rundll32", "url.dll,FileProtocolHandler", rawURL).Start()
}
