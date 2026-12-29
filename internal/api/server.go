package api

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"time"

	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/auth"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/plugins"
	"github.com/zolanx/drivevision/internal/store"
	"github.com/zolanx/drivevision/internal/taskgroup"
	"github.com/zolanx/drivevision/internal/version"
)

type Server struct {
	cfg            *config.Config
	store          *store.Store
	sessions       *auth.Manager
	plugins        *plugins.Manager
	service        *domain.Service
	logger         *slog.Logger
	logs           *applog.Writer
	installs       installRegistry
	pluginIndexURL func(owner, repo string) string
	Tasks          *taskgroup.Group
	Desktop        *DesktopMode
}

func New(cfg *config.Config, db *store.Store, service *domain.Service, manager *plugins.Manager, logger *slog.Logger) *Server {
	server := &Server{
		cfg:      cfg,
		store:    db,
		sessions: auth.NewManager(cfg.CredentialEncryptionKey, cfg.SessionTTL),
		plugins:  manager,
		service:  service,
		logger:   logger,
	}
	if service != nil {
		server.logs = service.Logs
	}
	if server.logs == nil {
		logDir := cfg.LogDir
		if logDir == "" {
			logDir = filepath.Join(cfg.DataDir, "logs")
		}
		if writer, err := applog.NewWriter(logDir); err == nil {
			server.logs = writer
		}
	}
	return server
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	if s.Desktop != nil {
		mux.HandleFunc("GET /desktop/bootstrap", s.handleDesktopBootstrap)
		mux.HandleFunc("GET /api/desktop/info", s.handleDesktopInfo)
		mux.HandleFunc("POST /api/desktop/open-data-dir", s.handleDesktopOpenDataDir)
		mux.HandleFunc("POST /api/desktop/open-url", s.handleDesktopOpenURL)
		mux.HandleFunc("POST /api/desktop/port", s.handleDesktopSetPort)
		mux.HandleFunc("GET /api/desktop/autostart", s.handleDesktopAutostart)
		mux.HandleFunc("POST /api/desktop/autostart", s.handleDesktopSetAutostart)
		mux.HandleFunc("POST /api/desktop/pick-folder", s.handleDesktopPickFolder)
		mux.HandleFunc("POST /api/desktop/checklist/dismiss", s.handleDesktopDismissChecklist)
		mux.HandleFunc("GET /api/desktop/notifications", s.handleDesktopNotificationPrefs)
		mux.HandleFunc("POST /api/desktop/notifications", s.handleDesktopSetNotificationPrefs)
		mux.HandleFunc("GET /api/desktop/notifications/foreground", s.handleDesktopForegroundNotifications)
		mux.HandleFunc("POST /api/desktop/backup/pick-destination", s.handleDesktopPickBackupDestination)
		mux.HandleFunc("POST /api/desktop/backup", s.handleDesktopCreateBackup)
		mux.HandleFunc("POST /api/desktop/restore/pick-file", s.handleDesktopPickRestoreFile)
		mux.HandleFunc("POST /api/desktop/restore", s.handleDesktopRestore)
		mux.HandleFunc("POST /api/desktop/diagnostics/pick-destination", s.handleDesktopPickDiagnosticsDestination)
		mux.HandleFunc("POST /api/desktop/diagnostics", s.handleDesktopExportDiagnostics)
		mux.HandleFunc("POST /api/desktop/check-update", s.handleDesktopCheckUpdate)
	}
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/auth/logout", s.handleLogout)
	mux.HandleFunc("GET /api/auth/session", s.handleSession)
	mux.HandleFunc("GET /api/profile", s.handleGetProfile)
	mux.HandleFunc("PUT /api/profile", s.handlePutProfile)
	mux.HandleFunc("GET /api/profile/avatar", s.handleGetProfileAvatar)
	mux.HandleFunc("POST "+profilePasswordPath, s.handleChangePassword)
	mux.HandleFunc("GET /api/dashboard", s.handleDashboard)
	mux.HandleFunc("GET /api/logs", s.handleLogs)
	mux.HandleFunc("GET /api/logs/stream", s.handleLogStream)
	mux.HandleFunc("GET /api/settings", s.handleGetSettings)
	mux.HandleFunc("PUT /api/settings", s.handlePutSettings)
	mux.HandleFunc("PUT /api/settings/models", s.handleSaveModels)
	mux.HandleFunc("POST /api/settings/models/test", s.handleTestModel)
	mux.HandleFunc("DELETE /api/settings/models/{id}", s.handleDeleteModel)
	mux.HandleFunc("DELETE /api/settings/metadata-cache", s.handleClearMetadataCache)
	mux.HandleFunc("POST /api/settings/proxy/test", s.handleTestProxy)
	mux.HandleFunc("GET /api/settings/notifications", s.handleGetNotificationSettings)
	mux.HandleFunc("GET /api/settings/notifications/channels", s.handleListNotificationChannels)
	mux.HandleFunc("POST /api/settings/notifications/channels", s.handleCreateNotificationChannel)
	mux.HandleFunc("PATCH /api/settings/notifications/channels/order", s.handleReorderNotificationChannels)
	mux.HandleFunc("PATCH /api/settings/notifications/channels/{id}", s.handleUpdateNotificationChannel)
	mux.HandleFunc("DELETE /api/settings/notifications/channels/{id}", s.handleDeleteNotificationChannel)
	mux.HandleFunc("POST /api/settings/notifications/channels/{id}/test", s.handleTestNotificationChannel)

	mux.HandleFunc("GET /api/subscriptions", s.handleListSubscriptions)
	mux.HandleFunc("POST /api/subscriptions", s.handleCreateSubscriptions)
	mux.HandleFunc("POST /api/subscriptions/cancel", s.handleCancelSubscriptions)
	mux.HandleFunc("POST /api/subscriptions/ignore-remaining", s.handleIgnoreRemaining)
	mux.HandleFunc("POST /api/subscriptions/restore-ignored", s.handleRestoreIgnored)
	mux.HandleFunc("PATCH /api/subscriptions/target", s.handleUpdateSubscriptionTarget)
	mux.HandleFunc("GET /api/subscriptions/options", s.handleSubscriptionOptions)
	mux.HandleFunc("GET /api/episodes", s.handleEpisodeStates)
	mux.HandleFunc("GET /api/catalog", s.handleCatalog)
	mux.HandleFunc("GET /api/catalog/{source}/{mediaType}/{externalId}", s.handleCatalogEntry)

	mux.HandleFunc("GET /api/metadata/search", s.handleMetadataSearch)
	mux.HandleFunc("GET /api/metadata/discover", s.handleMetadataDiscover)
	mux.HandleFunc("GET /api/metadata/explore", s.handleMetadataExplore)
	mux.HandleFunc("GET /api/metadata/explore/options", s.handleMetadataExploreOptions)
	mux.HandleFunc("GET /api/metadata/explore/sources", s.handleMetadataExploreSources)
	mux.HandleFunc("GET /api/metadata/detail", s.handleMetadataDetail)
	mux.HandleFunc("GET /api/metadata/season", s.handleMetadataSeason)
	mux.HandleFunc("GET /api/metadata/image", s.handleMetadataImage)
	mux.HandleFunc("GET /api/calendar", s.handleCalendar)

	mux.HandleFunc("GET /api/cloud-clients", s.handleCloudClientsCompat)
	mux.HandleFunc("PATCH /api/cloud-clients/{id}", s.handleUpdateCloudClient)
	mux.HandleFunc("GET /api/cloud-clients/order", s.handleGetCloudOrder)
	mux.HandleFunc("PUT /api/cloud-clients/order", s.handlePutCloudOrder)
	mux.HandleFunc("GET /api/cloud-accounts", s.handleListCloudAccounts)
	mux.HandleFunc("POST /api/cloud-accounts", s.handleCreateCloudAccount)
	mux.HandleFunc("PATCH /api/cloud-accounts/{id}", s.handleUpdateCloudAccount)
	mux.HandleFunc("DELETE /api/cloud-accounts/{id}", s.handleDeleteCloudAccount)
	mux.HandleFunc("POST /api/cloud-accounts/{id}/refresh", s.handleRefreshCloudAccount)
	mux.HandleFunc("POST /api/cloud-accounts/qr/start", s.handleCloudQRStart)
	mux.HandleFunc("POST /api/cloud-accounts/qr/poll", s.handleCloudQRPoll)

	mux.HandleFunc("GET /api/library", s.handleListLibrary)
	mux.HandleFunc("GET /api/library/{mediaType}/{externalId}", s.handleLibraryItem)
	mux.HandleFunc("DELETE /api/library/{mediaType}/{externalId}", s.handleDeleteLibraryItem)
	mux.HandleFunc("POST /api/library/{mediaType}/{externalId}/scan", s.handleLibraryStep)
	mux.HandleFunc("POST /api/library/{mediaType}/{externalId}/cleanup", s.handleLibraryStep)
	mux.HandleFunc("POST /api/library/{mediaType}/{externalId}/dedupe", s.handleLibraryStep)
	mux.HandleFunc("POST /api/library/{mediaType}/{externalId}/rename", s.handleLibraryStep)
	mux.HandleFunc("POST /api/library/{mediaType}/{externalId}/work-organize", s.handleWorkOrganize)
	mux.HandleFunc("GET /api/library/imports/folders", s.handleListLibraryImportFolders)
	mux.HandleFunc("POST /api/library/imports", s.handleCreateLibraryImport)
	mux.HandleFunc("GET /api/library/imports/{id}", s.handleGetLibraryImport)
	mux.HandleFunc("POST /api/library/imports/{id}/retry", s.handleRetryLibraryImport)
	mux.HandleFunc("POST /api/library/imports/{id}/items/{itemId}/match", s.handleMatchLibraryImportItem)
	mux.HandleFunc("POST /api/library/imports/{id}/items/{itemId}/ignore", s.handleIgnoreLibraryImportItem)

	mux.HandleFunc("GET /api/media-links/options", s.handleMediaLinkOptions)
	mux.HandleFunc("GET /api/media-links/status", s.handleMediaLinkStatus)
	mux.HandleFunc("GET /api/media-status", s.handleMediaStatus)
	mux.HandleFunc("POST /api/media-status/batch", s.handleMediaStatusBatch)
	mux.HandleFunc("POST /api/media-links/rematch", s.handleRematch)
	mux.HandleFunc("GET /api/media-links/conflicts", s.handleListConflicts)
	mux.HandleFunc("POST /api/media-links/conflicts/{id}/resolve", s.handleResolveConflict)

	mux.HandleFunc("GET /api/media-organize", s.handleListMediaOrganize)
	mux.HandleFunc("DELETE /api/media-organize/{id}", s.handleDeleteMediaFile)
	mux.HandleFunc("POST /api/media-organize/{id}/organize", s.handleReorganizeMediaFile)
	mux.HandleFunc("POST /api/media-organize/{id}/strm", s.handleRegenerateStrm)
	mux.HandleFunc("POST /api/strm/rebuild", s.handleRebuildStrm)
	mux.HandleFunc("GET /api/strm/{id}", s.handleStrmPlayback)

	mux.HandleFunc("GET /api/inspections", s.handleListInspections)
	mux.HandleFunc("POST /api/inspections", s.handleTriggerInspection)
	mux.HandleFunc("GET /api/inspections/{id}", s.handleInspectionRun)

	mux.HandleFunc("GET /api/tasks", s.handleListTasks)
	mux.HandleFunc("GET /api/tasks/{kind}/{id}", s.handleGetTask)
	mux.HandleFunc("POST /api/tasks/{kind}/{id}/stop", s.handleStopTask)
	mux.HandleFunc("POST /api/offline/parse", s.handleOfflineParse)
	mux.HandleFunc("POST /api/offline", s.handleSubmitOffline)
	mux.HandleFunc("GET /api/offline/active", s.handleOfflineActive)
	mux.HandleFunc("GET /api/offline/{id}", s.handleGetOffline)
	mux.HandleFunc("POST /api/offline/{id}/actions", s.handleOfflineAction)

	mux.HandleFunc("GET /api/notifications", s.handleListNotifications)
	mux.HandleFunc("DELETE /api/notifications", s.handleDeleteNotifications)
	mux.HandleFunc("POST /api/notifications/read", s.handleMarkNotificationsRead)
	mux.HandleFunc("GET /api/notifications/unread-count", s.handleUnreadNotificationCount)

	mux.HandleFunc("GET /api/plugins", s.handleListPlugins)
	mux.HandleFunc("POST /api/plugins/install", s.handleInstallPlugin)
	mux.HandleFunc("POST /api/plugins/upload", s.handleInstallPlugin)
	mux.HandleFunc("GET /api/plugins/developer-mode", s.handleDeveloperMode)
	mux.HandleFunc("PATCH /api/plugins/developer-mode", s.handleDeveloperMode)
	mux.HandleFunc("GET /api/plugins/repositories", s.handleListRepositories)
	mux.HandleFunc("PUT /api/plugins/market-settings", s.handleUpdateMarketSettings)
	mux.HandleFunc("POST /api/plugins/repositories", s.handleAddRepository)
	mux.HandleFunc("POST /api/plugins/repositories/install", s.handleInstallRepositoryPlugin)
	mux.HandleFunc("GET /api/plugins/install-progress", s.handlePluginInstallProgress)
	mux.HandleFunc("POST /api/plugins/repositories/{id}", s.handleFetchRepositoryPlugins)
	mux.HandleFunc("DELETE /api/plugins/repositories/{id}", s.handleDeleteRepository)
	mux.HandleFunc("GET /api/plugins/repositories/{id}/icon", s.handleRepositoryIcon)
	mux.HandleFunc("/api/plugins/", s.handlePluginRouter)
	mux.Handle("/", s.handleStatic())

	handler := recoverMiddleware(s.logger, securityHeaders(mux))
	if s.Desktop != nil {
		handler = s.desktopGuard(handler)
	}
	return handler
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]any{"code": code, "message": message},
	})
}

func decodeJSON(r *http.Request, target any) error {
	decoder := json.NewDecoder(io.LimitReader(r.Body, 4<<20))
	decoder.DisallowUnknownFields()
	return decoder.Decode(target)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := contextWithTimeout(r, 3*time.Second)
	defer cancel()
	database := "ok"
	status := http.StatusOK
	ok := true
	if err := s.store.Ping(ctx); err != nil {
		database = err.Error()
		status = http.StatusServiceUnavailable
		ok = false
	}
	writeJSON(w, status, map[string]any{
		"ok":                ok,
		"database":          database,
		"dialect":           s.store.Dialect,
		"version":           version.Version,
		"buildChannel":      version.BuildChannel,
		"buildChannelLabel": version.ChannelLabel(),
		"desktop":           s.Desktop != nil,
		"time":              time.Now().UTC(),
	})
}
