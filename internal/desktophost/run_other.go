//go:build !windows

package desktophost

import "errors"

func Run() error {
	return errors.New("Windows 桌面端仅支持 Windows 10/11 x64")
}
