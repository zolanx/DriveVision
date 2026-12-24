//go:build windows

package desktophost

import (
	"context"
	"log/slog"
	"net/url"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/zolanx/drivevision/internal/api"
	"github.com/zolanx/drivevision/internal/appruntime"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/desktop"
)

const (
	appTitle         = "盘影"
	singleInstanceID = "com.zolanx.drivevision.desktop"
)

func Run() error {
	cfg, err := config.LoadDesktop("")
	if err != nil {
		return err
	}
	logger, logFile, err := newLogger(cfg)
	if err != nil {
		return err
	}
	bootstrap, err := desktop.NewBootstrap(desktop.BootstrapTTL)
	if err != nil {
		_ = logFile.Close()
		return err
	}

	var (
		mu           sync.Mutex
		window       *application.WebviewWindow
		pendingFocus bool
		runtime      *appruntime.Runtime
	)

	app := application.New(application.Options{
		Name:        "DriveVision",
		Description: "盘影 DriveVision",
		Logger:      logger,
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: singleInstanceID,
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				mu.Lock()
				w := window
				if w == nil {
					pendingFocus = true
					mu.Unlock()
					return
				}
				mu.Unlock()
				w.Restore()
				w.Show()
				w.Focus()
			},
			ExitCode: 0,
		},
		OnShutdown: func() {
			shutdown(runtime, logger)
		},
	})

	runtime = appruntime.New(appruntime.Options{
		Config:  cfg,
		Logger:  logger,
		LogFile: logFile,
		Desktop: &api.DesktopMode{Bootstrap: bootstrap},
	})
	startCtx, startCancel := context.WithTimeout(context.Background(), 30*time.Second)
	err = runtime.Start(startCtx)
	startCancel()
	if err != nil {
		return err
	}
	readyCtx, readyCancel := context.WithTimeout(context.Background(), 10*time.Second)
	err = runtime.Ready(readyCtx)
	readyCancel()
	if err != nil {
		shutdown(runtime, logger)
		return err
	}

	go func() {
		if waitErr := runtime.Wait(context.Background()); waitErr != nil {
			logger.Error("desktop runtime stopped", "error", waitErr)
			app.Quit()
		}
	}()

	bootstrapURL := runtime.BaseURL() + "/desktop/bootstrap?code=" + url.QueryEscape(bootstrap.Code())
	created := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:      "main",
		Title:     appTitle,
		Width:     1280,
		Height:    800,
		MinWidth:  960,
		MinHeight: 640,
		URL:       bootstrapURL,
	})

	mu.Lock()
	window = created
	focus := pendingFocus
	pendingFocus = false
	mu.Unlock()
	if focus {
		created.Show()
		created.Focus()
	}

	runErr := app.Run()
	shutdown(runtime, logger)
	return runErr
}

func shutdown(runtime *appruntime.Runtime, logger *slog.Logger) {
	if runtime == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := runtime.Shutdown(ctx); err != nil {
		logger.Error("shutdown desktop runtime", "error", err)
	}
}
