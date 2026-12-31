package domain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

type InspectionRunView struct {
	ID             int64      `json:"id"`
	Trigger        string     `json:"trigger"`
	Scope          string     `json:"scope"`
	Status         string     `json:"status"`
	StartedAt      *time.Time `json:"startedAt"`
	FinishedAt     *time.Time `json:"finishedAt"`
	ErrorCode      *string    `json:"errorCode"`
	CreatedAt      time.Time  `json:"createdAt"`
	TaskCount      int64      `json:"taskCount"`
	SucceededCount int64      `json:"succeededCount"`
	FailedCount    int64      `json:"failedCount"`
	RetryCount     int64      `json:"retryCount"`
}

type InspectionTaskView struct {
	ID             int64      `json:"id"`
	RunID          int64      `json:"runId"`
	SubscriptionID int64      `json:"subscriptionId"`
	Title          string     `json:"title"`
	SeasonNumber   int        `json:"seasonNumber"`
	MediaType      string     `json:"mediaType"`
	Status         string     `json:"status"`
	Attempts       int        `json:"attempts"`
	NextAttemptAt  *time.Time `json:"nextAttemptAt"`
	ErrorCode      *string    `json:"errorCode"`
	ErrorMessage   *string    `json:"errorMessage"`
}

type ShareCandidate struct {
	Deferred      *DeferredResource `json:"-"`
	CloudClientID string            `json:"cloudClientId"`
	ShareURL      string            `json:"shareUrl"`
	ShareURLHash  string            `json:"shareUrlHash"`
	Title         string            `json:"title"`
	AccessCode    *string           `json:"accessCode"`
	SizeBytes     *int64            `json:"sizeBytes"`
	EpisodeRange  *string           `json:"episodeRange"`
	PublishedAt   *string           `json:"publishedAt"`
	Source        *string           `json:"source"`
}

type CloudTransferFunc func(ctx context.Context, accountID int64, shareURL, accessCode, targetPath string) (map[string]any, error)

func (s *Service) TriggerInspection(ctx context.Context, trigger string, target *Identity) (*InspectionRunView, error) {
	owner := fmt.Sprintf("inspection-%d", time.Now().UnixNano())
	acquired, err := s.Store.AcquireLock(ctx, "inspection", owner, 30*time.Minute)
	if err != nil {
		return nil, err
	}
	if !acquired {
		return nil, NewError("INSPECTION_IN_PROGRESS", "已有巡检正在运行。")
	}
	var running int64
	if err := s.Store.DB.WithContext(ctx).Model(&store.InspectionRun{}).
		Where("status IN ?", []string{"queued", "running"}).Count(&running).Error; err != nil {
		_ = s.Store.ReleaseLock(ctx, "inspection", owner)
		return nil, err
	}
	if running > 0 {
		_ = s.Store.ReleaseLock(ctx, "inspection", owner)
		return nil, NewError("INSPECTION_IN_PROGRESS", "已有巡检正在运行。")
	}
	now := time.Now().UTC()
	scope := "global"
	if target != nil {
		scope = fmt.Sprintf("%s:%s:%s", target.MetadataSource, target.MediaType, target.ExternalID)
	}
	run := store.InspectionRun{
		Trigger: trigger, Scope: scope, Status: "running",
		StartedAt: &now, CreatedAt: now, UpdatedAt: now,
	}
	if err := s.Store.DB.WithContext(ctx).Create(&run).Error; err != nil {
		_ = s.Store.ReleaseLock(ctx, "inspection", owner)
		return nil, err
	}
	s.reopenAutomaticCompletedSubscriptions(ctx, target)
	query := s.Store.DB.WithContext(ctx).Where("status = 'active'")
	if target != nil {
		query = query.Where("metadata_source = ? AND media_type = ? AND external_id = ?",
			target.MetadataSource, target.MediaType, target.ExternalID)
	}
	var subscriptions []store.Subscription
	if err := query.Find(&subscriptions).Error; err != nil {
		_ = s.Store.ReleaseLock(ctx, "inspection", owner)
		return nil, err
	}
	for _, subscription := range subscriptions {
		task := store.InspectionTask{
			RunID: run.ID, SubscriptionID: subscription.ID, Status: "queued",
			CreatedAt: now, UpdatedAt: now,
		}
		if err := s.Store.DB.WithContext(ctx).Create(&task).Error; err != nil {
			_ = s.Store.ReleaseLock(ctx, "inspection", owner)
			return nil, err
		}
	}
	if len(subscriptions) == 0 {
		finished := time.Now().UTC()
		_ = s.Store.DB.WithContext(ctx).Model(&run).Updates(map[string]any{
			"status": "succeeded", "finished_at": finished, "updated_at": finished,
		}).Error
		s.TaskLog(applog.LevelInfo, "inspection", run.ID, "巡检开始执行。", "runId="+strconv.FormatInt(run.ID, 10), "trigger="+trigger, "scope="+scope, "taskCount=0")
		s.TaskLog(applog.LevelInfo, "inspection", run.ID, "巡检完成，没有可执行的订阅任务。", "runId="+strconv.FormatInt(run.ID, 10))
		_ = s.Store.ReleaseLock(ctx, "inspection", owner)
	} else {
		s.TaskLog(applog.LevelInfo, "inspection", run.ID, "巡检开始执行。",
			"runId="+strconv.FormatInt(run.ID, 10), "trigger="+trigger, "scope="+scope, "taskCount="+strconv.Itoa(len(subscriptions)))
	}
	view, err := s.InspectionRun(ctx, run.ID)
	if err != nil {
		return nil, err
	}
	if len(subscriptions) > 0 {
		parent := context.Background()
		if s.Tasks != nil {
			parent = s.Tasks.Context()
		}
		runCtx, runCancel := context.WithCancel(parent)
		s.registerRunCancel(run.ID, runCancel)
		task := func(context.Context) {
			defer s.releaseRunCancel(run.ID)
			defer runCancel()
			s.processInspectionRun(runCtx, run.ID, owner)
		}
		if s.Tasks != nil {
			if err := s.Tasks.Go(task); err != nil {
				s.releaseRunCancel(run.ID)
				runCancel()
				_ = s.Store.ReleaseLock(context.Background(), "inspection", owner)
				return nil, NewError("SERVICE_STOPPING", "服务正在关闭。")
			}
		} else {
			go task(context.Background())
		}
	}
	return view, nil
}

func (s *Service) ListInspectionRuns(ctx context.Context, limit int) ([]InspectionRunView, error) {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	type row struct {
		store.InspectionRun
		TaskCount      int64
		SucceededCount int64
		FailedCount    int64
		RetryCount     int64
	}
	var rows []row
	err := s.Store.DB.WithContext(ctx).
		Table("inspection_run r").
		Select(`r.*, count(t.id) as task_count,
			sum(case when t.status = 'succeeded' then 1 else 0 end) as succeeded_count,
			sum(case when t.status = 'failed' then 1 else 0 end) as failed_count,
			sum(case when t.status = 'retry_wait' then 1 else 0 end) as retry_count`).
		Joins("left join inspection_task t on t.run_id = r.id").
		Group("r.id").Order("r.created_at desc").Limit(limit).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	output := make([]InspectionRunView, 0, len(rows))
	for _, item := range rows {
		output = append(output, InspectionRunView{
			ID: item.ID, Trigger: item.Trigger, Scope: item.Scope, Status: item.Status,
			StartedAt: item.StartedAt, FinishedAt: item.FinishedAt, ErrorCode: item.ErrorCode,
			CreatedAt: item.CreatedAt, TaskCount: item.TaskCount,
			SucceededCount: item.SucceededCount, FailedCount: item.FailedCount,
			RetryCount: item.RetryCount,
		})
	}
	return output, nil
}

func (s *Service) InspectionRun(ctx context.Context, id int64) (*InspectionRunView, error) {
	runs, err := s.ListInspectionRuns(ctx, 100)
	if err != nil {
		return nil, err
	}
	for _, run := range runs {
		if run.ID == id {
			return &run, nil
		}
	}
	return nil, NewError("MEDIA_NOT_FOUND", "巡检记录不存在。")
}

func (s *Service) InspectionTasks(ctx context.Context, runID int64) ([]InspectionTaskView, error) {
	type row struct {
		store.InspectionTask
		Title        string
		SeasonNumber int
		MediaType    string
	}
	var rows []row
	err := s.Store.DB.WithContext(ctx).
		Table("inspection_task t").
		Select("t.*, coalesce(s.title, '') as title, coalesce(s.season_number, 0) as season_number, coalesce(s.media_type, '') as media_type").
		Joins("left join subscription s on s.id = t.subscription_id").
		Where("t.run_id = ?", runID).Order("t.id").Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	output := make([]InspectionTaskView, 0, len(rows))
	for _, item := range rows {
		output = append(output, InspectionTaskView{
			ID: item.ID, RunID: item.RunID, SubscriptionID: item.SubscriptionID,
			Title: item.Title, SeasonNumber: item.SeasonNumber, MediaType: item.MediaType,
			Status: item.Status, Attempts: item.Attempts, NextAttemptAt: item.NextAttemptAt,
			ErrorCode: item.ErrorCode, ErrorMessage: item.ErrorMessage,
		})
	}
	return output, nil
}

func (s *Service) ProcessInspectionRun(runID int64, owner string) {
	parent := context.Background()
	if s.Tasks != nil {
		parent = s.Tasks.Context()
	}
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	if !s.tryRegisterRunCancel(runID, cancel) {
		return
	}
	defer s.releaseRunCancel(runID)
	s.processInspectionRun(ctx, runID, owner)
}

func (s *Service) processInspectionRun(parent context.Context, runID int64, owner string) {
	ctx, cancel := context.WithTimeout(parent, 45*time.Minute)
	defer cancel()
	var run store.InspectionRun
	if err := s.Store.DB.WithContext(ctx).First(&run, runID).Error; err != nil {
		return
	}
	if run.Status != "queued" && run.Status != "running" {
		return
	}
	defer func() {
		if owner != "" {
			_ = s.Store.ReleaseLock(context.Background(), "inspection", owner)
		}
	}()
	for {
		var tasks []store.InspectionTask
		now := time.Now().UTC()
		err := s.Store.DB.WithContext(ctx).
			Where("run_id = ? AND (status = 'queued' OR (status = 'retry_wait' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)))", runID, now).
			Order("id").Limit(10).Find(&tasks).Error
		if err != nil {
			break
		}
		if len(tasks) == 0 {
			break
		}
		for _, task := range tasks {
			if ctx.Err() != nil {
				break
			}
			s.processInspectionTask(ctx, task)
		}
	}
	s.finishInspectionRun(ctx, runID)
}

