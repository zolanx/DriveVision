package scheduler

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/robfig/cron/v3"
	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/plugins"
	"github.com/zolanx/drivevision/internal/store"
	"github.com/zolanx/drivevision/internal/taskgroup"
)

type Scheduler struct {
	service *domain.Service
	plugins *plugins.Manager
	logger  *slog.Logger
	lastRun map[string]string
	cronAt  map[string]time.Time
	cron    map[string]cron.Schedule
	cronSrc map[string]string
	Tasks   *taskgroup.Group
}

func New(service *domain.Service, manager *plugins.Manager, logger *slog.Logger) *Scheduler {
	if logger == nil {
		logger = slog.Default()
	}
	return &Scheduler{
		service: service, plugins: manager, logger: logger,
		lastRun: map[string]string{}, cronAt: map[string]time.Time{},
		cron: map[string]cron.Schedule{}, cronSrc: map[string]string{},
	}
}

func (s *Scheduler) Start(ctx context.Context) {
	s.service.ResumeInspections(ctx)
	s.tick(ctx)
	go s.runOfflineLoop(ctx)
	run := func(taskCtx context.Context) {
		ticker := time.NewTicker(60 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-taskCtx.Done():
				return
			case <-ticker.C:
				s.tick(taskCtx)
			}
		}
	}
	if s.Tasks != nil {
		if err := s.Tasks.Go(run); err != nil {
			s.logger.Warn("scheduler ticker not started", "error", err)
		}
		return
	}
	go run(ctx)
}

func (s *Scheduler) runOfflineLoop(ctx context.Context) {
	run := func() {
		if err := s.service.RunOfflineOnce(ctx); err != nil {
			s.logger.Warn("offline download tick failed", "error", err)
		}
	}
	run()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			run()
		}
	}
}

func (s *Scheduler) tick(ctx context.Context) {
	owner := fmt.Sprintf("scheduler-%d", time.Now().Unix())
	acquired, err := s.service.Store.AcquireLock(ctx, "scheduler", owner, 55*time.Second)
	if err != nil || !acquired {
		return
	}
	defer func() {
		_ = s.service.Store.ReleaseLock(context.Background(), "scheduler", owner)
	}()

	s.deliverNotifications(ctx)
	s.checkInspectionTimes(ctx)
	s.runPluginSchedules(ctx)
	s.cleanupMetadataCache(ctx)
	s.cleanupPluginData(ctx)
}

func (s *Scheduler) runPluginSchedules(ctx context.Context) {
	now := time.Now()
	for _, task := range s.plugins.ScheduledTasks(ctx) {
		schedule, ok := s.cron[task.PluginID]
		if !ok || s.cronSrc[task.PluginID] != task.Cron {
			parsed, err := cron.ParseStandard(task.Cron)
			if err != nil {
				s.logger.Warn("invalid plugin cron", "plugin", task.PluginID, "cron", task.Cron, "error", err)
				continue
			}
			s.cron[task.PluginID] = parsed
			s.cronSrc[task.PluginID] = task.Cron
			s.cronAt[task.PluginID] = now
			schedule = parsed
		}
		last, ok := s.cronAt[task.PluginID]
		if !ok {
			s.cronAt[task.PluginID] = now
			continue
		}
		next := schedule.Next(last)
		if next.After(now) {
			continue
		}
		s.cronAt[task.PluginID] = now
		pluginID := task.PluginID
		taskRun := func(taskCtx context.Context) {
			if _, err := s.plugins.RunScheduledTask(taskCtx, pluginID); err != nil {
				s.logger.Warn("scheduled plugin task failed", "plugin", pluginID, "error", err)
				return
			}
			s.logger.Info("scheduled plugin task finished", "plugin", pluginID)
		}
		if s.Tasks != nil {
			if err := s.Tasks.Go(taskRun); err != nil {
				s.logger.Warn("scheduled plugin task not started", "plugin", pluginID, "error", err)
			}
		} else {
			go taskRun(ctx)
		}
	}
}

func (s *Scheduler) deliverNotifications(ctx context.Context) {
	deliveries, err := s.service.DeliveryDue(ctx, 20)
	if err != nil {
		s.logger.Error("load notification deliveries", "error", err)
		return
	}
	for _, delivery := range deliveries {
		s.service.DeliverNotification(ctx, delivery)
	}
}

func (s *Scheduler) checkInspectionTimes(ctx context.Context) {
	settings, err := s.service.GetSettings(ctx)
	if err != nil {
		return
	}
	location, err := time.LoadLocation(settings.TimeZoneName)
	if err != nil {
		location = time.Local
	}
	now := time.Now().In(location)
	current := now.Format("15:04")
	today := now.Format("2006-01-02")
	for _, scheduled := range settings.InspectionTimes {
		if strings.TrimSpace(scheduled) != current {
			continue
		}
		key := today + " " + scheduled
		if s.lastRun["inspection"] == key {
			continue
		}
		_, err := s.service.TriggerInspection(ctx, "scheduled", nil)
		if err != nil {
			s.logger.Warn("scheduled inspection skipped", "error", err)
			continue
		}
		s.lastRun["inspection"] = key
		s.logger.Info("scheduled inspection started", "time", scheduled)
	}
}

func (s *Scheduler) cleanupMetadataCache(ctx context.Context) {
	now := time.Now().UTC()
	result := s.service.Store.DB.WithContext(ctx).
		Where("expires_at < ?", now).Delete(&store.MetadataCache{})
	if result.Error != nil {
		s.logger.Warn("metadata cache cleanup failed", "error", result.Error)
	}
}

func (s *Scheduler) cleanupPluginData(ctx context.Context) {
	removed, err := s.plugins.CleanupExpiredData(ctx)
	if err != nil {
		s.logger.Warn("plugin data cleanup failed", "error", err)
		return
	}
	if removed > 0 {
		s.logger.Info("plugin data cleanup finished", "removed", removed)
	}
}
