package appruntime

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/zolanx/drivevision/internal/api"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/instance"
	"github.com/zolanx/drivevision/internal/plugins"
	"github.com/zolanx/drivevision/internal/scheduler"
	"github.com/zolanx/drivevision/internal/store"
	"github.com/zolanx/drivevision/internal/taskgroup"
)

var (
	ErrNotStarted = errors.New("runtime not started")
	ErrStarted    = errors.New("runtime already started")
	ErrStopped    = errors.New("runtime stopped")
)

type Options struct {
	Config  *config.Config
	Logger  *slog.Logger
	LogFile io.Closer
	Desktop *api.DesktopMode
	Notify  func(domain.NotificationView)
}

type Runtime struct {
	cfg     *config.Config
	logger  *slog.Logger
	logFile io.Closer
	desktop *api.DesktopMode
	notify  func(domain.NotificationView)

	lifecycleMu  sync.Mutex
	mu           sync.Mutex
	started      bool
	stopped      bool
	listener     net.Listener
	server       *http.Server
	tasks        *taskgroup.Group
	done         chan struct{}
	serveErr     error
	shutdownDone bool

	resourceMu    sync.Mutex
	lock          *instance.Lock
	db            *store.Store
	pluginRuntime *plugins.Runtime
	service       *domain.Service
	manager       *plugins.Manager
}

func New(opts Options) *Runtime {
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	return &Runtime{
		cfg:     opts.Config,
		logger:  logger,
		logFile: opts.LogFile,
		desktop: opts.Desktop,
		notify:  opts.Notify,
	}
}

func (r *Runtime) Start(ctx context.Context) (err error) {
	r.lifecycleMu.Lock()
	defer r.lifecycleMu.Unlock()
	if ctx == nil {
		ctx = context.Background()
	}
	if r.cfg == nil {
		return errors.New("runtime config is required")
	}

	r.mu.Lock()
	if r.started {
		r.mu.Unlock()
		return ErrStarted
	}
	if r.stopped {
		r.mu.Unlock()
		return ErrStopped
	}
	r.started = true
	r.tasks = taskgroup.New(context.Background())
	r.mu.Unlock()

	defer func() {
		if err == nil {
			return
		}
		if r.tasks != nil {
			r.tasks.Cancel()
		}
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		_ = r.closeResources(cleanupCtx)
		cancel()
		r.mu.Lock()
		r.started = false
		r.stopped = true
		r.mu.Unlock()
	}()

	if err = r.initialize(ctx); err != nil {
		return err
	}

	listener, err := net.Listen("tcp", r.cfg.Addr)
	if err != nil {
		return fmt.Errorf("listen %s: %w", r.cfg.Addr, err)
	}
	if r.desktop != nil {
		r.cfg.Addr = listener.Addr().String()
		r.syncDesktopBaseURL(ctx)
	}

	done := make(chan struct{})
	r.mu.Lock()
	r.listener = listener
	r.done = done
	server := r.server
	r.mu.Unlock()

	r.logger.Info("server started", "addr", listener.Addr().String(), "data", r.cfg.DataDir, "dialect", r.db.Dialect)
	go func() {
		serveErr := server.Serve(listener)
		if serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			r.mu.Lock()
			r.serveErr = serveErr
			r.mu.Unlock()
		}
		close(done)
	}()

	sched := scheduler.New(r.service, r.manager, r.logger)
	sched.Tasks = r.tasks
	sched.Start(r.tasks.Context())
	return nil
}

func (r *Runtime) Ready(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	r.mu.Lock()
	started := r.started
	stopped := r.stopped
	done := r.done
	baseURL := r.baseURLLocked()
	r.mu.Unlock()
	if !started || done == nil {
		return ErrNotStarted
	}
	if stopped {
		return ErrStopped
	}

	client := &http.Client{Timeout: 2 * time.Second}
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for {
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/api/health", nil)
		if err != nil {
			return err
		}
		response, requestErr := client.Do(request)
		if requestErr == nil {
			_, _ = io.Copy(io.Discard, response.Body)
			_ = response.Body.Close()
			if response.StatusCode == http.StatusOK {
				return nil
			}
		}

		select {
		case <-ctx.Done():
			return fmt.Errorf("runtime not ready: %w", ctx.Err())
		case <-done:
			r.mu.Lock()
			serveErr := r.serveErr
			stopped = r.stopped
			r.mu.Unlock()
			if serveErr != nil {
				return fmt.Errorf("serve: %w", serveErr)
			}
			if stopped {
				return ErrStopped
			}
			return errors.New("runtime stopped before ready")
		case <-ticker.C:
		}
	}
}

