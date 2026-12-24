//go:build windows

package desktophost

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"github.com/zolanx/drivevision/internal/api"
	"github.com/zolanx/drivevision/internal/appruntime"
	"github.com/zolanx/drivevision/internal/backup"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/desktop"
	"github.com/zolanx/drivevision/internal/diagnostics"
	"github.com/zolanx/drivevision/internal/domain"
)

const (
	appTitle            = "盘影"
	singleInstanceID    = "com.zolanx.drivevision.desktop"
	autostartIdentifier = "DriveVision"
	autostartArgument   = "--autostart"
)

type host struct {
	app       *application.App
	dataDir   string
	bootstrap *desktop.Bootstrap
	desktop   *api.DesktopMode

	mu           sync.Mutex
	window       *application.WebviewWindow
	runtime      *appruntime.Runtime
	cfg          *config.Config
	logger       *slog.Logger
	pendingFocus bool
	windowCfg    desktop.WindowState
	closeHinted  bool

	windowLoaded bool
	pendingRoute string

	notifier      *notifications.NotificationService
	notifMu       sync.Mutex
	notifPrefs    desktop.NotificationPrefs
	notifReady    bool
	pendingNative []desktop.ForegroundNotification
	foreground    desktop.ForegroundQueue
}

func Run() error {
	dataDir, err := config.DesktopDataDir()
	if err != nil {
		return err
	}
	desktopCfg, err := desktop.LoadConfig(dataDir)
	if err != nil {
		desktopCfg = desktop.DefaultConfig()
	}
	cfg, err := config.LoadDesktop(dataDir)
	if err != nil {
		return err
	}
	cfg.Addr = desktop.Addr(desktopCfg.Port)
	bootstrap, err := desktop.NewBootstrap(desktop.BootstrapTTL)
	if err != nil {
		return err
	}

	h := &host{
		dataDir:     dataDir,
		cfg:         cfg,
		bootstrap:   bootstrap,
		windowCfg:   desktopCfg.Window,
		closeHinted: desktopCfg.CloseHintShown,
		notifPrefs:  desktopCfg.Notifications,
	}
	h.desktop = &api.DesktopMode{
		Bootstrap:       bootstrap,
		OnPortChanged:   h.rebind,
		AutostartStatus: h.autostartStatus,
		SetAutostart:    h.setAutostart,
		PickFolder:      h.pickFolder,
		NotificationPrefs: func() (desktop.NotificationPrefs, error) {
			return h.notificationPrefs(), nil
		},
		SetNotificationPrefs:      h.setNotificationPrefs,
		ForegroundNotifications:   h.foregroundNotifications,
		PickBackupDestination:     h.pickBackupDestination,
		PickRestoreFile:           h.pickRestoreFile,
		ApplyRestore:              h.applyRestore,
		PickDiagnosticDestination: h.pickDiagnosticDestination,
		DiagnosticSecrets:         h.diagnosticSecrets,
	}

	notifier := notifications.New()
	app := application.New(application.Options{
		Name:        "DriveVision",
		Description: "盘影 DriveVision",
		Services: []application.Service{
			application.NewService(notifier),
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: singleInstanceID,
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				h.focusWindow()
			},
			ExitCode: 0,
		},
		OnShutdown: func() {
			h.shutdown()
		},
		ShouldQuit: func() bool {
			return h.confirmQuit()
		},
	})
	h.app = app
	h.notifier = notifier
	notifier.OnNotificationResponse(h.handleNotificationClick)
	app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		h.flushPendingNativeNotifications()
	})
	h.setupTray()

	autostartLaunch := isAutostartLaunch(os.Args[1:])
	startErr := h.startRuntime(h.addr())
	if startErr == nil {
		h.mu.Lock()
		showWindow := !autostartLaunch || h.pendingFocus
		h.mu.Unlock()
		if showWindow {
			h.openMainWindow("")
		}
	} else if isAddrInUse(startErr) {
		app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
			go h.showPortConflictDialog()
		})
	} else {
		app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
			go func() {
				h.showErrorDialog("盘影无法启动", startErr.Error())
				h.app.Quit()
			}()
		})
	}

	runErr := app.Run()
	h.shutdown()
	return runErr
}

func (h *host) addr() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.cfg.Addr
}

func (h *host) setAddr(addr string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.cfg.Addr = addr
}

