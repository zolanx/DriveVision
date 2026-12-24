//go:build !windows

package api

import "errors"

var errDesktopOnly = errors.New("仅 Windows 桌面端支持")

func openLocalPath(string) error {
	return errDesktopOnly
}

func openExternalURL(string) error {
	return errDesktopOnly
}