func (r *Runtime) Wait(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	r.mu.Lock()
	started := r.started
	done := r.done
	r.mu.Unlock()
	if !started || done == nil {
		return ErrNotStarted
	}
	select {
	case <-done:
		r.mu.Lock()
		serveErr := r.serveErr
		r.mu.Unlock()
		if serveErr != nil {
			return fmt.Errorf("serve: %w", serveErr)
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (r *Runtime) Shutdown(ctx context.Context) error {
	r.lifecycleMu.Lock()
	defer r.lifecycleMu.Unlock()
	if ctx == nil {
		ctx = context.Background()
	}
	r.mu.Lock()
	if r.shutdownDone {
		r.mu.Unlock()
		return nil
	}
	r.mu.Unlock()
	err := r.shutdown(ctx)
	if err == nil {
		r.mu.Lock()
		r.shutdownDone = true
		r.mu.Unlock()
	}
	return err
}

func (r *Runtime) shutdown(ctx context.Context) error {
	r.mu.Lock()
	started := r.started
	r.stopped = true
	tasks := r.tasks
	server := r.server
	done := r.done
	r.mu.Unlock()

	if !started {
		return r.closeResources(ctx)
	}

	if service := r.Service(); service != nil {
		service.BeginShutdown()
	}
	var serverDone chan error
	if server != nil {
		serverDone = make(chan error, 1)
		go func() { serverDone <- server.Shutdown(ctx) }()
	}
	if tasks != nil {
		tasks.Cancel()
	}
	if serverDone != nil {
		if err := <-serverDone; err != nil {
			return fmt.Errorf("shutdown http: %w", err)
		}
	}
	if done != nil {
		select {
		case <-done:
		case <-ctx.Done():
			return fmt.Errorf("wait http server: %w", ctx.Err())
		}
	}
	if tasks != nil {
		if err := tasks.Wait(ctx); err != nil {
			return fmt.Errorf("wait background tasks: %w", err)
		}
	}
	if err := r.closeResources(ctx); err != nil {
		return err
	}
	return nil
}

func (r *Runtime) Addr() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.listener != nil {
		return r.listener.Addr().String()
	}
	if r.cfg == nil {
		return ""
	}
	return r.cfg.Addr
}

// Service returns the initialized domain service.
func (r *Runtime) Service() *domain.Service {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.service
}

func (r *Runtime) syncDesktopBaseURL(ctx context.Context) {
	service := r.Service()
	if service == nil {
		return
	}
	baseURL := "http://" + r.cfg.Addr
	settings, err := service.GetSettings(ctx)
	if err != nil {
		r.logger.Warn("load settings for desktop base url", "error", err)
		return
	}
	if strings.TrimRight(settings.AppBaseURL, "/") == baseURL {
		return
	}
	if _, err := service.UpdateAppBaseURL(ctx, baseURL); err != nil {
		r.logger.Warn("update desktop base url", "error", err)
	}
}

func (r *Runtime) BaseURL() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.baseURLLocked()
}

func (r *Runtime) baseURLLocked() string {
	addr := ""
	if r.listener != nil {
		addr = r.listener.Addr().String()
	} else if r.cfg != nil {
		addr = r.cfg.Addr
	}
	return "http://" + loopbackAddr(addr)
}

func (r *Runtime) closeResources(ctx context.Context) error {
	r.resourceMu.Lock()
	pluginRuntime := r.pluginRuntime
	r.pluginRuntime = nil
	db := r.db
	r.db = nil
	lock := r.lock
	r.lock = nil
	logFile := r.logFile
	r.logFile = nil
	r.resourceMu.Unlock()

	var errs []error
	if pluginRuntime != nil {
		if err := pluginRuntime.Close(ctx); err != nil {
			errs = append(errs, fmt.Errorf("close plugin runtime: %w", err))
		}
	}
	if db != nil {
		if err := db.Close(); err != nil {
			errs = append(errs, fmt.Errorf("close store: %w", err))
		}
	}
	if lock != nil {
		lock.Close()
	}
	if logFile != nil {
		if err := logFile.Close(); err != nil {
			errs = append(errs, fmt.Errorf("close log: %w", err))
		}
	}
	return errors.Join(errs...)
}

func loopbackAddr(addr string) string {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return addr
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	return net.JoinHostPort(host, port)
}
