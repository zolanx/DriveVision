package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata"

	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/appruntime"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/version"
)

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "version", "--version", "-version":
			os.Exit(printVersion(os.Stdout))
		case "healthcheck":
			os.Exit(healthcheck())
		case "import":
			if err := runImport(os.Args[2:]); err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			return
		case "reset-" + "pass" + "word":
			if err := runResetPassword(os.Args[2:]); err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			return
		case "serve":
			os.Args = append([]string{os.Args[0]}, os.Args[2:]...)
		}
	}

	if err := serve(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func serve() error {
	cfg, err := config.Load()
	if err != nil {
		return fmt.Errorf("load config: %w", err)
	}

	logger, logFile, err := newLogger(cfg)
	if err != nil {
		return fmt.Errorf("open log file: %w", err)
	}

	runtime := appruntime.New(appruntime.Options{
		Config:  cfg,
		Logger:  logger,
		LogFile: logFile,
	})
	startCtx, startCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer startCancel()
	if err := runtime.Start(startCtx); err != nil {
		return err
	}
	readyCtx, readyCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer readyCancel()
	if err := runtime.Ready(readyCtx); err != nil {
		return errors.Join(err, shutdownRuntime(runtime))
	}

	signalCtx, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSignals()
	waitErr := make(chan error, 1)
	go func() {
		waitErr <- runtime.Wait(signalCtx)
	}()

	var serveErr error
	select {
	case <-signalCtx.Done():
	case serveErr = <-waitErr:
		if errors.Is(serveErr, context.Canceled) {
			serveErr = nil
		}
	}

	return errors.Join(serveErr, shutdownRuntime(runtime))
}

func shutdownRuntime(runtime *appruntime.Runtime) error {
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer shutdownCancel()
	return runtime.Shutdown(shutdownCtx)
}

func printVersion(w io.Writer) int {
	fmt.Fprintln(w, version.Version)
	return 0
}

func newLogger(cfg *config.Config) (*slog.Logger, io.Closer, error) {
	writer, err := applog.NewWriter(cfg.LogDir)
	if err != nil {
		return nil, nil, err
	}
	handler := applog.NewHandler(writer, "system", slog.LevelInfo)
	return slog.New(handler), writer, nil
}

func healthcheck() int {
	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	base := cfg.Addr
	if strings.HasPrefix(base, ":") {
		base = "127.0.0.1" + base
	} else if host, port, err := net.SplitHostPort(base); err == nil {
		if host == "" || host == "0.0.0.0" || host == "::" {
			base = net.JoinHostPort("127.0.0.1", port)
		}
	}
	client := http.Client{Timeout: 5 * time.Second}
	response, err := client.Get("http://" + base + "/api/health")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		fmt.Fprintf(os.Stderr, "health status %d\n", response.StatusCode)
		return 1
	}
	return 0
}