func (h *host) startRuntime(addr string) error {
	fresh, err := config.LoadDesktop(h.dataDir)
	if err != nil {
		return err
	}
	cfg := *fresh
	cfg.Addr = addr

	logger, logFile, err := newLogger(&cfg)
	if err != nil {
		return err
	}
	runtime := appruntime.New(appruntime.Options{
		Config:  &cfg,
		Logger:  logger,
		LogFile: logFile,
		Desktop: h.desktop,
		Notify: func(view domain.NotificationView) {
			go h.handleNotification(view)
		},
	})
	startCtx, startCancel := context.WithTimeout(context.Background(), 5*time.Minute)
	err = runtime.Start(startCtx)
	startCancel()
	if err != nil {
		return err
	}
	readyCtx, readyCancel := context.WithTimeout(context.Background(), 10*time.Second)
	err = runtime.Ready(readyCtx)
	readyCancel()
	if err != nil {
		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
		_ = runtime.Shutdown(shutdownCtx)
		shutdownCancel()
		return err
	}

	h.mu.Lock()
	h.runtime = runtime
	h.cfg = &cfg
	h.logger = logger
	h.mu.Unlock()

	go func() {
		if waitErr := runtime.Wait(context.Background()); waitErr != nil {
			logger.Error("desktop runtime stopped", "error", waitErr)
			h.app.Quit()
		}
	}()
	return nil
}

func (h *host) stopRuntime(timeout time.Duration) {
	h.mu.Lock()
	runtime := h.runtime
	h.runtime = nil
	logger := h.logger
	h.mu.Unlock()
	if runtime == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if err := runtime.Shutdown(ctx); err != nil && logger != nil {
		logger.Error("shutdown desktop runtime", "error", err)
	}
}

func (h *host) shutdown() {
	h.stopRuntime(60 * time.Second)
}

func (h *host) rebind(port int) {
	h.stopRuntime(15 * time.Second)
	if err := h.startRuntime(desktop.Addr(port)); err != nil {
		h.mu.Lock()
		logger := h.logger
		h.mu.Unlock()
		if logger != nil {
			logger.Error("rebind desktop runtime", "port", port, "error", err)
		}
		h.showErrorDialog("盘影无法切换端口", err.Error())
		return
	}
	h.mu.Lock()
	window := h.window
	h.mu.Unlock()
	if window != nil {
		window.SetURL(desktop.BaseURL(port) + "/")
	}
}

func (h *host) openMainWindow(next string) {
	h.mu.Lock()
	runtime := h.runtime
	state := h.windowCfg
	h.mu.Unlock()
	if runtime == nil {
		return
	}
	if err := h.bootstrap.Refresh(); err != nil {
		h.logNotificationError("refresh desktop bootstrap code", err)
		return
	}
	bootstrapURL := runtime.BaseURL() + "/desktop/bootstrap?code=" + url.QueryEscape(h.bootstrap.Code())
	if next != "" {
		bootstrapURL += "&next=" + url.QueryEscape(next)
	}
	options := application.WebviewWindowOptions{
		Name:      "main",
		Title:     appTitle,
		Width:     1280,
		Height:    800,
		MinWidth:  960,
		MinHeight: 640,
		URL:       bootstrapURL,
	}
	if state.HasBounds && state.Width >= 960 && state.Height >= 640 {
		options.Width = state.Width
		options.Height = state.Height
		options.X = state.X
		options.Y = state.Y
		options.InitialPosition = application.WindowXY
	}
	created := h.app.Window.NewWithOptions(options)
	created.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		e.Cancel()
		h.hideToTray()
	})
	created.OnWindowEvent(events.Windows.WebViewNavigationCompleted, func(*application.WindowEvent) {
		h.onWindowNavigated()
	})
	if state.Maximised {
		created.Maximise()
	}
	h.mu.Lock()
	h.window = created
	h.windowLoaded = false
	focus := h.pendingFocus
	h.pendingFocus = false
	h.mu.Unlock()
	if focus {
		h.showMainWindow()
	}
}

func (h *host) focusWindow() {
	h.showMainWindow()
}

func (h *host) setupTray() {
	tray := h.app.SystemTray.New()
	tray.SetTooltip(appTitle)
	menu := h.app.NewMenu()
	menu.Add("打开盘影").OnClick(func(*application.Context) { h.showMainWindow() })
	menu.Add("退出").OnClick(func(*application.Context) { h.app.Quit() })
	tray.SetMenu(menu)
	tray.OnClick(func() { h.showMainWindow() })
}