func (s *Service) ResumeInspections(ctx context.Context) {
	var runs []store.InspectionRun
	if err := s.Store.DB.WithContext(ctx).
		Where("status IN ?", []string{"queued", "running"}).
		Order("id").Find(&runs).Error; err != nil {
		return
	}
	for _, run := range runs {
		runID := run.ID
		runCtx, cancel := context.WithCancel(ctx)
		if !s.tryRegisterRunCancel(runID, cancel) {
			cancel()
			continue
		}
		task := func(context.Context) {
			defer s.releaseRunCancel(runID)
			defer cancel()
			s.processInspectionRun(runCtx, runID, "")
		}
		if s.Tasks != nil {
			if err := s.Tasks.Go(task); err != nil {
				s.releaseRunCancel(runID)
				cancel()
			}
		} else {
			go task(context.Background())
		}
	}
}

func (s *Service) finishInspectionRun(ctx context.Context, runID int64) {
	finalCtx := ctx
	if ctx.Err() != nil {
		finalCtx = context.Background()
	}
	var run store.InspectionRun
	if err := s.Store.DB.WithContext(finalCtx).First(&run, runID).Error; err == nil && run.Status == "cancelled" {
		return
	}
	if ctx.Err() != nil {
		now := time.Now().UTC()
		if s.ShuttingDown() {
			_ = s.Store.DB.WithContext(finalCtx).Model(&store.InspectionTask{}).
				Where("run_id = ? AND status = ?", runID, "running").
				Updates(map[string]any{"status": "queued", "updated_at": now}).Error
			s.TaskLog(applog.LevelWarning, "inspection", runID, "应用退出，巡检将在下次启动继续。")
			return
		}
		_ = s.Store.DB.WithContext(finalCtx).Model(&store.InspectionTask{}).
			Where("run_id = ? AND status IN ?", runID, []string{"queued", "running", "retry_wait"}).
			Updates(map[string]any{"status": "cancelled", "next_attempt_at": nil, "updated_at": now}).Error
		_ = s.Store.DB.WithContext(finalCtx).Model(&store.InspectionRun{}).Where("id = ?", runID).
			Updates(map[string]any{"status": "cancelled", "finished_at": now, "updated_at": now}).Error
		return
	}
	var pending int64
	_ = s.Store.DB.WithContext(finalCtx).Model(&store.InspectionTask{}).
		Where("run_id = ? AND status IN ?", runID, []string{"queued", "running", "retry_wait"}).
		Count(&pending).Error
	if pending > 0 {
		return
	}
	var failed int64
	_ = s.Store.DB.WithContext(finalCtx).Model(&store.InspectionTask{}).
		Where("run_id = ? AND status = 'failed'", runID).Count(&failed).Error
	status := "succeeded"
	if failed > 0 {
		status = "partial_failed"
	}
	now := time.Now().UTC()
	_ = s.Store.DB.WithContext(finalCtx).Model(&store.InspectionRun{}).Where("id = ?", runID).
		Updates(map[string]any{"status": status, "finished_at": now, "updated_at": now}).Error
	var total, succeeded int64
	_ = s.Store.DB.WithContext(finalCtx).Model(&store.InspectionTask{}).Where("run_id = ?", runID).Count(&total).Error
	_ = s.Store.DB.WithContext(finalCtx).Model(&store.InspectionTask{}).Where("run_id = ? AND status = 'succeeded'", runID).Count(&succeeded).Error
	s.TaskLog(applog.LevelInfo, "inspection", runID, "巡检结束。",
		"status="+status, "taskCount="+strconv.FormatInt(total, 10),
		"succeeded="+strconv.FormatInt(succeeded, 10), "failed="+strconv.FormatInt(failed, 10))
}

type inspectionCandidate struct {
	ID  int64
	Raw ShareCandidate
}

type inspectionTransferOutcome struct {
	Recorded      int
	RecordedAired int
	StagedFiles   int
	TargetFiles   int
	FileIDs       []int64
	Covered       bool
	Remaining     []int
	Message       string
}

func (s *Service) resolveInspectionAccount(ctx context.Context, subscription store.Subscription) (store.CloudAccount, error) {
	if subscription.TargetCloudAccountID != nil {
		account, compatible, err := s.AccountCompatible(ctx, *subscription.TargetCloudAccountID)
		if err != nil {
			return account, err
		}
		if !compatible {
			return account, NewError("NO_COMPATIBLE_CLOUD_ACCOUNT", "指定的网盘账号不可用。")
		}
		return account, nil
	}
	account, compatible, err := s.DefaultInspectionAccount(ctx)
	if err != nil {
		return account, err
	}
	if !compatible {
		return account, NewError("NO_COMPATIBLE_CLOUD_ACCOUNT", "没有可用的网盘账号。")
	}
	return account, nil
}

func (s *Service) processInspectionTask(ctx context.Context, task store.InspectionTask) {
	now := time.Now().UTC()
	_ = s.Store.DB.WithContext(ctx).Model(&task).Updates(map[string]any{
		"status": "running", "attempts": task.Attempts + 1, "updated_at": now,
	}).Error
	var subscription store.Subscription
	if err := s.Store.DB.WithContext(ctx).First(&subscription, task.SubscriptionID).Error; err != nil {
		s.TaskLog(applog.LevelError, "inspection", task.RunID, "订阅不存在，无法执行巡检任务。", "subscriptionId="+strconv.FormatInt(task.SubscriptionID, 10))
		s.failInspectionTask(ctx, task, "MEDIA_NOT_FOUND", "订阅不存在。", false)
		return
	}
	s.TaskLog(applog.LevelInfo, "inspection", task.RunID, fmt.Sprintf("开始巡检《%s》第 %d 季。", subscription.Title, subscription.SeasonNumber), "subscriptionId="+strconv.FormatInt(subscription.ID, 10), "season="+strconv.Itoa(subscription.SeasonNumber), "attempt="+strconv.Itoa(task.Attempts+1))
	settings, err := s.GetSettings(ctx)
	if err != nil {
		s.TaskLog(applog.LevelError, "inspection", task.RunID, "读取设置失败。", "error="+quoteLogValue(err.Error()))
		s.failInspectionTask(ctx, task, "INTERNAL_ERROR", err.Error(), true)
		return
	}
	if subscription.MediaType == "tv" {
		_, _, _ = s.refreshSubscriptionSeason(ctx, subscription)
	}
	missing, covered, known, err := s.inspectionCoverage(ctx, subscription)
	if err != nil {
		s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "缺集判定失败。", "error="+quoteLogValue(err.Error()))
		s.failInspectionTask(ctx, task, "METADATA_UPSTREAM_ERROR", "缺集判定失败。", true)
		return
	}
	if covered {
		s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "订阅已满足覆盖，无需入库。")
		s.succeedInspectionTask(ctx, task, subscription, nil)
		return
	}
	if subscription.MediaType == "movie" {
		if active, activeErr := s.ActiveOfflineEpisodes(ctx, subscription.MediaType, subscription.ExternalID, 0); activeErr == nil && len(active) > 0 {
			s.succeedInspectionWaiting(ctx, task, subscription)
			return
		}
		missing = []int{0}
	} else if known && len(missing) == 0 {
		s.succeedInspectionWaiting(ctx, task, subscription)
		return
	}
	s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "缺集判定完成。", "missing="+formatIntList(missing))
	plans, planErr := s.inspectionBrandPlans(ctx, subscription)
	if planErr != nil {
		if appErr := AsAppError(planErr); appErr != nil {
			s.TaskLog(applog.LevelWarning, "inspection", task.RunID, appErr.Message)
			s.failInspectionTask(ctx, task, appErr.Code, appErr.Message, false)
			return
		}
		s.TaskLog(applog.LevelError, "inspection", task.RunID, "解析巡检网盘账号失败。", "error="+quoteLogValue(planErr.Error()))
		s.failInspectionTask(ctx, task, "INTERNAL_ERROR", planErr.Error(), true)
		return
	}
	if subscription.TargetCloudAccountID != nil {
		account := plans[0].Accounts[0]
		s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "订阅已指定目标账号，仅使用该账号所属网盘。",
			"accountId="+strconv.FormatInt(account.ID, 10), "cloudClientId="+account.CloudClientID)
	} else {
		brandIDs := make([]string, 0, len(plans))
		accountIDs := make([]string, 0, len(plans))
		for _, plan := range plans {
			brandIDs = append(brandIDs, plan.CloudClientID)
			for _, account := range plan.Accounts {
				accountIDs = append(accountIDs, strconv.FormatInt(account.ID, 10))
			}
		}
		s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "订阅未指定目标账号，将按全局巡检顺序依次尝试网盘品牌和账号。",
			"cloudClientOrder="+strings.Join(brandIDs, ","), "accountOrder="+strings.Join(accountIDs, ","))
	}

	detail := s.inspectionMetadataDetail(ctx, subscription)
	titles := []string{subscription.Title}
	numberOfSeasons := 0
	if detail != nil {
		if detail.OriginalTitle != "" {
			titles = append(titles, detail.OriginalTitle)
		}
		numberOfSeasons = detail.NumberOfSeasons
	}
	queries := BuildMediaSearchQueries(subscription.Title, titles[1:], subscription.MediaType,
		subscription.SeasonNumber, numberOfSeasons, subscription.Year, missing)

	method := settings.OfflineDownload.Method
	offlineAllowed := method != "share_only"
	shareAllowed := method != "offline_only"
	var producedFileIDs []int64
	remaining := append([]int(nil), missing...)
	submittedTotal := 0
	fatalFlag := false

	runOffline := func() {
		if !offlineAllowed {
			return
		}
		submitted, next, offlineErr := s.processInspectionOffline(ctx, task, subscription, settings, plans, queries, remaining)
		submittedTotal += submitted
		remaining = next
		if offlineErr != nil {
			code, message := "OFFLINE_UNCONFIRMED", offlineErr.Error()
			if app := AsAppError(offlineErr); app != nil {
				code, message = app.Code, app.Message
			}
			s.failInspectionTask(ctx, task, code, message, false)
			fatalFlag = true
		}
	}
	runShare := func() {
		if !shareAllowed || s.CloudTransfer == nil {
			return
		}
		for index, plan := range plans {
			if ctx.Err() != nil {
				return
			}
			if _, done, _, coverageErr := s.inspectionCoverage(ctx, subscription); coverageErr == nil && done {
				return
			}
			s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "开始尝试网盘品牌。",
				"cloudClientId="+plan.CloudClientID, "brandIndex="+strconv.Itoa(index+1),
				"brandCount="+strconv.Itoa(len(plans)), "accounts="+strconv.Itoa(len(plan.Accounts)))
			result := s.processInspectionBrand(ctx, task, subscription, settings, plan, titles, queries, numberOfSeasons, remaining)
			producedFileIDs = append(producedFileIDs, result.FileIDs...)
			if result.Status == "covered" {
				return
			}
			if result.Status == "failed" {
				s.failInspectionTask(ctx, task, result.ErrorCode, result.Message, result.Retry)
				fatalFlag = true
				return
			}
			remaining = result.Remaining
			if index+1 < len(plans) {
				s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "当前网盘品牌未补齐，切换下一个网盘品牌。",
					"cloudClientId="+plan.CloudClientID, "nextCloudClientId="+plans[index+1].CloudClientID,
					"remaining="+formatIntList(remaining))
			}
		}
	}
	switch method {
	case "offline_first", "offline_only":
		runOffline()
		if fatalFlag || ctx.Err() != nil {
			return
		}
		if method == "offline_first" && len(remaining) > 0 {
			runShare()
		}
	case "share_first", "share_only":
		if shareAllowed && s.CloudTransfer == nil {
			s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "当前没有可用的转存实现。")
			s.failInspectionTask(ctx, task, "CLOUD_CLIENT_NOT_SUPPORTED", "当前没有可用的转存实现。", false)
			return
		}
		runShare()
		if fatalFlag || ctx.Err() != nil {
			return
		}
		_, shareDone, _, _ := s.inspectionCoverage(ctx, subscription)
		if method == "share_first" && !shareDone && len(remaining) > 0 {
			runOffline()
		}
	}
	if fatalFlag || ctx.Err() != nil {
		return
	}
	_, done, _, _ := s.inspectionCoverage(ctx, subscription)
	if done {
		s.succeedInspectionTask(ctx, task, subscription, producedFileIDs)
		return
	}
	if submittedTotal > 0 && len(remaining) == 0 {
		s.succeedInspectionOfflineSubmitted(ctx, task, subscription, submittedTotal)
		return
	}
	if submittedTotal > 0 {
		s.failInspectionTask(ctx, task, "SEARCH_NO_RESULT", fmt.Sprintf("已提交 %d 个离线下载任务，仍有缺集未补齐。", submittedTotal), false)
		return
	}
	s.failInspectionTask(ctx, task, "SEARCH_NO_RESULT", "本次巡检未补齐全部缺集。", false)
}

