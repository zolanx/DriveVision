package desktophost

import (
	"io"
	"log/slog"

	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/config"
)

func newLogger(cfg *config.Config) (*slog.Logger, io.Closer, error) {
	writer, err := applog.NewWriter(cfg.LogDir)
	if err != nil {
		return nil, nil, err
	}
	handler := applog.NewHandler(writer, "system", slog.LevelInfo)
	return slog.New(handler), writer, nil
}