func (h *host) showMainWindow() {
	h.mu.Lock()
	window := h.window
	runtime := h.runtime
	h.mu.Unlock()
	if window == nil {
		if runtime == nil {
			h.mu.Lock()
			h.pendingFocus = true
			h.mu.Unlock()
			return
		}
		h.openMainWindow("")
		return
	}
	if window.IsMinimised() {
		window.UnMinimise()
	}
	window.Show()
	window.Focus()
}

func isAutostartLaunch(args []string) bool {
	for _, arg := range args {
		if arg == autostartArgument {
			return true
		}
	}
	return false
}

func (h *host) autostartStatus() (bool, error) {
	return h.app.Autostart.IsEnabled()
}

func (h *host) setAutostart(enabled bool) error {
	if enabled {
		return h.app.Autostart.EnableWithOptions(application.AutostartOptions{
			Identifier: autostartIdentifier,
			Arguments:  []string{autostartArgument},
		})
	}
	return h.app.Autostart.Disable()
}

func (h *host) pickFolder() (string, error) {
	return h.app.Dialog.OpenFile().
		CanChooseFiles(false).
		CanChooseDirectories(true).
		SetTitle("选择 STRM 根目录").
		PromptForSingleSelection()
}

func (h *host) pickBackupDestination() (string, error) {
	defaultName := "drivevision-" + time.Now().Format("20060102-150405") + backup.BackupExtension
	dialog := h.app.Dialog.SaveFile()
	dialog.SetOptions(&application.SaveFileDialogOptions{
		Title:                "保存加密备份",
		Filename:             defaultName,
		ButtonText:           "保存备份",
		CanCreateDirectories: true,
		Filters: []application.FileFilter{{
			DisplayName: "盘影加密备份 (*.dvbackup)",
			Pattern:     "*" + backup.BackupExtension,
		}},
	})
	return dialog.PromptForSingleSelection()
}

func (h *host) pickRestoreFile() (string, error) {
	return h.app.Dialog.OpenFile().
		CanChooseFiles(true).
		CanChooseDirectories(false).
		AddFilter("盘影加密备份 (*.dvbackup)", "*"+backup.BackupExtension).
		SetTitle("选择要恢复的备份").
		PromptForSingleSelection()
}

func (h *host) pickDiagnosticDestination() (string, error) {
	defaultName := "drivevision-diagnostics-" + time.Now().Format("20060102-150405") + diagnostics.ZipExtension
	dialog := h.app.Dialog.SaveFile()
	dialog.SetOptions(&application.SaveFileDialogOptions{
		Title:                "保存诊断包",
		Filename:             defaultName,
		ButtonText:           "保存诊断包",
		CanCreateDirectories: true,
		Filters: []application.FileFilter{{
			DisplayName: "诊断包 (*.zip)",
			Pattern:     "*" + diagnostics.ZipExtension,
		}},
	})
	return dialog.PromptForSingleSelection()
}

func (h *host) diagnosticSecrets() []string {
	return []string{h.bootstrap.Code()}
}

func (h *host) hideToTray() {
	h.saveWindowState()
	h.mu.Lock()
	window := h.window
	showHint := !h.closeHinted
	h.mu.Unlock()
	if window != nil {
		window.Hide()
	}
	if showHint {
		h.showCloseHint()
	}
}

func (h *host) saveWindowState() {
	h.mu.Lock()
	window := h.window
	previous := h.windowCfg
	h.mu.Unlock()
	if window == nil {
		return
	}
	state := previous
	if window.IsMaximised() {
		state.Maximised = true
	} else {
		width, height := window.Size()
		x, y := window.Position()
		state = desktop.WindowState{HasBounds: true, Width: width, Height: height, X: x, Y: y}
	}
	if state == previous {
		return
	}
	h.mu.Lock()
	h.windowCfg = state
	h.mu.Unlock()
	_ = desktop.SaveWindowState(h.dataDir, state)
}

func (h *host) showCloseHint() {
	h.app.Dialog.Info().
		SetTitle("盘影").
		SetMessage("盘影仍在托盘运行。\n\n点击托盘图标可重新打开窗口；右键托盘图标可退出盘影。").
		Show()
	h.mu.Lock()
	h.closeHinted = true
	h.mu.Unlock()
	_ = desktop.MarkCloseHintShown(h.dataDir)
}