func (s *Service) succeedInspectionWaiting(ctx context.Context, task store.InspectionTask, subscription store.Subscription) {
	now := time.Now().UTC()
	_ = s.Store.DB.WithContext(ctx).Model(&task).Updates(map[string]any{
		"status": "succeeded", "error_code": nil, "error_message": nil, "updated_at": now,
	}).Error
	s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "目标已有离线下载任务，跳过重复提交。",
		"subscriptionId="+strconv.FormatInt(subscription.ID, 10))
}

type inspectionBrandPlan struct {
	CloudClientID string
	Accounts      []store.CloudAccount
}

type inspectionBrandResult struct {
	Status    string
	ErrorCode string
	Message   string
	Retry     bool
	Remaining []int
	FileIDs   []int64
}

func (s *Service) inspectionBrandPlans(ctx context.Context, subscription store.Subscription) ([]inspectionBrandPlan, error) {
	if subscription.TargetCloudAccountID != nil {
		account, compatible, err := s.AccountCompatible(ctx, *subscription.TargetCloudAccountID)
		if err != nil {
			return nil, err
		}
		if !compatible {
			return nil, NewError("NO_COMPATIBLE_CLOUD_ACCOUNT", "指定的网盘账号不可用。")
		}
		return []inspectionBrandPlan{{
			CloudClientID: account.CloudClientID,
			Accounts:      []store.CloudAccount{account},
		}}, nil
	}
	accounts, err := s.orderedInspectionAccounts(ctx)
	if err != nil {
		return nil, err
	}
	if len(accounts) == 0 {
		return nil, NewError("NO_COMPATIBLE_CLOUD_ACCOUNT", "没有可用的网盘账号。")
	}
	plans := make([]inspectionBrandPlan, 0, len(accounts))
	for _, account := range accounts {
		if count := len(plans); count > 0 && plans[count-1].CloudClientID == account.CloudClientID {
			plans[count-1].Accounts = append(plans[count-1].Accounts, account)
			continue
		}
		plans = append(plans, inspectionBrandPlan{
			CloudClientID: account.CloudClientID,
			Accounts:      []store.CloudAccount{account},
		})
	}
	return plans, nil
}

func isAccountFailoverError(err error) bool {
	appErr := AsAppError(err)
	if appErr == nil {
		return false
	}
	switch appErr.Code {
	case "CLOUD_CLIENT_AUTH_EXPIRED", "CLOUD_CLIENT_UPSTREAM_ERROR", "RATE_LIMITED",
		"QUOTA_EXCEEDED", "NO_COMPATIBLE_CLOUD_ACCOUNT", "CLOUD_CLIENT_NOT_SUPPORTED":
		return true
	}
	return false
}

func inspectionSearchRequest(subscription store.Subscription, missing []int) ResourceSearchRequest {
	request := ResourceSearchRequest{
		Year:           subscription.Year,
		MediaType:      subscription.MediaType,
		SeasonNumber:   subscription.SeasonNumber,
		EpisodeNumbers: append([]int(nil), missing...),
	}
	if subscription.MetadataSource == "tmdb" {
		if id, err := strconv.ParseInt(subscription.ExternalID, 10, 64); err == nil && id > 0 {
			request.TMDBID = id
		}
	}
	return request
}

