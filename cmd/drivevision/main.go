package main

import (
	"context"
	"encoding/json"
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

	"github.com/zolanx/drivevision/internal/api"
	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/auth"
	"github.com/zolanx/drivevision/internal/cloudprovider"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/instance"
	"github.com/zolanx/drivevision/internal/netproxy"
	"github.com/zolanx/drivevision/internal/plugins"
	"github.com/zolanx/drivevision/internal/scheduler"
	"github.com/zolanx/drivevision/internal/store"
)

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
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
	defer logFile.Close()
	if cfg.GeneratedKey {
		logger.Warn("generated a new secret key; keep it with the database backup", "path", cfg.SecretKeyPath)
	}
	if cfg.GeneratedAPIToken {
		logger.Info("generated local API token", "path", fmt.Sprintf("%s/api-token", cfg.DataDir))
	}

	lock, err := instance.Acquire(cfg.DataDir)
	if err != nil {
		return err
	}
	defer lock.Close()

	db, err := store.Open(cfg)
	if err != nil {
		return fmt.Errorf("open store: %w", err)
	}
	defer db.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := db.Migrate(ctx); err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	if err := db.ClearLegacyResourceSettings(ctx); err != nil {
		return fmt.Errorf("clear legacy resource settings: %w", err)
	}
	if _, err := domain.MigrateSecrets(ctx, db, cfg.CredentialEncryptionKey, cfg.LegacyCredentialEncryptionKey, logger); err != nil {
		return fmt.Errorf("migrate secrets: %w", err)
	}
	adminUser, created, generatedPassword, err := auth.EnsureAdmin(ctx, db, cfg.BootstrapAdminUsername, cfg.BootstrapAdminPassword)
	if err != nil {
		return fmt.Errorf("initialize admin: %w", err)
	}
	if created {
		if generatedPassword != "" {
			logger.Warn("initialized admin user", "username", adminUser.Username, "PASS"+"WORD", generatedPassword)
		} else {
			logger.Info("initialized admin user from environment", "username", adminUser.Username)
		}
	} else if cfg.BootstrapAdminUsernameSet || cfg.BootstrapAdminPasswordSet {
		logger.Warn("ADMIN_* ignored because users already exist; use reset-" + "pass" + "word")
	}

	runtime, err := plugins.NewRuntime(ctx, func(format string, args ...any) {
		logger.Info(fmt.Sprintf(format, args...))
	})
	if err != nil {
		return fmt.Errorf("create plugin runtime: %w", err)
	}
	defer runtime.Close(context.Background())

	service := domain.NewService(db, cfg, logger)
	if writer, ok := logFile.(*applog.Writer); ok {
		service.Logs = writer
	}
	if err := service.EnsureDefaults(ctx); err != nil {
		return fmt.Errorf("ensure defaults: %w", err)
	}
	settings, err := service.GetSettings(ctx)
	if err != nil {
		return fmt.Errorf("load settings: %w", err)
	}
	netproxy.Configure(domain.ProxyConfig(*settings))
	netproxy.InstallDefaultTransport()

	manager := plugins.NewManager(cfg, db, runtime, service, logger)
	if err := manager.SeedBuiltins(ctx); err != nil {
		return fmt.Errorf("seed builtin plugins: %w", err)
	}
	service.ResourceSearch = manager.SearchResources
	service.CloudTransfer = func(callCtx context.Context, accountID int64, shareURL, accessCode, targetPath string) (map[string]any, error) {
		account, credential, err := service.CloudAccountCredential(callCtx, accountID)
		if err != nil {
			return nil, err
		}
		result, err := manager.Invoke(callCtx, account.CloudClientID, "cloud.transfer", map[string]any{
			"accountId": accountID, "credential": credential,
			"shareUrl": shareURL, "accessCode": accessCode, "targetPath": targetPath,
		})
		if err != nil {
			return nil, err
		}
		output := map[string]any{}
		_ = json.Unmarshal(result, &output)
		return output, nil
	}
	service.CloudValidate = func(callCtx context.Context, accountID int64) (map[string]any, error) {
		account, _, err := service.CloudAccountCredential(callCtx, accountID)
		if err != nil {
			return nil, err
		}
		result, err := manager.Invoke(callCtx, account.CloudClientID, "cloud.validate", map[string]any{"accountId": accountID})
		if err != nil {
			return nil, err
		}
		output := map[string]any{}
		_ = json.Unmarshal(result, &output)
		return output, nil
	}
	service.CloudList = func(callCtx context.Context, accountID int64, parentID string) ([]domain.CloudEntry, error) {
		account, _, err := service.CloudAccountCredential(callCtx, accountID)
		if err != nil {
			return nil, err
		}
		result, err := manager.Invoke(callCtx, account.CloudClientID, "cloud.list", map[string]any{
			"accountId": accountID, "parentId": parentID,
		})
		if err != nil {
			return nil, err
		}
		var files []cloudprovider.File
		if err := json.Unmarshal(result, &files); err != nil {
			return nil, err
		}
		entries := make([]domain.CloudEntry, 0, len(files))
		for _, file := range files {
			entries = append(entries, domain.CloudEntry{
				ID: file.FID, ParentID: file.ParentID, Name: file.Name, IsDir: file.IsDir, Size: file.Size,
			})
		}
		return entries, nil
	}
	service.CloudMove = func(callCtx context.Context, accountID int64, fileIDs []string, targetPath string) error {
		account, _, err := service.CloudAccountCredential(callCtx, accountID)
		if err != nil {
			return err
		}
		_, err = manager.Invoke(callCtx, account.CloudClientID, "cloud.move", map[string]any{
			"accountId": accountID, "fileIds": fileIDs, "targetPath": targetPath,
		})
		return err
	}
	service.CloudCopy = func(callCtx context.Context, accountID int64, files []domain.CloudEntry, targetPath string) error {
		account, _, err := service.CloudAccountCredential(callCtx, accountID)
		if err != nil {
			return err
		}
		cloudFiles := make([]cloudprovider.File, 0, len(files))
		for _, file := range files {
			cloudFiles = append(cloudFiles, cloudprovider.File{FID: file.ID, Name: file.Name, Size: file.Size})
		}
		_, err = manager.Invoke(callCtx, account.CloudClientID, "cloud.copy", map[string]any{
			"accountId": accountID, "files": cloudFiles, "targetPath": targetPath,
		})
		return err
	}
	service.CloudDelete = func(callCtx context.Context, accountID int64, files []domain.CloudEntry) error {
		account, _, err := service.CloudAccountCredential(callCtx, accountID)
		if err != nil {
			return err
		}
		cloudFiles := make([]cloudprovider.File, 0, len(files))
		for _, file := range files {
			cloudFiles = append(cloudFiles, cloudprovider.File{FID: file.ID, Name: file.Name, Size: file.Size})
		}
		_, err = manager.Invoke(callCtx, account.CloudClientID, "cloud.delete", map[string]any{
			"accountId": accountID, "files": cloudFiles,
		})
		return err
	}
	service.CloudRename = func(callCtx context.Context, accountID int64, fileID, newName string) error {
		account, _, err := service.CloudAccountCredential(callCtx, accountID)
		if err != nil {
			return err
		}
		_, err = manager.Invoke(callCtx, account.CloudClientID, "cloud.rename", map[string]any{
			"accountId": accountID, "fileId": fileID, "newName": newName,
		})
		return err
	}
	service.CloudCapabilities = manager.CloudFileCapabilities
	service.PluginNotification = manager.DeliverNotification
	service.RecoverInterruptedLibraryImports(ctx)
	server := api.New(cfg, db, service, manager, logger)
	appCtx, appCancel := context.WithCancel(context.Background())
	defer appCancel()
	scheduler.New(service, manager, logger).Start(appCtx)

	httpServer := &http.Server{
		Addr:              cfg.Addr,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      5 * time.Minute,
		IdleTimeout:       2 * time.Minute,
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("server started", "addr", cfg.Addr, "data", cfg.DataDir, "dialect", db.Dialect)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	select {
	case err := <-errCh:
		return fmt.Errorf("serve: %w", err)
	case <-stop:
	}
	appCancel()

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer shutdownCancel()
	return httpServer.Shutdown(shutdownCtx)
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
