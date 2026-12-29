package appruntime

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/zolanx/drivevision/internal/api"
	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/auth"
	"github.com/zolanx/drivevision/internal/cloudprovider"
	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/instance"
	"github.com/zolanx/drivevision/internal/netproxy"
	"github.com/zolanx/drivevision/internal/plugins"
	"github.com/zolanx/drivevision/internal/store"
)

func (r *Runtime) initialize(ctx context.Context) error {
	cfg := r.cfg
	logger := r.logger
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
	r.resourceMu.Lock()
	r.lock = lock
	r.resourceMu.Unlock()

	db, err := store.Open(cfg)
	if err != nil {
		return fmt.Errorf("open store: %w", err)
	}
	r.resourceMu.Lock()
	r.db = db
	r.resourceMu.Unlock()

	initCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if r.desktop != nil {
		if err := r.migrateDesktopDatabase(ctx, cfg, db); err != nil {
			return err
		}
	} else if err := db.Migrate(initCtx); err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	if err := db.ClearLegacyResourceSettings(initCtx); err != nil {
		return fmt.Errorf("clear legacy resource settings: %w", err)
	}
	if _, err := domain.MigrateSecrets(initCtx, db, cfg.CredentialEncryptionKey, cfg.LegacyCredentialEncryptionKey, logger); err != nil {
		return fmt.Errorf("migrate secrets: %w", err)
	}
	adminUser, created, generatedPassword, err := auth.EnsureAdmin(initCtx, db, cfg.BootstrapAdminUsername, cfg.BootstrapAdminPassword)
	if err != nil {
		return fmt.Errorf("initialize admin: %w", err)
	}
	if created {
		if generatedPassword != "" {
			if r.desktop == nil {
				logger.Warn("initialized admin user", "username", adminUser.Username, "PASS"+"WORD", generatedPassword)
			}
		} else {
			logger.Info("initialized admin user from environment", "username", adminUser.Username)
		}
	} else if cfg.BootstrapAdminUsernameSet || cfg.BootstrapAdminPasswordSet {
		logger.Warn("ADMIN_* ignored because users already exist; use reset-" + "pass" + "word")
	}

	pluginRuntime, err := plugins.NewRuntime(initCtx, func(format string, args ...any) {
		logger.Info(fmt.Sprintf(format, args...))
	})
	if err != nil {
		return fmt.Errorf("create plugin runtime: %w", err)
	}
	r.resourceMu.Lock()
	r.pluginRuntime = pluginRuntime
	r.resourceMu.Unlock()

	service := domain.NewService(db, cfg, logger)
	if writer, ok := r.logFile.(*applog.Writer); ok {
		service.Logs = writer
	}
	service.Tasks = r.tasks
	service.NotificationObserver = r.notify
	if err := service.EnsureDefaults(initCtx); err != nil {
		return fmt.Errorf("ensure defaults: %w", err)
	}
	settings, err := service.GetSettings(initCtx)
	if err != nil {
		return fmt.Errorf("load settings: %w", err)
	}
	netproxy.Configure(domain.ProxyConfig(*settings))
	netproxy.InstallDefaultTransport()

	manager := plugins.NewManager(cfg, db, pluginRuntime, service, logger)
	if err := manager.SeedBuiltins(initCtx); err != nil {
		return fmt.Errorf("seed builtin plugins: %w", err)
	}
	domain.RefreshCloudClientDefinitions(initCtx, db)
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
			cloudFiles = append(cloudFiles, cloudprovider.File{FID: file.ID, Name: file.Name, IsDir: file.IsDir, Size: file.Size})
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
			cloudFiles = append(cloudFiles, cloudprovider.File{FID: file.ID, Name: file.Name, IsDir: file.IsDir, Size: file.Size})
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
	service.CloudOffline = manager.CloudOffline
	service.CloudOfflineCapabilities = manager.CloudOfflineCapabilities
	service.ExistingOfflineCapabilities = manager.ExistingOfflineCapabilities
	service.PluginNotification = manager.DeliverNotification
	service.RecoverInterruptedLibraryImports(initCtx)

	server := api.New(cfg, db, service, manager, logger)
	server.Tasks = r.tasks
	server.Desktop = r.desktop
	httpServer := &http.Server{
		Addr:              cfg.Addr,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      5 * time.Minute,
		IdleTimeout:       2 * time.Minute,
	}

	r.mu.Lock()
	r.service = service
	r.manager = manager
	r.server = httpServer
	r.mu.Unlock()
	return nil
}