func (s *Service) processInspectionBrand(ctx context.Context, task store.InspectionTask, subscription store.Subscription, settings *Settings, plan inspectionBrandPlan, titles, queries []string, numberOfSeasons int, missing []int) inspectionBrandResult {
	brand := plan.CloudClientID
	searchRequest := inspectionSearchRequest(subscription, missing)
	searchRequest.CloudClientIDs = []string{brand}
	rawCandidates, searchErr := s.searchCandidateQueries(ctx, task.RunID, searchRequest, queries, 2)
	if searchErr != nil && len(rawCandidates) == 0 {
		s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "网盘品牌资源搜索失败，跳过该品牌。",
			"cloudClientId="+brand, "error="+quoteLogValue(searchErr.Error()))
		return inspectionBrandResult{Status: "incomplete", Remaining: missing}
	}
	rawCandidates = filterCandidatesForCloudClient(rawCandidates, brand)
	pool := s.selectCandidatePool(ctx, rawCandidates, titles, settings.SourcePreferences, subscription.SeasonNumber, missing, 12)
	s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "候选资源搜索完成。",
		"cloudClientId="+brand, "queries="+strconv.Itoa(len(queries)),
		"candidates="+strconv.Itoa(len(rawCandidates)), "matched="+strconv.Itoa(len(pool)))
	if len(pool) == 0 {
		s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "该网盘品牌没有找到匹配的分享。", "cloudClientId="+brand)
		return inspectionBrandResult{Status: "incomplete", Remaining: missing}
	}
	stored := s.storeInspectionCandidates(ctx, task.ID, pool)
	if len(stored) == 0 {
		s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "候选资源无法写入任务。", "cloudClientId="+brand)
		return inspectionBrandResult{Status: "incomplete", Remaining: missing}
	}

	accountIndex := 0
	failedAccounts := map[int64]bool{}
	usableAccount := func() (store.CloudAccount, bool) {
		for accountIndex < len(plan.Accounts) {
			account := plan.Accounts[accountIndex]
			if !failedAccounts[account.ID] {
				return account, true
			}
			accountIndex++
		}
		return store.CloudAccount{}, false
	}

	attempted := map[int64]bool{}
	var lastTransfer *AgentTransferSnapshot
	var fatalErr error
	var producedFileIDs []int64
	transferCandidate := func(candidate inspectionCandidate) inspectionTransferOutcome {
		for {
			account, ok := usableAccount()
			if !ok {
				return inspectionTransferOutcome{Message: "当前网盘品牌已没有可用账号。", Remaining: missing}
			}
			outcome, transferErr := s.transferInspectionCandidate(ctx, task, subscription, account, settings, candidate, missing)
			if transferErr != nil {
				s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "候选转存失败。",
					"cloudClientId="+brand, "accountId="+strconv.FormatInt(account.ID, 10),
					"candidateId="+strconv.FormatInt(candidate.ID, 10), "message="+quoteLogValue(transferErr.Error()))
				if isAccountFailoverError(transferErr) {
					failedAccounts[account.ID] = true
					accountIndex++
					s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "网盘账号转存失败，切换下一个可用账号。",
						"cloudClientId="+brand, "failedAccountId="+strconv.FormatInt(account.ID, 10),
						"message="+quoteLogValue(transferErr.Error()))
					continue
				}
				if isShareInvalidError(transferErr) {
					s.markCandidateFailed(ctx, candidate, true)
					return inspectionTransferOutcome{Message: "分享已失效，已记录死链。", Remaining: missing}
				}
				if appErr := AsAppError(transferErr); appErr != nil && appErr.Code == "CANDIDATE_REJECTED" {
					s.markCandidateFailed(ctx, candidate, false)
					return inspectionTransferOutcome{Message: appErr.Message, Remaining: missing}
				}
				if candidate.Raw.Deferred != nil {
					return inspectionTransferOutcome{Message: transferErr.Error(), Remaining: missing}
				}
				fatalErr = transferErr
				return inspectionTransferOutcome{Message: transferErr.Error(), Remaining: missing}
			}
			lastTransfer = &AgentTransferSnapshot{
				StagedFiles: outcome.StagedFiles, TargetFiles: outcome.TargetFiles,
				Verified: outcome.TargetFiles > 0,
			}
			s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "候选转存完成。",
				"cloudClientId="+brand, "accountId="+strconv.FormatInt(account.ID, 10),
				"candidateId="+strconv.FormatInt(candidate.ID, 10),
				"recorded="+strconv.Itoa(outcome.Recorded), "recordedAired="+strconv.Itoa(outcome.RecordedAired),
				"remaining="+formatIntList(outcome.Remaining), "message="+quoteLogValue(outcome.Message))
			if outcome.RecordedAired == 0 {
				_ = s.Store.DB.WithContext(ctx).Model(&store.Candidate{}).Where("id = ?", candidate.ID).
					Update("status", "rejected").Error
			}
			producedFileIDs = append(producedFileIDs, outcome.FileIDs...)
			missing = outcome.Remaining
			return outcome
		}
	}

	modelConfig, hasModel := activeAgentModel(settings)
	if hasModel {
		budget := NewSearchKeywordBudget()
		agentResult := runAgentCandidateLoop(ctx, AgentHost{
			Target: AgentTargetView{
				Title: subscription.Title, Aliases: titles, MediaType: subscription.MediaType,
				SeasonNumber: subscription.SeasonNumber, NumberOfSeasons: numberOfSeasons,
				MissingEpisodes: missing,
			},
			ListCandidates: func() []AgentCandidateView {
				return agentCandidateViews(stored)
			},
			SearchCandidates: func(query string) ([]AgentCandidateView, error) {
				if _, ok := usableAccount(); !ok {
					return nil, NewError("NO_COMPATIBLE_CLOUD_ACCOUNT", "当前网盘品牌已没有可用账号。")
				}
				request := searchRequest
				request.EpisodeNumbers = append([]int(nil), missing...)
				found, err := s.searchCandidateQueries(ctx, task.RunID, request, []string{query}, 1)
				if err != nil {
					return nil, err
				}
				found = filterCandidatesForCloudClient(found, brand)
				found = s.selectCandidatePool(ctx, found, titles, settings.SourcePreferences, subscription.SeasonNumber, missing, 12)
				known := map[string]bool{}
				for _, candidate := range stored {
					known[candidate.Raw.ShareURLHash] = true
				}
				fresh := make([]ShareCandidate, 0, len(found))
				for _, candidate := range found {
					if !known[candidate.ShareURLHash] {
						fresh = append(fresh, candidate)
					}
				}
				stored = append(stored, s.storeInspectionCandidates(ctx, task.ID, fresh)...)
				return agentCandidateViews(stored), nil
			},
			TransferCandidate: func(candidateID int64) AgentTransferView {
				for _, candidate := range stored {
					if candidate.ID != candidateID || candidate.Raw.Deferred.PaidLast() {
						continue
					}
					outcome := transferCandidate(candidate)
					return AgentTransferView{
						OK: outcome.RecordedAired > 0, Message: outcome.Message,
						Obtained: outcome.RecordedAired, RemainingEpisodes: outcome.Remaining,
						StagedFiles: outcome.StagedFiles, TargetFiles: outcome.TargetFiles,
					}
				}
				return AgentTransferView{Message: "候选不存在或不属于本次任务。", RemainingEpisodes: missing}
			},
			InspectTransfer: func() *AgentTransferSnapshot { return lastTransfer },
			CoverageSatisfied: func() bool {
				_, done, _, _ := s.inspectionCoverage(ctx, subscription)
				return done
			},
		}, modelConfig, budget, nil)
		for _, id := range agentResult.AttemptedCandidateIDs {
			attempted[id] = true
		}
		if agentResult.Outcome == "covered" {
			return inspectionBrandResult{Status: "covered", FileIDs: producedFileIDs}
		}
		if fatalErr != nil {
			return inspectionBrandResult{Status: "failed", ErrorCode: "CLOUD_CLIENT_UPSTREAM_ERROR", Message: fatalErr.Error(), Retry: true, FileIDs: producedFileIDs}
		}
		if agentResult.Outcome == "error" || agentResult.Outcome == "stopped" {
			s.Logger.Warn("模型候选流程未完成，回退固定候选顺序",
				"taskId", task.ID, "outcome", agentResult.Outcome, "message", agentResult.Message)
			s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "模型候选流程未完成，回退固定候选顺序。",
				"outcome="+agentResult.Outcome, "message="+quoteLogValue(agentResult.Message))
		}
	}

	for _, candidate := range stored {
		if attempted[candidate.ID] {
			continue
		}
		if _, done, _, _ := s.inspectionCoverage(ctx, subscription); done {
			return inspectionBrandResult{Status: "covered", FileIDs: producedFileIDs}
		}
		if subscription.MediaType == "tv" &&
			!EpisodeRangeMatches(candidate.Raw.EpisodeRange, missing, subscription.SeasonNumber) {
			continue
		}
		if _, ok := usableAccount(); !ok {
			break
		}
		outcome := transferCandidate(candidate)
		attempted[candidate.ID] = true
		if fatalErr != nil {
			return inspectionBrandResult{Status: "failed", ErrorCode: "CLOUD_CLIENT_UPSTREAM_ERROR", Message: fatalErr.Error(), Retry: true, FileIDs: producedFileIDs}
		}
		missing = outcome.Remaining
		if outcome.Covered {
			return inspectionBrandResult{Status: "covered", FileIDs: producedFileIDs}
		}
	}
	if _, done, _, _ := s.inspectionCoverage(ctx, subscription); done {
		return inspectionBrandResult{Status: "covered", FileIDs: producedFileIDs}
	}
	if _, ok := usableAccount(); !ok {
		s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "网盘品牌已没有可用账号。", "cloudClientId="+brand)
	}
	return inspectionBrandResult{Status: "incomplete", Remaining: missing, FileIDs: producedFileIDs}
}
func (s *Service) succeedInspectionTask(ctx context.Context, task store.InspectionTask, subscription store.Subscription, fileIDs []int64) {
	now := time.Now().UTC()
	_ = s.Store.DB.WithContext(ctx).Model(&task).Updates(map[string]any{
		"status": "succeeded", "error_code": nil, "error_message": nil, "updated_at": now,
	}).Error
	if len(fileIDs) > 0 {
		_, _ = s.GenerateStrmForFiles(ctx, fileIDs)
	}
	s.TaskLog(applog.LevelInfo, "inspection", task.RunID, fmt.Sprintf("巡检任务成功：《%s》第 %d 季。", subscription.Title, subscription.SeasonNumber), "subscriptionId="+strconv.FormatInt(subscription.ID, 10), "files="+strconv.Itoa(len(fileIDs)))
	_, _ = s.Notify(ctx, "inspection.succeeded", "info",
		"巡检完成", fmt.Sprintf("《%s》第 %d 季已补齐。", subscription.Title, subscription.SeasonNumber),
		"/subscriptions", fmt.Sprintf("inspection:%d", task.ID), nil)
	s.completeSubscriptionIfEligible(ctx, subscription)
}

func (s *Service) completeSubscriptionIfEligible(ctx context.Context, subscription store.Subscription) {
	if subscription.Status != "active" {
		return
	}
	if subscription.MediaType == "tv" {
		episodes, ok, err := s.refreshSubscriptionSeason(ctx, subscription)
		if err != nil || !ok {
			return
		}
		s.reconcileSubscriptionCompletion(ctx, subscription, episodes)
		return
	}
	var releaseDate *string
	if detail := s.inspectionMetadataDetail(ctx, subscription); detail != nil {
		releaseDate = detail.ReleaseDate
	} else {
		var item store.MediaItem
		if err := s.Store.DB.WithContext(ctx).
			Where("metadata_source = ? AND media_type = ? AND external_id = ?",
				subscription.MetadataSource, subscription.MediaType, subscription.ExternalID).
			First(&item).Error; err == nil {
			releaseDate = item.ReleaseDate
		}
	}
	var coverage []store.CoverageRecord
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ?",
			subscription.MetadataSource, subscription.MediaType, subscription.ExternalID).
		Find(&coverage).Error; err != nil {
		return
	}
	if !subscriptionShouldComplete(subscription.MediaType, releaseDate, nil, coverage, subscription.SeasonNumber, todayInZone(s.Config.TimeZone), true) {
		return
	}
	s.markSubscriptionCompleted(ctx, subscription)
}

func (s *Service) refreshSubscriptionSeason(ctx context.Context, subscription store.Subscription) ([]store.Episode, bool, error) {
	if subscription.MediaType != "tv" {
		return nil, false, nil
	}
	loadSeason := s.SubscriptionSeason
	if loadSeason == nil {
		loadSeason = s.MetadataSeason
	}
	episodes, err := loadSeason(ctx, subscription.MetadataSource, subscription.ExternalID, subscription.SeasonNumber)
	if err != nil {
		return nil, false, err
	}
	filtered := make([]MetadataEpisode, 0, len(episodes))
	rows := make([]store.Episode, 0, len(episodes))
	seen := map[int]bool{}
	for _, episode := range episodes {
		if episode.SeasonNumber != subscription.SeasonNumber || episode.EpisodeNumber <= 0 || seen[episode.EpisodeNumber] {
			continue
		}
		seen[episode.EpisodeNumber] = true
		filtered = append(filtered, episode)
		rows = append(rows, store.Episode{
			MetadataSource: subscription.MetadataSource, ExternalID: subscription.ExternalID,
			SeasonNumber: episode.SeasonNumber, EpisodeNumber: episode.EpisodeNumber,
		})
	}
	if len(filtered) == 0 {
		return nil, false, nil
	}
	item, err := s.ensureSubscriptionMediaItem(ctx, subscription)
	if err != nil {
		return nil, false, err
	}
	if err := s.saveEpisodes(ctx, item, filtered); err != nil {
		return nil, false, err
	}
	return rows, true, nil
}