func (h *host) confirmQuit() bool {
	running := h.runningTasks()
	if running == 0 {
		return true
	}
	result := make(chan bool, 1)
	message := fmt.Sprintf(
		"当前有 %d 个任务正在运行。\n\n退出后将停止接收新请求并等待任务结束：可恢复的巡检任务下次启动会继续，其余任务会标记为中断。是否退出？",
		running,
	)
	dialog := h.app.Dialog.Question().SetTitle("退出盘影").SetMessage(message)
	quit := dialog.AddButton("退出")
	cancel := dialog.AddButton("取消")
	dialog.SetDefaultButton(cancel)
	dialog.SetCancelButton(cancel)
	quit.OnClick(func() { result <- true })
	cancel.OnClick(func() { result <- false })
	dialog.Show()
	select {
	case value := <-result:
		return value
	default:
		return false
	}
}

func (h *host) runningTasks() int64 {
	h.mu.Lock()
	runtime := h.runtime
	h.mu.Unlock()
	if runtime == nil {
		return 0
	}
	service := runtime.Service()
	if service == nil {
		return 0
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	count, err := service.CountRunningTasks(ctx)
	if err != nil {
		return 0
	}
	return count
}

func (h *host) retryStart() {
	if cfg, err := desktop.LoadConfig(h.dataDir); err == nil {
		h.setAddr(desktop.Addr(cfg.Port))
	}
	if err := h.startRuntime(h.addr()); err != nil {
		if isAddrInUse(err) {
			h.showPortConflictDialog()
			return
		}
		h.showErrorDialog("盘影无法启动", err.Error())
		return
	}
	h.openMainWindow("")
}

func (h *host) showPortConflictDialog() {
	port, _ := desktop.PortFromAddr(h.addr())
	message := fmt.Sprintf(
		"本地端口 %d 已被其他程序占用，盘影无法启动。\n\n关闭占用该端口的程序后点击“重试”，或修改盘影的本地端口。",
		port,
	)
	dialog := h.app.Dialog.Question().SetTitle("盘影无法启动").SetMessage(message)
	retry := dialog.AddButton("重试")
	change := dialog.AddButton("修改端口")
	quit := dialog.AddButton("退出")
	dialog.SetDefaultButton(retry)
	dialog.SetCancelButton(quit)
	retry.OnClick(func() { go h.retryStart() })
	change.OnClick(func() { go h.changePortFromDialog() })
	quit.OnClick(func() { go h.app.Quit() })
	dialog.Show()
}

func (h *host) changePortFromDialog() {
	current, _ := desktop.PortFromAddr(h.addr())
	text, ok := promptPort(current)
	if !ok {
		h.showPortConflictDialog()
		return
	}
	port, err := strconv.Atoi(strings.TrimSpace(text))
	if err != nil || desktop.ValidatePort(port) != nil {
		h.showErrorDialog("端口无效", "请输入 1–65535 之间的端口号。")
		h.showPortConflictDialog()
		return
	}
	if port == current {
		h.showErrorDialog("端口未变化", "请输入一个不同的端口号。")
		h.showPortConflictDialog()
		return
	}
	if !desktop.PortAvailable(port) {
		h.showErrorDialog("端口被占用", fmt.Sprintf("端口 %d 已被占用，请换一个端口。", port))
		h.showPortConflictDialog()
		return
	}
	if !h.confirmPortChange(port) {
		h.showPortConflictDialog()
		return
	}
	if err := desktop.SavePort(h.dataDir, port); err != nil {
		h.showErrorDialog("保存端口失败", err.Error())
		h.showPortConflictDialog()
		return
	}
	h.setAddr(desktop.Addr(port))
	h.retryStart()
}

func (h *host) confirmPortChange(port int) bool {
	result := make(chan bool, 1)
	message := fmt.Sprintf(
		"将本地端口修改为 %d 后，需要重新生成全部 STRM 文件，旧 .strm 将指向新地址。\n\n是否继续？",
		port,
	)
	dialog := h.app.Dialog.Question().SetTitle("修改端口").SetMessage(message)
	confirm := dialog.AddButton("修改并重建 STRM")
	cancel := dialog.AddButton("取消")
	dialog.SetDefaultButton(confirm)
	dialog.SetCancelButton(cancel)
	confirm.OnClick(func() { result <- true })
	cancel.OnClick(func() { result <- false })
	dialog.Show()
	select {
	case value := <-result:
		return value
	default:
		return false
	}
}

func (h *host) showErrorDialog(title, message string) {
	h.app.Dialog.Error().SetTitle(title).SetMessage(message).Show()
}

func promptPort(current int) (string, bool) {
	script := fmt.Sprintf(
		"Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.Interaction]::InputBox('请输入新的本地端口（1-65535）','修改端口','%d')",
		current,
	)
	command := exec.Command("powershell.exe", "-NoProfile", "-STA", "-Command", script)
	output, err := command.Output()
	if err != nil {
		return "", false
	}
	text := strings.TrimSpace(string(output))
	if text == "" {
		return "", false
	}
	return text, true
}

func isAddrInUse(err error) bool {
	if errors.Is(err, syscall.EADDRINUSE) {
		return true
	}
	text := strings.ToLower(err.Error())
	return strings.Contains(text, "only one usage of each socket address") ||
		strings.Contains(text, "address already in use")
}

func (h *host) notificationPrefs() desktop.NotificationPrefs {
	h.notifMu.Lock()
	defer h.notifMu.Unlock()
	return h.notifPrefs
}

func (h *host) setNotificationPrefs(prefs desktop.NotificationPrefs) error {
	if err := desktop.SaveNotificationPrefs(h.dataDir, prefs); err != nil {
		return err
	}
	h.notifMu.Lock()
	h.notifPrefs = prefs
	h.notifMu.Unlock()
	return nil
}

func (h *host) foregroundNotifications(after int64) ([]desktop.ForegroundNotification, int64) {
	return h.foreground.Since(after)
}

func (h *host) handleNotification(view domain.NotificationView) {
	if !desktop.NotificationWanted(h.notificationPrefs(), view.EventCode, view.Severity) {
		return
	}
	linkPath := ""
	if view.LinkPath != nil {
		linkPath = *view.LinkPath
	}
	item := desktop.ForegroundNotification{
		ID: view.ID, EventCode: view.EventCode, Severity: view.Severity,
		Title: view.Title, Body: view.Body, LinkPath: linkPath, CreatedAt: view.CreatedAt,
	}
	h.notifMu.Lock()
	if !h.notifReady {
		h.pendingNative = append(h.pendingNative, item)
		h.notifMu.Unlock()
		return
	}
	h.notifMu.Unlock()
	if h.windowFocused() {
		h.foreground.Add(item)
		return
	}
	h.sendNativeNotification(item)
}

func (h *host) flushPendingNativeNotifications() {
	h.notifMu.Lock()
	h.notifReady = true
	pending := h.pendingNative
	h.pendingNative = nil
	h.notifMu.Unlock()
	for _, item := range pending {
		if h.windowFocused() {
			h.foreground.Add(item)
			continue
		}
		h.sendNativeNotification(item)
	}
}

func (h *host) windowFocused() bool {
	h.mu.Lock()
	window := h.window
	h.mu.Unlock()
	return window != nil && window.IsFocused()
}

func (h *host) sendNativeNotification(item desktop.ForegroundNotification) {
	if h.notifier == nil {
		return
	}
	options := notifications.NotificationOptions{
		ID:    fmt.Sprintf("drivevision-%d", item.ID),
		Title: item.Title,
		Body:  item.Body,
		Data: map[string]any{
			"notificationId": item.ID,
			"linkPath":       item.LinkPath,
		},
	}
	if item.Severity == "info" {
		options.InterruptionLevel = notifications.InterruptionLevelPassive
	}
	if err := h.notifier.SendNotification(options); err != nil {
		h.logNotificationError("send Windows notification", err)
	}
}

func (h *host) handleNotificationClick(result notifications.NotificationResult) {
	if result.Error != nil {
		h.logNotificationError("decode Windows notification click", result.Error)
		return
	}
	path := "/notifications"
	if raw, ok := result.Response.UserInfo["linkPath"].(string); ok {
		path = desktop.SafeLocalPath(raw, "/notifications")
	}
	h.openFromNotification(path)
}

func (h *host) openFromNotification(path string) {
	h.mu.Lock()
	runtime := h.runtime
	window := h.window
	loaded := h.windowLoaded
	if window != nil && !loaded {
		h.pendingRoute = path
	}
	h.mu.Unlock()
	if runtime == nil {
		return
	}
	if window == nil {
		h.openMainWindow(path)
		return
	}
	h.showMainWindow()
	if loaded {
		h.navigateTo(window, path)
	}
}

func (h *host) onWindowNavigated() {
	h.mu.Lock()
	h.windowLoaded = true
	route := h.pendingRoute
	h.pendingRoute = ""
	window := h.window
	h.mu.Unlock()
	if route != "" && window != nil {
		h.navigateTo(window, route)
	}
}

func (h *host) navigateTo(window *application.WebviewWindow, path string) {
	window.ExecJS("window.location.assign(" + strconv.Quote(path) + ");")
}

func (h *host) logNotificationError(message string, err error) {
	h.mu.Lock()
	logger := h.logger
	h.mu.Unlock()
	if logger != nil {
		logger.Warn(message, "error", err)
	}
}

func (h *host) restorePaths() backup.RestorePaths {
	h.mu.Lock()
	cfg := *h.cfg
	h.mu.Unlock()
	return backup.RestorePaths{
		DataDir:       cfg.DataDir,
		SQLitePath:    cfg.SQLitePath,
		SecretKeyPath: cfg.SecretKeyPath,
		AvatarDir:     cfg.AvatarDir,
		PluginDir:     cfg.PluginDir,
	}
}

func (h *host) applyRestore(stagedDir string) {
	defer os.RemoveAll(stagedDir)
	paths := h.restorePaths()
	h.stopRuntime(60 * time.Second)

	snapshotDir, err := backup.SnapshotCurrent(paths)
	if err != nil {
		h.logNotificationError("snapshot current data before restore", err)
		h.recoverAfterRestoreFailure("恢复失败", "创建恢复前快照失败，未修改当前数据："+err.Error())
		return
	}
	if err := backup.ApplyStaged(context.Background(), stagedDir, paths); err != nil {
		h.logNotificationError("apply staged restore", err)
		rollbackErr := backup.Rollback(snapshotDir, paths)
		if rollbackErr != nil {
			h.logNotificationError("rollback after failed restore", rollbackErr)
			h.recoverAfterRestoreFailure(
				"恢复失败",
				fmt.Sprintf("恢复失败：%v\n\n自动回滚也失败：%v\n\n恢复前快照位于：%s", err, rollbackErr, snapshotDir),
			)
			return
		}
		h.recoverAfterRestoreFailure(
			"恢复失败",
			fmt.Sprintf("恢复失败：%v\n\n已从恢复前快照自动回滚，当前数据未改变。\n快照位于：%s", err, snapshotDir),
		)
		return
	}
	if err := h.startRuntime(h.addr()); err != nil {
		h.logNotificationError("start runtime after restore", err)
		rollbackErr := backup.Rollback(snapshotDir, paths)
		if rollbackErr != nil {
			h.logNotificationError("rollback after restore start failure", rollbackErr)
			h.showErrorDialog(
				"恢复失败",
				fmt.Sprintf("恢复后的数据无法启动：%v\n\n自动回滚也失败：%v\n\n恢复前快照位于：%s", err, rollbackErr, snapshotDir),
			)
			return
		}
		if restartErr := h.startRuntime(h.addr()); restartErr != nil {
			h.logNotificationError("restart runtime after rollback", restartErr)
			h.showErrorDialog(
				"恢复失败",
				fmt.Sprintf("恢复失败且应用无法重新启动：%v\n\n恢复前快照位于：%s", restartErr, snapshotDir),
			)
			return
		}
		h.reloadWindow()
		h.showErrorDialog(
			"恢复失败",
			fmt.Sprintf("恢复后的数据无法启动：%v\n\n已自动回滚到恢复前的数据。", err),
		)
		return
	}
	h.reloadWindow()
}

func (h *host) recoverAfterRestoreFailure(title, message string) {
	if err := h.startRuntime(h.addr()); err != nil {
		h.logNotificationError("restart runtime after restore failure", err)
		h.showErrorDialog(title, message+"\n\n盘影无法重新启动："+err.Error())
		return
	}
	h.reloadWindow()
	h.showErrorDialog(title, message)
}

func (h *host) reloadWindow() {
	h.mu.Lock()
	runtime := h.runtime
	window := h.window
	h.mu.Unlock()
	if runtime == nil {
		return
	}
	if window == nil {
		h.openMainWindow("")
		return
	}
	if err := h.bootstrap.Refresh(); err != nil {
		h.logNotificationError("refresh desktop bootstrap code", err)
		return
	}
	h.mu.Lock()
	h.windowLoaded = false
	h.mu.Unlock()
	h.showMainWindow()
	window.SetURL(runtime.BaseURL() + "/desktop/bootstrap?code=" + url.QueryEscape(h.bootstrap.Code()))
}