func (s *Service) reconcileSubscriptionCompletion(ctx context.Context, subscription store.Subscription, episodes []store.Episode) {
	if subscription.MediaType != "tv" {
		return
	}
	var coverage []store.CoverageRecord
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = 'tv' AND external_id = ? AND season_number = ? AND state = 'present'",
			subscription.MetadataSource, subscription.ExternalID, subscription.SeasonNumber).
		Find(&coverage).Error; err != nil {
		return
	}
	complete, hasEpisodes := seasonCoverageState(episodes, coverage, subscription.SeasonNumber)
	if !hasEpisodes {
		return
	}
	if subscription.Status == "active" && complete {
		s.markSubscriptionCompleted(ctx, subscription)
		return
	}
	if subscription.Status == "completed" && subscription.CompletionMode == "automatic" && !complete {
		_ = s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).
			Where("id = ? AND status = 'completed' AND completion_mode = 'automatic'", subscription.ID).
			Updates(map[string]any{"status": "active", "updated_at": time.Now().UTC()}).Error
	}
}

func (s *Service) reopenAutomaticCompletedSubscriptions(ctx context.Context, target *Identity) {
	query := s.Store.DB.WithContext(ctx).
		Where("media_type = 'tv' AND status = 'completed' AND completion_mode = 'automatic'")
	if target != nil {
		query = query.Where("metadata_source = ? AND external_id = ?", target.MetadataSource, target.ExternalID)
	}
	var rows []store.Subscription
	if err := query.Find(&rows).Error; err != nil {
		return
	}
	for _, row := range rows {
		episodes, ok, err := s.refreshSubscriptionSeason(ctx, row)
		if err != nil || !ok {
			continue
		}
		s.reconcileSubscriptionCompletion(ctx, row, episodes)
	}
}

func (s *Service) markSubscriptionCompleted(ctx context.Context, subscription store.Subscription) {
	now := time.Now().UTC()
	result := s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).
		Where("id = ? AND status = 'active'", subscription.ID).
		Updates(map[string]any{"status": "completed", "completion_mode": "automatic", "updated_at": now})
	if result.Error != nil || result.RowsAffected == 0 {
		return
	}
	scope := ""
	if subscription.MediaType == "tv" {
		scope = fmt.Sprintf("第 %d 季", subscription.SeasonNumber)
	}
	_, _ = s.Notify(ctx, "subscription.completed", "info", "订阅完成",
		fmt.Sprintf("《%s》%s已全部入库，订阅已完成。", subscription.Title, scope),
		"/subscriptions", fmt.Sprintf("subscription:%d:completed", subscription.ID),
		map[string]any{
			"subscriptionId": subscription.ID,
			"mediaType":      subscription.MediaType,
			"seasonNumber":   subscription.SeasonNumber,
		})
}

func agentCandidateViews(candidates []inspectionCandidate) []AgentCandidateView {
	output := make([]AgentCandidateView, 0, len(candidates))
	for _, candidate := range candidates {
		// The agent can reorder results. Leave budgeted fallbacks to the ordered transfer loop.
		if candidate.Raw.Deferred.PaidLast() {
			continue
		}
		output = append(output, AgentCandidateView{
			ID: candidate.ID, Title: candidate.Raw.Title,
			SizeBytes: candidate.Raw.SizeBytes, EpisodeRange: candidate.Raw.EpisodeRange,
		})
	}
	return output
}

func filterCandidatesForCloudClient(candidates []ShareCandidate, cloudClientID string) []ShareCandidate {
	output := make([]ShareCandidate, 0, len(candidates))
	for _, candidate := range candidates {
		if cloudClientID == "" || candidate.CloudClientID == cloudClientID {
			output = append(output, candidate)
		}
	}
	return output
}

func activeAgentModel(settings *Settings) (AgentModelConfig, bool) {
	for _, model := range settings.ModelConfigs {
		if model.ID != settings.ActiveModelID {
			continue
		}
		baseURL := strings.TrimSpace(model.BaseURL)
		modelID := strings.TrimSpace(model.ModelID)
		if baseURL == "" || modelID == "" {
			return AgentModelConfig{}, false
		}
		apiKey := model.APIKey
		if model.BuiltIn {
			apiKey = ""
		}
		return AgentModelConfig{BaseURL: baseURL, APIKey: apiKey, Model: modelID}, true
	}
	return AgentModelConfig{}, false
}

func (s *Service) enabledCloudClientIDs(ctx context.Context) ([]string, error) {
	RefreshCloudClientDefinitions(ctx, s.Store)
	rows, err := s.Store.ListPluginInstallations(ctx)
	if err != nil {
		return nil, err
	}
	enabled := make(map[string]bool, len(rows))
	for _, row := range rows {
		if row.Enabled && row.Status == "installed" && FindCloudClient(row.PluginID) != nil {
			enabled[row.PluginID] = true
		}
	}
	output := make([]string, 0, len(enabled))
	for _, definition := range CloudClientDefinitions() {
		if enabled[definition.ID] {
			output = append(output, definition.ID)
		}
	}
	return output, nil
}

func (s *Service) searchCandidateQueries(ctx context.Context, taskID int64, base ResourceSearchRequest, queries []string, limit int) ([]ShareCandidate, error) {
	seenQuery := map[string]bool{}
	seenCandidate := map[string]bool{}
	output := make([]ShareCandidate, 0)
	var firstErr error
	executed := 0
	for _, query := range queries {
		if limit > 0 && executed >= limit {
			break
		}
		normalized := strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(query)), " "))
		if normalized == "" || seenQuery[normalized] {
			continue
		}
		seenQuery[normalized] = true
		executed++
		request := base
		request.Query = strings.TrimSpace(query)
		found, err := s.searchShareCandidates(ctx, taskID, request)
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		for _, candidate := range found {
			key := candidate.CloudClientID + ":" + candidate.ShareURLHash
			if seenCandidate[key] {
				continue
			}
			seenCandidate[key] = true
			output = append(output, candidate)
		}
		if len(output) >= 16 {
			break
		}
	}
	if len(output) == 0 && firstErr != nil {
		return nil, firstErr
	}
	return output, nil
}

func (s *Service) storeInspectionCandidates(ctx context.Context, taskID int64, candidates []ShareCandidate) []inspectionCandidate {
	now := time.Now().UTC()
	output := make([]inspectionCandidate, 0, len(candidates))
	for _, candidate := range candidates {
		var existing store.Candidate
		err := s.Store.DB.WithContext(ctx).
			Where("inspection_task_id = ? AND share_url_hash = ?", taskID, candidate.ShareURLHash).
			First(&existing).Error
		if err == nil {
			output = append(output, inspectionCandidate{ID: existing.ID, Raw: candidate})
			continue
		}
		encryptedURL, err := s.Encrypt(candidate.ShareURL)
		if err != nil {
			continue
		}
		accessEncrypted := ""
		if candidate.AccessCode != nil {
			accessEncrypted, _ = s.Encrypt(*candidate.AccessCode)
		}
		row := store.Candidate{
			InspectionTaskID: taskID, CloudClientID: candidate.CloudClientID,
			ShareURLEncrypted: encryptedURL, ShareURLHash: candidate.ShareURLHash,
			AccessCodeEncrypted: stringPtr(accessEncrypted), Title: candidate.Title,
			Size: candidate.SizeBytes, EpisodeRange: candidate.EpisodeRange,
			Status: "found", RawJSON: stringPtr(store.JSONString(candidate)),
			CreatedAt: now, UpdatedAt: now,
		}
		if err := s.Store.DB.WithContext(ctx).Create(&row).Error; err != nil {
			continue
		}
		output = append(output, inspectionCandidate{ID: row.ID, Raw: candidate})
	}
	return output
}

func (s *Service) markCandidateFailed(ctx context.Context, candidate inspectionCandidate, deadLink bool) {
	status := "rejected"
	if deadLink {
		status = "expired"
	}
	_ = s.Store.DB.WithContext(ctx).Model(&store.Candidate{}).Where("id = ?", candidate.ID).
		Update("status", status).Error
	if !deadLink {
		return
	}
	now := time.Now().UTC()
	var existing store.DeadLink
	err := s.Store.DB.WithContext(ctx).
		Where("cloud_client_id = ? AND url_hash = ?", candidate.Raw.CloudClientID, candidate.Raw.ShareURLHash).
		First(&existing).Error
	if err == nil {
		_ = s.Store.DB.WithContext(ctx).Model(&existing).Updates(map[string]any{
			"last_seen": now, "fail_count": existing.FailCount + 1, "status": "dead", "updated_at": now,
		}).Error
		return
	}
	_ = s.Store.DB.WithContext(ctx).Create(&store.DeadLink{
		CloudClientID: candidate.Raw.CloudClientID, URLHash: candidate.Raw.ShareURLHash,
		FirstSeen: now, LastSeen: now, FailCount: 1, Status: "dead",
		CreatedAt: now, UpdatedAt: now,
	}).Error
}

func isShareInvalidError(err error) bool {
	if appErr := AsAppError(err); appErr != nil && appErr.Code == "SHARE_INVALID" {
		return true
	}
	message := err.Error()
	for _, token := range []string{"失效", "无效", "提取码", "不可访问", "格式不正确", "不存在"} {
		if strings.Contains(message, token) {
			return true
		}
	}
	return false
}

func (s *Service) transferInspectionCandidate(ctx context.Context, task store.InspectionTask, subscription store.Subscription, account store.CloudAccount, settings *Settings, candidate inspectionCandidate, missing []int) (inspectionTransferOutcome, error) {
	outcome := inspectionTransferOutcome{Remaining: missing, Message: "候选未产生可验证的入库文件。"}
	if subscription.MediaType == "tv" &&
		!EpisodeRangeMatches(candidate.Raw.EpisodeRange, missing, subscription.SeasonNumber) {
		s.markCandidateFailed(ctx, candidate, false)
		outcome.Message = "候选集数范围与待补集不匹配。"
		return outcome, nil
	}
	targetPath := s.mediaTargetPath(ctx, subscription, account.ID)
	adoptedIDs, remaining, adoptedCovered, err := s.adoptExistingInspectionVideos(ctx, subscription, account, targetPath, missing)
	if err != nil {
		return outcome, err
	}
	if len(adoptedIDs) > 0 {
		outcome.FileIDs = append(outcome.FileIDs, adoptedIDs...)
		outcome.Recorded += len(adoptedIDs)
		outcome.RecordedAired += s.countAiredRecordedFiles(ctx, subscription, adoptedIDs, missing)
		outcome.TargetFiles = len(adoptedIDs)
		outcome.Message = fmt.Sprintf("正式目录已有 %d 个缺失视频，已直接补登记。", len(adoptedIDs))
	}
	if adoptedCovered {
		outcome.Remaining = remaining
		outcome.Covered = true
		return outcome, nil
	}
	missing = remaining
	if ref := candidate.Raw.Deferred; ref != nil {
		if !ref.CanResolve(candidate.Raw.EpisodeRange, missing) {
			outcome.Message = "付费候选的目标季集无法确认。"
			return outcome, nil
		}
		resolved, resolveErr := ref.Resolve(ctx)
		if resolveErr != nil {
			outcome.Message = resolveErr.Error()
			s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "跳过解锁候选。", "reason="+quoteLogValue(outcome.Message))
			return outcome, nil
		}
		before := outcome.Recorded
		defer func() { ref.Report(ctx, outcome.Recorded > before) }()
		linked, ok := normalizeShareCandidate(ResourceSearchCandidate{ShareURL: resolved[0], Title: candidate.Raw.Title})
		if !ok || linked.CloudClientID != account.CloudClientID {
			outcome.Message = "解锁链接与目标网盘不匹配。"
			return outcome, nil
		}
		candidate.Raw.ShareURL, candidate.Raw.AccessCode = linked.ShareURL, linked.AccessCode
		s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "资源解锁成功。", "points="+strconv.Itoa(ref.Spent))
	}
	var result map[string]any
	stagingPath := ""
	transferPath := targetPath
	if s.inspectionTransferCanStage(ctx, account, settings) {
		stagingPath = inspectionStagingPath(settings, task.ID, candidate.ID, account.ID)
		transferPath = stagingPath
	}
	transfer, err := s.beginInspectionTransfer(ctx, task, candidate, account, transferPath, targetPath)
	if err != nil {
		return outcome, err
	}
	if stagingPath != "" {
		result, err = s.transferInspectionViaStaging(ctx, task, subscription, account, settings, candidate, missing, stagingPath, targetPath)
	} else {
		result, err = s.CloudTransfer(ctx, account.ID, candidate.Raw.ShareURL, deref(candidate.Raw.AccessCode), targetPath)
	}
	if err != nil {
		s.finishInspectionTransfer(transfer.ID, "failed", err, result)
		return outcome, err
	}
	now := time.Now().UTC()
	outcome.StagedFiles = len(arrayValue(result["files"]))
	outcome.TargetFiles += outcome.StagedFiles
	_ = s.Store.DB.WithContext(ctx).Model(&store.TransferTask{}).Where("id = ?", transfer.ID).
		Updates(map[string]any{"status": "verifying", "updated_at": now}).Error
	fileIDs, recordErr := s.recordTransferredFiles(ctx, subscription, account, targetPath, result)
	if recordErr != nil {
		s.finishInspectionTransfer(transfer.ID, "failed", recordErr, result)
		return outcome, nil
	}
	outcome.FileIDs = append(outcome.FileIDs, fileIDs...)
	outcome.Recorded += len(fileIDs)
	if item, itemErr := s.ensureSubscriptionMediaItem(ctx, subscription); itemErr == nil {
		_, _ = s.scanItem(ctx, *item)
	}
	outcome.RecordedAired += s.countAiredRecordedFiles(ctx, subscription, fileIDs, missing)
	if outcome.RecordedAired > 0 {
		outcome.Message = fmt.Sprintf("已验证 %d 个文件入库。", outcome.RecordedAired)
	}
	remaining, covered, known, coverageErr := s.inspectionCoverage(ctx, subscription)
	if coverageErr == nil {
		outcome.Remaining = remaining
		if known {
			outcome.Covered = covered
		} else {
			outcome.Covered = outcome.RecordedAired > 0
		}
	}
	s.finishInspectionTransfer(transfer.ID, "succeeded", nil, result)
	return outcome, nil
}

func (s *Service) countAiredRecordedFiles(ctx context.Context, subscription store.Subscription, fileIDs []int64, missing []int) int {
	if len(fileIDs) == 0 {
		return 0
	}
	if subscription.MediaType == "movie" {
		return 1
	}
	targets := map[int]bool{}
	for _, episode := range missing {
		targets[episode] = true
	}
	var files []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).Where("id IN ?", fileIDs).Find(&files).Error; err != nil {
		return 0
	}
	count := 0
	for _, file := range files {
		if file.EpisodeNumber > 0 && (len(targets) == 0 || targets[file.EpisodeNumber]) {
			count++
		}
	}
	return count
}

func (s *Service) recordTransferredFiles(ctx context.Context, subscription store.Subscription, account store.CloudAccount, targetPath string, result map[string]any) ([]int64, error) {
	item, err := s.ensureSubscriptionMediaItem(ctx, subscription)
	if err != nil {
		return nil, err
	}
	rawFiles := arrayValue(result["files"])
	if len(rawFiles) == 0 {
		return nil, NewError("MEDIA_RECORD_FAILED", "转存结果没有文件信息。")
	}
	now := time.Now().UTC()
	fileIDs := make([]int64, 0, len(rawFiles))
	for _, raw := range rawFiles {
		record := objectValue(raw)
		if record == nil {
			continue
		}
		name := textValue(record["name"])
		if name == "" || record["isDirectory"] == true {
			continue
		}
		if !IsVideoFile(name) {
			continue
		}
		seasonNumber := subscription.SeasonNumber
		episodeNumber := 0
		if parsed := ParseEpisodeFromFileName(name); parsed != nil {
			if parsed.SeasonNumber != nil {
				seasonNumber = *parsed.SeasonNumber
			}
			episodeNumber = parsed.EpisodeNumber
		}
		remoteID := textValue(record["fid"])
		if remoteID == "" {
			continue
		}
		size := numberInt64(record["size"])
		row := store.CloudFile{
			CloudAccountID: account.ID, RemoteFileID: remoteID,
			RemotePath: joinPath(targetPath, name), MediaItemID: item.ID,
			SeasonNumber: seasonNumber, EpisodeNumber: episodeNumber,
			State: "present", StrmState: "pending", CreatedAt: now, UpdatedAt: now,
		}
		if size > 0 {
			row.Size = &size
		}
		var existing store.CloudFile
		err := s.Store.DB.WithContext(ctx).
			Where("cloud_account_id = ? AND remote_file_id = ?", account.ID, remoteID).
			First(&existing).Error
		if err == nil {
			_ = s.Store.DB.WithContext(ctx).Model(&existing).Updates(map[string]any{
				"remote_path": row.RemotePath, "media_item_id": item.ID,
				"season_number": row.SeasonNumber, "episode_number": row.EpisodeNumber,
				"size": row.Size, "state": "present", "updated_at": now,
			}).Error
			fileIDs = append(fileIDs, existing.ID)
			continue
		}
		if err := s.Store.DB.WithContext(ctx).Create(&row).Error; err != nil {
			return nil, err
		}
		fileIDs = append(fileIDs, row.ID)
	}
	if len(fileIDs) == 0 {
		return nil, NewError("MEDIA_RECORD_FAILED", "转存结果中没有可识别的视频文件。")
	}
	return fileIDs, nil
}

func (s *Service) ensureSubscriptionMediaItem(ctx context.Context, subscription store.Subscription) (*store.MediaItem, error) {
	var item store.MediaItem
	err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ?",
			subscription.MetadataSource, subscription.MediaType, subscription.ExternalID).
		First(&item).Error
	if err == nil {
		return &item, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}
	now := time.Now().UTC()
	item = store.MediaItem{
		MetadataSource: subscription.MetadataSource, ExternalID: subscription.ExternalID,
		MediaType: subscription.MediaType, Title: subscription.Title, Year: subscription.Year,
		Status: "in_library", MetadataStatus: "partial", CreatedAt: now, UpdatedAt: now,
	}
	if err := s.Store.DB.WithContext(ctx).Create(&item).Error; err != nil {
		return nil, err
	}
	_ = s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).Where("id = ?", subscription.ID).
		Updates(map[string]any{"media_item_id": item.ID, "updated_at": now}).Error
	return &item, nil
}

func objectValue(value any) map[string]any {
	record, _ := value.(map[string]any)
	return record
}

func arrayValue(value any) []any {
	items, _ := value.([]any)
	return items
}

func textValue(value any) string {
	text, _ := value.(string)
	return strings.TrimSpace(text)
}

func numberInt64(value any) int64 {
	switch typed := value.(type) {
	case float64:
		return int64(typed)
	case json.Number:
		parsed, _ := typed.Int64()
		return parsed
	case int64:
		return typed
	case int:
		return int64(typed)
	}
	return 0
}

func (s *Service) failInspectionTask(ctx context.Context, task store.InspectionTask, code, message string, retry bool) {
	if ctx.Err() != nil {
		return
	}
	now := time.Now().UTC()
	attempts := task.Attempts + 1
	if retry {
		settings, err := s.GetSettings(ctx)
		delays := []int{60, 300, 900}
		if err == nil && len(settings.RetryDelaysSeconds) > 0 {
			delays = settings.RetryDelaysSeconds
		}
		if attempts <= len(delays) {
			next := now.Add(time.Duration(delays[attempts-1]) * time.Second)
			_ = s.Store.DB.WithContext(ctx).Model(&task).Updates(map[string]any{
				"status": "retry_wait", "error_code": code, "error_message": message,
				"next_attempt_at": next, "updated_at": now,
			}).Error
			s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "巡检任务等待重试。",
				"errorCode="+code, "attempt="+strconv.Itoa(attempts), "nextAttemptAt="+next.Format(time.RFC3339), "message="+quoteLogValue(message))
			return
		}
	}
	_ = s.Store.DB.WithContext(ctx).Model(&task).Updates(map[string]any{
		"status": "failed", "error_code": code, "error_message": message,
		"next_attempt_at": nil, "updated_at": now,
	}).Error
	var subscription store.Subscription
	_ = s.Store.DB.WithContext(ctx).First(&subscription, task.SubscriptionID).Error
	s.TaskLog(applog.LevelError, "inspection", task.RunID, fmt.Sprintf("巡检任务失败：《%s》第 %d 季。", subscription.Title, subscription.SeasonNumber),
		"errorCode="+code, "attempt="+strconv.Itoa(attempts), "message="+quoteLogValue(message))
	_, _ = s.Notify(ctx, "inspection.failed", "warning",
		"巡检未完成", fmt.Sprintf("《%s》第 %d 季：%s", subscription.Title, subscription.SeasonNumber, message),
		fmt.Sprintf("/tasks/inspection/%d", task.RunID), fmt.Sprintf("inspection:%d", task.ID), nil)
}

func (s *Service) mediaTargetPath(ctx context.Context, subscription store.Subscription, accountID int64) string {
	settings, err := s.GetSettings(ctx)
	if err == nil {
		var item store.MediaItem
		if findErr := s.Store.DB.WithContext(ctx).
			Where(
				"metadata_source = ? AND media_type = ? AND external_id = ?",
				subscription.MetadataSource, subscription.MediaType, subscription.ExternalID,
			).
			First(&item).Error; findErr == nil {
			season := 0
			if subscription.MediaType == "tv" {
				season = subscription.SeasonNumber
			}
			return workDirectoryForItem(settings, item, season)
		}
	}
	item := store.MediaItem{
		Title: subscription.Title, Year: subscription.Year, MediaType: subscription.MediaType,
		MetadataSource: subscription.MetadataSource, ExternalID: subscription.ExternalID,
	}
	season := 0
	if subscription.MediaType == "tv" {
		season = subscription.SeasonNumber
	}
	return workDirectoryForItem(settings, item, season)
}

func BuildMediaSearchQueries(title string, aliases []string, mediaType string, seasonNumber, numberOfSeasons int, year *int, missingEpisodes []int) []string {
	title = strings.TrimSpace(title)
	if title == "" {
		return nil
	}
	queries := []string{title}
	if mediaType == "tv" {
		multiSeason := seasonNumber > 1 || numberOfSeasons > 1
		seen := map[int]bool{}
		episodes := make([]int, 0, len(missingEpisodes))
		for _, episode := range missingEpisodes {
			if episode > 0 && !seen[episode] {
				seen[episode] = true
				episodes = append(episodes, episode)
			}
		}
		if len(episodes) > 0 && len(episodes) <= 3 {
			prefix := ""
			if multiSeason && seasonNumber > 0 {
				prefix = fmt.Sprintf("第%d季 ", seasonNumber)
			}
			for _, episode := range episodes {
				queries = append(queries, strings.TrimSpace(fmt.Sprintf("%s %s第%d集", title, prefix, episode)))
			}
		}
		if multiSeason && seasonNumber > 0 {
			queries = append(queries, fmt.Sprintf("%s 第%d季", title, seasonNumber))
		}
	}
	for _, alias := range aliases {
		if strings.TrimSpace(alias) != "" {
			queries = append(queries, strings.TrimSpace(alias))
		}
	}
	if mediaType == "movie" && year != nil && *year > 0 {
		queries = append(queries, fmt.Sprintf("%s %d", title, *year))
	}
	output := make([]string, 0, len(queries))
	seenQuery := map[string]bool{}
	for _, query := range queries {
		normalized := strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(query)), " "))
		if normalized == "" || seenQuery[normalized] {
			continue
		}
		seenQuery[normalized] = true
		output = append(output, strings.TrimSpace(query))
	}
	return output
}

func (s *Service) selectCandidatePool(ctx context.Context, candidates []ShareCandidate, titles, preferences []string, seasonNumber int, missing []int, limit int) []ShareCandidate {
	seen := map[string]bool{}
	deadHashes := map[string]bool{}
	deadKeys := map[string]bool{}
	hashes := make([]string, 0, len(candidates))
	for _, candidate := range candidates {
		if !seen[candidate.ShareURLHash] {
			hashes = append(hashes, candidate.ShareURLHash)
		}
	}
	if len(hashes) > 0 {
		var dead []store.DeadLink
		if err := s.Store.DB.WithContext(ctx).Where("status = 'dead' AND url_hash IN ?", hashes).Find(&dead).Error; err == nil {
			for _, row := range dead {
				deadHashes[row.URLHash] = true
				deadKeys[row.CloudClientID+":"+row.URLHash] = true
			}
		}
	}
	filtered := make([]ShareCandidate, 0, len(candidates))
	for _, candidate := range candidates {
		key := candidate.CloudClientID + ":" + candidate.ShareURLHash
		if seen[key] || deadHashes[candidate.ShareURLHash] || deadKeys[key] {
			continue
		}
		seen[key] = true
		if !CandidateTitleMatches(candidate.Title, titles) {
			continue
		}
		if !CandidateMatchesSeason(candidate.Title, candidate.EpisodeRange, seasonNumber) {
			continue
		}
		filtered = append(filtered, candidate)
	}
	pool := filtered
	if len(preferences) > 0 {
		preferred := make([]ShareCandidate, 0, len(filtered))
		for _, candidate := range filtered {
			if SourcePreferenceMatches(candidate.Title, preferences) {
				preferred = append(preferred, candidate)
			}
		}
		if len(preferred) > 0 {
			pool = preferred
		}
	}
	ranks := make(map[string]int, len(pool))
	for _, candidate := range pool {
		ranks[candidate.ShareURLHash] = episodeCoverageRank(candidate.Title, candidate.EpisodeRange, seasonNumber, missing)
	}
	sort.SliceStable(pool, func(i, j int) bool {
		if pool[i].Deferred.PaidLast() != pool[j].Deferred.PaidLast() {
			return pool[j].Deferred.PaidLast()
		}
		left, right := ranks[pool[i].ShareURLHash], ranks[pool[j].ShareURLHash]
		if left != right {
			return left > right
		}
		return candidateScore(pool[i], seasonNumber) > candidateScore(pool[j], seasonNumber)
	})
	if limit > 0 && len(pool) > limit {
		pool = pool[:limit]
	}
	return pool
}

func SourcePreferenceMatches(title string, preferences []string) bool {
	normalizedTitle := normalizeForMatch(title)
	for _, preference := range preferences {
		normalizedPreference := normalizeForMatch(preference)
		if normalizedPreference != "" && strings.Contains(normalizedTitle, normalizedPreference) {
			return true
		}
	}
	return false
}

var collectionTitle = regexp.MustCompile(`(?i)全\s*\d+\s*集|合集|季全|Complete`)
var coverageRange = regexp.MustCompile(`(?i)^(?:S(\d{1,2})E)?(\d{1,4})(?:-(?:S(\d{1,2})E)?(\d{1,4}))?$`)

func episodeCoverageRank(title string, span *string, season int, missing []int) int {
	if season <= 0 || len(missing) == 0 {
		return 0
	}
	// An unspecified range matches any episode during filtering, but does not prove coverage.
	var parts []string
	if span != nil {
		parts = coverageRange.FindStringSubmatch(strings.TrimSpace(*span))
	}
	if parts == nil {
		if collectionTitle.MatchString(title) && len(missing) > 1 {
			return len(missing)
		}
		return 0
	}
	startSeason, endSeason := season, season
	if parts[1] != "" {
		startSeason, _ = strconv.Atoi(parts[1])
		endSeason = startSeason
	}
	if parts[3] != "" {
		endSeason, _ = strconv.Atoi(parts[3])
	}
	if season < startSeason || season > endSeason {
		return 0
	}
	start, _ := strconv.Atoi(parts[2])
	end := start
	if parts[4] != "" {
		end, _ = strconv.Atoi(parts[4])
	}
	covered := 0
	for _, target := range missing {
		if (season > startSeason || target >= start) && (season < endSeason || target <= end) {
			covered++
		}
	}
	if len(missing) == 1 && covered == 1 && startSeason == endSeason && start == end {
		return 2
	}
	return covered
}

func candidateScore(candidate ShareCandidate, seasonNumber int) int {
	score := 2
	if candidate.EpisodeRange != nil && *candidate.EpisodeRange != "" {
		score = 1
	}
	if collectionTitle.MatchString(candidate.Title) {
		score += 3
	}
	if candidate.SizeBytes != nil {
		score++
	}
	if seasonNumber > 0 {
		scope := ParseSeasonScope(candidate.Title)
		if !scope.AllSeasons && len(scope.Seasons) == 0 && candidate.EpisodeRange != nil {
			scope = ParseSeasonScope(*candidate.EpisodeRange)
		}
		if scope.AllSeasons {
			score += 3
		} else if containsInt(scope.Seasons, seasonNumber) {
			if len(scope.Seasons) == 1 {
				score += 4
			} else {
				score += 3
			}
		}
	}
	return score
}

func containsInt(values []int, target int) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func (s *Service) inspectionMetadataDetail(ctx context.Context, subscription store.Subscription) *MetadataDetail {
	if subscription.MetadataSource == "" || subscription.ExternalID == "" {
		return nil
	}
	callCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	detail, err := s.MetadataDetail(callCtx, subscription.MetadataSource, subscription.MediaType, subscription.ExternalID)
	if err != nil {
		return nil
	}
	return detail
}

func (s *Service) inspectionCoverage(ctx context.Context, subscription store.Subscription) ([]int, bool, bool, error) {
	var item store.MediaItem
	itemErr := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ?",
			subscription.MetadataSource, subscription.MediaType, subscription.ExternalID).
		First(&item).Error
	hasItem := itemErr == nil
	if subscription.MediaType == "movie" {
		query := s.Store.DB.WithContext(ctx).Model(&store.CoverageRecord{}).
			Where("metadata_source = ? AND media_type = ? AND external_id = ? AND state = 'present'",
				subscription.MetadataSource, subscription.MediaType, subscription.ExternalID)
		var count int64
		if err := query.Count(&count).Error; err != nil {
			return nil, false, false, err
		}
		if count == 0 && hasItem {
			if err := s.Store.DB.WithContext(ctx).Model(&store.CloudFile{}).
				Where("media_item_id = ? AND state = 'present'", item.ID).Count(&count).Error; err != nil {
				return nil, false, false, err
			}
		}
		return nil, count > 0, true, nil
	}
	var episodes []store.Episode
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND external_id = ? AND season_number = ?",
			subscription.MetadataSource, subscription.ExternalID, subscription.SeasonNumber).
		Find(&episodes).Error; err != nil {
		return nil, false, false, err
	}
	if len(episodes) == 0 {
		return nil, false, false, nil
	}
	today := todayInZone(nil)
	present := map[int]bool{}
	var coverage []store.CoverageRecord
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ? AND season_number = ? AND state = 'present'",
			subscription.MetadataSource, subscription.MediaType, subscription.ExternalID, subscription.SeasonNumber).
		Find(&coverage).Error; err != nil {
		return nil, false, false, err
	}
	for _, record := range coverage {
		if record.EpisodeNumber > 0 {
			present[record.EpisodeNumber] = true
		}
	}
	if hasItem {
		var files []store.CloudFile
		if err := s.Store.DB.WithContext(ctx).
			Where("media_item_id = ? AND season_number = ? AND state = 'present'", item.ID, subscription.SeasonNumber).
			Find(&files).Error; err != nil {
			return nil, false, false, err
		}
		for _, file := range files {
			if file.EpisodeNumber > 0 {
				present[file.EpisodeNumber] = true
			}
		}
	}
	activeOffline, _ := s.ActiveOfflineEpisodes(ctx, subscription.MediaType, subscription.ExternalID, subscription.SeasonNumber)
	activeSet := map[int]bool{}
	for _, episode := range activeOffline {
		activeSet[episode] = true
	}
	missing := make([]int, 0)
	for _, episode := range episodes {
		if episode.EpisodeNumber > 0 && isAired(episode.AirDate, today) && !present[episode.EpisodeNumber] && !activeSet[episode.EpisodeNumber] {
			missing = append(missing, episode.EpisodeNumber)
		}
	}
	sort.Ints(missing)
	return missing, len(missing) == 0, true, nil
}

func (s *Service) SearchShareCandidates(ctx context.Context, request ResourceSearchRequest) ([]ShareCandidate, error) {
	return s.searchShareCandidates(ctx, 0, request)
}

func (s *Service) searchShareCandidates(ctx context.Context, taskID int64, request ResourceSearchRequest) ([]ShareCandidate, error) {
	if s.ResourceSearch == nil {
		return []ShareCandidate{}, nil
	}
	response, err := s.ResourceSearch(ctx, request)
	for _, report := range response.Reports {
		s.logResourceSourceReport(taskID, report)
	}
	if response.AvailableSources == 0 {
		s.TaskLog(applog.LevelInfo, "inspection", taskID, "没有可用的资源来源，已跳过资源搜索。", "sources="+strconv.Itoa(len(response.Reports)))
	}
	if err != nil {
		return nil, err
	}
	output := make([]ShareCandidate, 0, len(response.Candidates))
	seen := map[string]bool{}
	for _, item := range response.Candidates {
		candidate, ok := normalizeShareCandidate(item)
		if !ok {
			continue
		}
		key := candidate.CloudClientID + "\x00" + candidate.ShareURLHash
		if seen[key] {
			continue
		}
		seen[key] = true
		output = append(output, candidate)
	}
	return output, nil
}

func (s *Service) logResourceSourceReport(taskID int64, report ResourceSourceReport) {
	details := []string{
		"pluginId=" + report.PluginID,
		"capabilityId=" + report.CapabilityID,
	}
	switch report.Status {
	case "success":
		details = append(details,
			"count="+strconv.Itoa(report.Count),
			"durationMs="+strconv.FormatInt(report.DurationMs, 10),
		)
		s.TaskLog(applog.LevelInfo, "inspection", taskID, "资源来源搜索完成。", details...)
	case "error":
		details = append(details,
			"errorCode="+report.ErrorCode,
			"error="+quoteLogValue(report.ErrorMessage),
			"durationMs="+strconv.FormatInt(report.DurationMs, 10),
		)
		s.TaskLog(applog.LevelWarning, "inspection", taskID, "资源来源搜索失败。", details...)
	case "skipped":
		details = append(details, "reason="+quoteLogValue(report.Reason))
		s.TaskLog(applog.LevelInfo, "inspection", taskID, "资源来源搜索已跳过。", details...)
	}
}

func normalizeShareCandidate(item ResourceSearchCandidate) (ShareCandidate, bool) {
	if item.Deferred != nil {
		if item.Type != "share" {
			return ShareCandidate{}, false
		}
		return ShareCandidate{Deferred: item.Deferred, CloudClientID: item.CloudClientID,
			ShareURLHash: item.Deferred.Key(), Title: item.Title, Source: &item.Source,
			SizeBytes: parseSizeBytes(item.Size), EpisodeRange: parseResourceEpisodeRange(item.EpisodeRange, item.Title)}, true
	}
	parsed, err := url.Parse(strings.TrimSpace(item.ShareURL))
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return ShareCandidate{}, false
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "https" && scheme != "http" {
		return ShareCandidate{}, false
	}
	cloudClientID := detectCloudClient(parsed.Hostname())
	if cloudClientID == "" {
		cloudClientID = strings.ToLower(strings.TrimSpace(item.CloudClientID))
	}
	if cloudClientID == "" || FindCloudClient(cloudClientID) == nil {
		return ShareCandidate{}, false
	}
	query := parsed.Query()
	code := ""
	for _, key := range []string{"pwd", "pass" + "word", "code"} {
		if code == "" {
			code = strings.TrimSpace(query.Get(key))
		}
		query.Del(key)
	}
	parsed.RawQuery = query.Encode()
	parsed.Scheme = scheme
	parsed.Host = strings.ToLower(parsed.Host)
	parsed.Path = strings.TrimRight(parsed.Path, "/")
	parsed.Fragment = ""
	normalized := parsed.String()
	title := strings.TrimSpace(item.Title)
	if title == "" {
		title = normalized
	}
	sizeText := strings.TrimSpace(item.Size)
	if sizeText == "" {
		sizeText = title
	}
	candidate := ShareCandidate{
		CloudClientID: cloudClientID, ShareURL: normalized,
		ShareURLHash: HashString(normalized), Title: title,
		SizeBytes: parseSizeBytes(sizeText), EpisodeRange: parseResourceEpisodeRange(item.EpisodeRange, title),
	}
	if code != "" {
		candidate.AccessCode = &code
	}
	if source := strings.TrimSpace(item.Source); source != "" {
		candidate.Source = &source
	}
	return candidate, true
}

func parseResourceEpisodeRange(raw, title string) *string {
	raw = strings.TrimSpace(raw)
	if raw != "" {
		if parsed := ParseEpisodeRange(raw); parsed != nil {
			return parsed
		}
		return &raw
	}
	return ParseEpisodeRange(title)
}

func detectCloudClient(host string) string {
	host = strings.ToLower(host)
	for _, definition := range CloudClientDefinitions() {
		for _, shareHost := range definition.ShareHosts {
			if host == shareHost || strings.HasSuffix(host, "."+shareHost) {
				return definition.ID
			}
		}
	}
	return ""
}

var sizePattern = regexp.MustCompile(`(?i)(\d+(?:\.\d+)?)\s*(TB|TiB|GB|GiB|MB|MiB|KB|KiB)`)

func parseSizeBytes(title string) *int64 {
	match := sizePattern.FindStringSubmatch(title)
	if match == nil {
		return nil
	}
	value, err := strconv.ParseFloat(match[1], 64)
	if err != nil {
		return nil
	}
	multiplier := float64(1 << 30)
	switch strings.ToUpper(match[2]) {
	case "TB", "TIB":
		multiplier = 1 << 40
	case "GB", "GIB":
		multiplier = 1 << 30
	case "MB", "MIB":
		multiplier = 1 << 20
	case "KB", "KIB":
		multiplier = 1 << 10
	}
	bytes := int64(value * multiplier)
	return &bytes
}

var (
	crossSeasonRangePattern = regexp.MustCompile(`(?i)S(\d{1,2})\s*E(\d{1,4})\s*(?:-|~|～|—|–|至|到)\s*S(\d{1,2})\s*E(\d{1,4})`)
	seasonRangePattern      = regexp.MustCompile(`(?i)S(\d{1,2})\s*E(\d{1,4})\s*(?:-|~|～|—|–|至|到)\s*E?(\d{1,4})`)
	episodeRangePattern     = regexp.MustCompile(`(?i)(?:E|EP|第)\s*(\d{1,3})\s*(?:-|~|至)\s*(?:E|EP|第)?\s*(\d{1,3})\s*集?`)
	episodeOnlyPattern      = regexp.MustCompile(`(?i)(?:E|EP)\s*(\d{1,3})|第\s*(\d{1,3})\s*集`)
	seasonPackPattern       = regexp.MustCompile(`(?:全|共)\s*(\d{1,3})\s*集`)
)

func ParseEpisodeRange(title string) *string {
	if match := crossSeasonRangePattern.FindStringSubmatch(title); match != nil {
		startSeason, _ := strconv.Atoi(match[1])
		startEpisode, _ := strconv.Atoi(match[2])
		endSeason, _ := strconv.Atoi(match[3])
		endEpisode, _ := strconv.Atoi(match[4])
		var value string
		if startSeason == endSeason {
			value = fmt.Sprintf("S%dE%d-%d", startSeason, startEpisode, endEpisode)
		} else {
			value = fmt.Sprintf("S%dE%d-S%dE%d", startSeason, startEpisode, endSeason, endEpisode)
		}
		return &value
	}
	if match := seasonRangePattern.FindStringSubmatch(title); match != nil {
		season, _ := strconv.Atoi(match[1])
		start, _ := strconv.Atoi(match[2])
		end, _ := strconv.Atoi(match[3])
		value := fmt.Sprintf("S%dE%d-%d", season, start, end)
		return &value
	}
	if match := seasonEpisodePattern.FindStringSubmatch(title); match != nil {
		season, _ := strconv.Atoi(match[1])
		episode, _ := strconv.Atoi(match[2])
		value := fmt.Sprintf("S%dE%d", season, episode)
		return &value
	}
	if match := episodeRangePattern.FindStringSubmatch(title); match != nil {
		start, _ := strconv.Atoi(match[1])
		end, _ := strconv.Atoi(match[2])
		value := fmt.Sprintf("%d-%d", start, end)
		return &value
	}
	if match := episodeOnlyPattern.FindStringSubmatch(title); match != nil {
		raw := match[1]
		if raw == "" {
			raw = match[2]
		}
		episode, _ := strconv.Atoi(raw)
		value := strconv.Itoa(episode)
		return &value
	}
	if match := seasonPackPattern.FindStringSubmatch(title); match != nil {
		count, _ := strconv.Atoi(match[1])
		value := fmt.Sprintf("1-%d", count)
		return &value
	}
	return nil
}

func deref(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
