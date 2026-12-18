package domain

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

type LibraryFile struct {
	ID            int64     `json:"id"`
	CloudAccount  int64     `json:"cloudAccountId"`
	AccountName   string    `json:"accountName"`
	RemoteFileID  string    `json:"remoteFileId"`
	RemotePath    string    `json:"remotePath"`
	SeasonNumber  int       `json:"seasonNumber"`
	EpisodeNumber int       `json:"episodeNumber"`
	Size          *int64    `json:"size"`
	State         string    `json:"state"`
	StrmState     string    `json:"strmState"`
	StrmPath      *string   `json:"strmPath"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

type LibraryItemView struct {
	MediaItemID    int64         `json:"mediaItemId"`
	MetadataSource string        `json:"metadataSource"`
	ExternalID     string        `json:"externalId"`
	MediaType      string        `json:"mediaType"`
	Title          string        `json:"title"`
	Year           *int          `json:"year"`
	PosterPath     *string       `json:"posterPath"`
	Status         string        `json:"status"`
	DirectoryPath  string        `json:"directoryPath"`
	FileCount      int           `json:"fileCount"`
	EpisodeCount   int           `json:"episodeCount"`
	TotalBytes     int64         `json:"totalBytes"`
	Files          []LibraryFile `json:"files"`
}

type MediaTaskView struct {
	ID             int64          `json:"id"`
	ParentID       *int64         `json:"parentId"`
	MediaItemID    int64          `json:"mediaItemId"`
	MetadataSource string         `json:"metadataSource"`
	ExternalID     string         `json:"externalId"`
	MediaType      string         `json:"mediaType"`
	Title          string         `json:"title"`
	Kind           string         `json:"kind"`
	Status         string         `json:"status"`
	SelectedSteps  []string       `json:"selectedSteps"`
	Stats          map[string]any `json:"stats"`
	Summary        string         `json:"summary"`
	ErrorCode      *string        `json:"errorCode"`
	ErrorMessage   *string        `json:"errorMessage"`
	StartedAt      *time.Time     `json:"startedAt"`
	FinishedAt     *time.Time     `json:"finishedAt"`
	CreatedAt      time.Time      `json:"createdAt"`
}

func (s *Service) findMediaItem(ctx context.Context, identity Identity) (*store.MediaItem, error) {
	var item store.MediaItem
	err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ?",
			identity.MetadataSource, identity.MediaType, identity.ExternalID).
		First(&item).Error
	if err != nil {
		if err == gorm.ErrRecordNotFound {
			return nil, NewError("MEDIA_NOT_FOUND", "媒体不存在。")
		}
		return nil, err
	}
	return &item, nil
}

func (s *Service) ListLibrary(ctx context.Context, query string, limit int) ([]LibraryItemView, error) {
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	dbQuery := s.Store.DB.WithContext(ctx).Model(&store.MediaItem{})
	if strings.TrimSpace(query) != "" {
		dbQuery = dbQuery.Where("lower(title) LIKE ?", "%"+strings.ToLower(strings.TrimSpace(query))+"%")
	}
	var items []store.MediaItem
	if err := dbQuery.Order("updated_at desc").Limit(limit).Find(&items).Error; err != nil {
		return nil, err
	}
	output := make([]LibraryItemView, 0, len(items))
	for _, item := range items {
		view, err := s.mediaItemView(ctx, item, false)
		if err != nil {
			return nil, err
		}
		output = append(output, *view)
	}
	return output, nil
}

func (s *Service) LibraryItem(ctx context.Context, identity Identity) (*LibraryItemView, error) {
	item, err := s.findMediaItem(ctx, identity)
	if err != nil {
		return nil, err
	}
	return s.mediaItemView(ctx, *item, true)
}

func (s *Service) mediaItemView(ctx context.Context, item store.MediaItem, withFiles bool) (*LibraryItemView, error) {
	view := &LibraryItemView{
		MediaItemID: item.ID, MetadataSource: item.MetadataSource, ExternalID: item.ExternalID,
		MediaType: item.MediaType, Title: item.Title, Year: item.Year, PosterPath: item.PosterPath,
		Status: item.Status, Files: []LibraryFile{},
	}
	if item.CustomDirectoryPath != nil {
		view.DirectoryPath = *item.CustomDirectoryPath
	} else {
		view.DirectoryPath = MediaFolderName(item.Title, item.Year)
	}
	var files []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).Where("media_item_id = ?", item.ID).Order("season_number, episode_number").Find(&files).Error; err != nil {
		return nil, err
	}
	episodes := map[string]bool{}
	names := map[int64]string{}
	accountIDs := make([]int64, 0, len(files))
	for _, file := range files {
		if _, ok := names[file.CloudAccountID]; !ok {
			accountIDs = append(accountIDs, file.CloudAccountID)
		}
	}
	if len(accountIDs) > 0 {
		var accounts []store.CloudAccount
		_ = s.Store.DB.WithContext(ctx).Where("id IN ?", accountIDs).Find(&accounts).Error
		for _, account := range accounts {
			names[account.ID] = account.DisplayName
		}
	}
	view.FileCount = len(files)
	for _, file := range files {
		episodes[fmt.Sprintf("%d:%d", file.SeasonNumber, file.EpisodeNumber)] = true
		if file.Size != nil {
			view.TotalBytes += *file.Size
		}
		if withFiles {
			view.Files = append(view.Files, LibraryFile{
				ID: file.ID, CloudAccount: file.CloudAccountID, AccountName: names[file.CloudAccountID],
				RemoteFileID: file.RemoteFileID, RemotePath: file.RemotePath,
				SeasonNumber: file.SeasonNumber, EpisodeNumber: file.EpisodeNumber,
				Size: file.Size, State: file.State, StrmState: file.StrmState,
				StrmPath: file.StrmPath, UpdatedAt: file.UpdatedAt,
			})
		}
	}
	view.EpisodeCount = len(episodes)
	return view, nil
}

func (s *Service) DeleteLibraryItem(ctx context.Context, identity Identity) error {
	item, err := s.findMediaItem(ctx, identity)
	if err != nil {
		return err
	}
	var active int64
	if err := s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).
		Where("metadata_source = ? AND external_id = ? AND media_type = ? AND status = 'active'",
			identity.MetadataSource, identity.ExternalID, identity.MediaType).
		Count(&active).Error; err != nil {
		return err
	}
	if active > 0 {
		return NewError("MEDIA_HAS_ACTIVE_SUBSCRIPTION", "媒体仍有活跃订阅，不能移除。")
	}
	return s.Store.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("media_item_id = ?", item.ID).Delete(&store.CloudFile{}).Error; err != nil {
			return err
		}
		if err := tx.Where("media_item_id = ?", item.ID).Delete(&store.CoverageRecord{}).Error; err != nil {
			return err
		}
		if err := tx.Where("media_item_id = ?", item.ID).Delete(&store.Episode{}).Error; err != nil {
			return err
		}
		return tx.Delete(&store.MediaItem{}, item.ID).Error
	})
}

func (s *Service) RunMediaStep(ctx context.Context, identity Identity, step string) (*MediaTaskView, error) {
	item, err := s.findMediaItem(ctx, identity)
	if err != nil {
		return nil, err
	}
	return s.runMediaTask(ctx, item, step, []string{step})
}

func (s *Service) RunWorkOrganize(ctx context.Context, identity Identity, steps []string) (*MediaTaskView, error) {
	item, err := s.findMediaItem(ctx, identity)
	if err != nil {
		return nil, err
	}
	if len(steps) == 0 {
		return nil, NewError("VALIDATION_ERROR", "请至少选择一个整理步骤。")
	}
	return s.runMediaTask(ctx, item, "work", steps)
}

func (s *Service) runMediaTask(ctx context.Context, item *store.MediaItem, kind string, steps []string) (*MediaTaskView, error) {
	now := time.Now().UTC()
	row := store.MediaTask{
		MediaItemID: item.ID, MetadataSource: item.MetadataSource, ExternalID: item.ExternalID,
		MediaType: item.MediaType, Title: item.Title, Kind: kind, Status: "running",
		SelectedSteps: store.JSONString(steps), Stats: "{}", Summary: "",
		StartedAt: &now, CreatedAt: now, UpdatedAt: now,
	}
	if err := s.Store.DB.WithContext(ctx).Create(&row).Error; err != nil {
		return nil, err
	}
	db := s.Store.DB.WithContext(ctx)
	if kind == "work" {
		children := make([]store.MediaTask, 0, len(steps))
		for _, step := range steps {
			child := store.MediaTask{
				ParentID: &row.ID, MediaItemID: item.ID, MetadataSource: item.MetadataSource,
				ExternalID: item.ExternalID, MediaType: item.MediaType, Title: item.Title,
				Kind: step, Status: "queued", SelectedSteps: store.JSONString([]string{step}),
				Stats: "{}", Summary: "", CreatedAt: now, UpdatedAt: now,
			}
			if err := db.Create(&child).Error; err != nil {
				return nil, err
			}
			children = append(children, child)
		}
		s.TaskLog(applog.LevelInfo, "work", row.ID, "开始作品整理。",
			"title="+quoteLogValue(item.Title), "steps="+strings.Join(steps, ","))
		stepStats := map[string]any{}
		failures := []string{}
		succeeded := 0
		for index, step := range steps {
			child := children[index]
			started := time.Now().UTC()
			_ = db.Model(&child).Updates(map[string]any{
				"status": "running", "started_at": started, "updated_at": started,
			}).Error
			s.TaskLog(applog.LevelInfo, "work", row.ID, fmt.Sprintf("开始执行步骤 %s。", mediaTaskLabel(step)))
			s.TaskLog(applog.LevelInfo, step, child.ID, fmt.Sprintf("开始执行%s。", mediaTaskLabel(step)))
			stats, err := s.runStep(ctx, *item, step)
			finished := time.Now().UTC()
			if err != nil {
				failures = append(failures, step+": "+err.Error())
				childStats := map[string]any{"failed": 1, "ok": false, "error": err.Error()}
				stepStats[step] = childStats
				summary := fmt.Sprintf("%s失败：%s", mediaTaskLabel(step), err.Error())
				_ = db.Model(&child).Updates(map[string]any{
					"status": "failed", "stats": store.JSONString(childStats), "summary": summary,
					"error_message": err.Error(), "finished_at": finished, "updated_at": finished,
				}).Error
				s.TaskLog(applog.LevelError, step, child.ID, fmt.Sprintf("%s失败。", mediaTaskLabel(step)), "error="+quoteLogValue(err.Error()))
				s.TaskLog(applog.LevelWarning, "work", row.ID, fmt.Sprintf("步骤 %s 失败，继续执行后续步骤。", mediaTaskLabel(step)), "error="+quoteLogValue(err.Error()))
				continue
			}
			succeeded++
			stepStats[step] = stats
			summary := summarizeMediaStep(step, stats)
			_ = db.Model(&child).Updates(map[string]any{
				"status": "succeeded", "stats": store.JSONString(stats), "summary": summary,
				"finished_at": finished, "updated_at": finished,
			}).Error
			s.TaskLog(applog.LevelInfo, step, child.ID, fmt.Sprintf("%s完成。", mediaTaskLabel(step)), "stats="+quoteLogValue(mapSummary(stats)))
			s.TaskLog(applog.LevelInfo, "work", row.ID, fmt.Sprintf("步骤 %s 完成。", mediaTaskLabel(step)), "summary="+quoteLogValue(summary))
		}
		finished := time.Now().UTC()
		failedSteps := len(steps) - succeeded
		status := "succeeded"
		if failedSteps == len(steps) {
			status = "failed"
		} else if failedSteps > 0 {
			status = "partial_failed"
		}
		workStats := map[string]any{
			"selectedSteps": len(steps), "succeededSteps": succeeded,
			"failedSteps": failedSteps, "cancelledSteps": 0, "steps": stepStats,
		}
		summary := summarizeWork(steps, stepStats)
		row.ErrorMessage = nil
		if status != "succeeded" {
			message := summary
			if len(failures) > 0 {
				message = strings.Join(failures, "；")
			}
			row.ErrorMessage = &message
		}
		row.Status = status
		row.Summary = summary
		row.Stats = store.JSONString(workStats)
		row.FinishedAt = &finished
		row.UpdatedAt = finished
		if err := db.Save(&row).Error; err != nil {
			return nil, err
		}
		s.TaskLog(statusLogLevel(status), "work", row.ID, "作品整理结束。",
			"status="+status, "summary="+quoteLogValue(summary))
		view := mediaTaskView(row)
		return &view, nil
	}

	s.TaskLog(applog.LevelInfo, kind, row.ID, fmt.Sprintf("开始执行%s。", mediaTaskLabel(kind)),
		"title="+quoteLogValue(item.Title))
	stats, err := s.runStep(ctx, *item, kind)
	finished := time.Now().UTC()
	status := "succeeded"
	summary := ""
	row.ErrorMessage = nil
	if err != nil {
		status = "failed"
		summary = fmt.Sprintf("%s失败：%s", mediaTaskLabel(kind), err.Error())
		row.ErrorMessage = &summary
		stats = map[string]any{"failed": 1, "ok": false, "error": err.Error()}
		s.TaskLog(applog.LevelError, kind, row.ID, fmt.Sprintf("%s失败。", mediaTaskLabel(kind)), "error="+quoteLogValue(err.Error()))
	} else {
		summary = summarizeMediaStep(kind, stats)
		s.TaskLog(applog.LevelInfo, kind, row.ID, fmt.Sprintf("%s完成。", mediaTaskLabel(kind)), "stats="+quoteLogValue(mapSummary(stats)))
	}
	row.Status = status
	row.Summary = summary
	row.Stats = store.JSONString(stats)
	row.FinishedAt = &finished
	row.UpdatedAt = finished
	if err := db.Save(&row).Error; err != nil {
		return nil, err
	}
	s.TaskLog(statusLogLevel(status), kind, row.ID, fmt.Sprintf("%s任务结束。", mediaTaskLabel(kind)),
		"status="+status, "summary="+quoteLogValue(summary))
	view := mediaTaskView(row)
	return &view, nil
}

func (s *Service) runStep(ctx context.Context, item store.MediaItem, step string) (map[string]any, error) {
	switch step {
	case "scan":
		return s.scanItem(ctx, item)
	case "cleanup":
		return s.cleanupItem(ctx, item)
	case "dedupe":
		return s.dedupeItem(ctx, item)
	case "rename":
		return s.renameItem(ctx, item)
	default:
		return nil, NewError("VALIDATION_ERROR", "未知整理步骤："+step)
	}
}

func (s *Service) scanItem(ctx context.Context, item store.MediaItem) (map[string]any, error) {
	var files []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).Where("media_item_id = ?", item.ID).Find(&files).Error; err != nil {
		return nil, err
	}
	accounts := map[int64]bool{}
	folders := map[string]bool{}
	updated := 0
	now := time.Now().UTC()
	for _, file := range files {
		accounts[file.CloudAccountID] = true
		if directory := pathDir(file.RemotePath); directory != "" {
			folders[directory] = true
		}
		var existing store.CoverageRecord
		err := s.Store.DB.WithContext(ctx).
			Where("media_item_id = ? AND season_number = ? AND episode_number = ? AND cloud_account_id = ?",
				item.ID, file.SeasonNumber, file.EpisodeNumber, file.CloudAccountID).
			First(&existing).Error
		if err == nil {
			if err := s.Store.DB.WithContext(ctx).Model(&existing).Updates(map[string]any{
				"cloud_file_id": file.ID, "state": "present", "verified_at": now, "updated_at": now,
			}).Error; err != nil {
				return nil, err
			}
			continue
		}
		record := store.CoverageRecord{
			MetadataSource: item.MetadataSource, MediaType: item.MediaType, ExternalID: item.ExternalID,
			MediaItemID: &item.ID, SeasonNumber: file.SeasonNumber, EpisodeNumber: file.EpisodeNumber,
			CloudAccountID: file.CloudAccountID, CloudFileID: file.ID, State: "present",
			VerifiedAt: now, CreatedAt: now, UpdatedAt: now,
		}
		if err := s.Store.DB.WithContext(ctx).Create(&record).Error; err != nil {
			return nil, err
		}
		updated++
	}
	return map[string]any{
		"accountsScanned": len(accounts), "foldersScanned": len(folders),
		"missingFolders": 0, "filesFound": len(files), "filesAdded": 0,
		"presentFiles": len(files), "coverageUpdated": updated, "failed": 0,
	}, nil
}

func (s *Service) cleanupItem(ctx context.Context, item store.MediaItem) (map[string]any, error) {
	removedFiles := s.Store.DB.WithContext(ctx).
		Where("media_item_id = ? AND (remote_file_id = '' OR state = 'missing')", item.ID).
		Delete(&store.CloudFile{})
	if removedFiles.Error != nil {
		return nil, removedFiles.Error
	}
	var remaining []int64
	if err := s.Store.DB.WithContext(ctx).Model(&store.CloudFile{}).
		Where("media_item_id = ?", item.ID).Pluck("id", &remaining).Error; err != nil {
		return nil, err
	}
	query := s.Store.DB.WithContext(ctx).Where("media_item_id = ?", item.ID)
	if len(remaining) > 0 {
		query = query.Where("cloud_file_id NOT IN ?", remaining)
	}
	result := query.Delete(&store.CoverageRecord{})
	if result.Error != nil {
		return nil, result.Error
	}
	return map[string]any{
		"accountsScanned": 0, "foldersScanned": 0, "missingFolders": 0,
		"removedFiles": removedFiles.RowsAffected, "coverageRemoved": result.RowsAffected, "failed": 0,
	}, nil
}

func (s *Service) dedupeItem(ctx context.Context, item store.MediaItem) (map[string]any, error) {
	var files []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).Where("media_item_id = ?", item.ID).
		Order("season_number, episode_number, size desc").Find(&files).Error; err != nil {
		return nil, err
	}
	seen := map[string]int64{}
	groupCounts := map[string]int{}
	var deleteIDs []int64
	var freedBytes int64
	for _, file := range files {
		key := fmt.Sprintf("%d:%d", file.SeasonNumber, file.EpisodeNumber)
		groupCounts[key]++
		if _, exists := seen[key]; exists {
			deleteIDs = append(deleteIDs, file.ID)
			if file.Size != nil {
				freedBytes += *file.Size
			}
			continue
		}
		seen[key] = file.ID
	}
	duplicateGroups := 0
	for _, count := range groupCounts {
		if count > 1 {
			duplicateGroups++
		}
	}
	if len(deleteIDs) > 0 {
		if err := s.Store.DB.WithContext(ctx).Where("id IN ?", deleteIDs).Delete(&store.CloudFile{}).Error; err != nil {
			return nil, err
		}
		_ = s.Store.DB.WithContext(ctx).Where("cloud_file_id IN ?", deleteIDs).Delete(&store.CoverageRecord{}).Error
	}
	return map[string]any{
		"groupsScanned": len(seen), "duplicateGroups": duplicateGroups,
		"deletedVideos": len(deleteIDs), "deletedSubtitles": 0, "freedBytes": freedBytes,
		"registeredFiles": 0, "coverageUpdated": 0, "failed": 0, "removedDuplicates": len(deleteIDs),
	}, nil
}

func (s *Service) renameItem(ctx context.Context, item store.MediaItem) (map[string]any, error) {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	var files []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).Where("media_item_id = ?", item.ID).Find(&files).Error; err != nil {
		return nil, err
	}
	parts := settings.NamingParts
	if item.MediaType == "movie" {
		parts = settings.MovieNamingParts
	}
	renamed := 0
	now := time.Now().UTC()
	for _, file := range files {
		extension := FileExtension(file.RemotePath)
		if extension == "" {
			extension = ".mkv"
		}
		seasonNumber := file.SeasonNumber
		episodeNumber := file.EpisodeNumber
		values := NamingValues{
			TitleZh: item.Title, Year: item.Year, SeasonNumber: &seasonNumber,
			EpisodeNumber: &episodeNumber, EpisodePadding: settings.EpisodePadding,
		}
		if item.OriginalTitle != nil {
			values.TitleEn = *item.OriginalTitle
		}
		stem := BuildNamingStem(parts, values)
		if stem == "" {
			continue
		}
		directory := pathDir(file.RemotePath)
		next := joinPath(directory, stem+extension)
		if next == file.RemotePath {
			continue
		}
		if err := s.Store.DB.WithContext(ctx).Model(&file).Updates(map[string]any{
			"remote_path": next, "strm_state": "pending", "updated_at": now,
		}).Error; err != nil {
			return nil, err
		}
		renamed++
	}
	return map[string]any{
		"accountsScanned": 0, "foldersScanned": 0, "missingFolders": 0,
		"renamedVideos": renamed, "renamedSubtitles": 0, "failed": 0,
	}, nil
}

func pathDir(value string) string {
	index := strings.LastIndex(value, "/")
	if index < 0 {
		return ""
	}
	return value[:index]
}

func joinPath(directory, name string) string {
	if directory == "" {
		return name
	}
	return strings.TrimRight(directory, "/") + "/" + name
}

func (s *Service) ListMediaTasks(ctx context.Context, kind string, limit int) ([]MediaTaskView, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	query := s.Store.DB.WithContext(ctx).Order("created_at desc").Limit(limit)
	if kind != "" {
		query = query.Where("kind = ?", kind)
	}
	var rows []store.MediaTask
	if err := query.Find(&rows).Error; err != nil {
		return nil, err
	}
	output := make([]MediaTaskView, 0, len(rows))
	for _, row := range rows {
		output = append(output, mediaTaskView(row))
	}
	return output, nil
}

func (s *Service) GetMediaTask(ctx context.Context, id int64) (*MediaTaskView, error) {
	var row store.MediaTask
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		return nil, NewError("MEDIA_NOT_FOUND", "任务不存在。")
	}
	view := mediaTaskView(row)
	return &view, nil
}

func (s *Service) StopMediaTask(ctx context.Context, id int64) error {
	var row store.MediaTask
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		return NewError("MEDIA_NOT_FOUND", "任务不存在。")
	}
	if row.Status != "running" && row.Status != "pending" {
		return NewError("TASK_NOT_RUNNING", "任务不在运行中。")
	}
	now := time.Now().UTC()
	cancelled := func() map[string]any {
		return map[string]any{
			"status": "cancelled", "finished_at": now, "updated_at": now,
		}
	}
	db := s.Store.DB.WithContext(ctx)
	if err := db.Model(&row).Updates(cancelled()).Error; err != nil {
		return err
	}
	var children []store.MediaTask
	if err := db.Where("parent_id = ? AND status IN ?", row.ID, []string{"queued", "running"}).
		Find(&children).Error; err != nil {
		return err
	}
	for _, child := range children {
		if err := db.Model(&child).Updates(cancelled()).Error; err != nil {
			return err
		}
		s.TaskLog(applog.LevelWarning, child.Kind, child.ID, "任务已停止。")
	}
	s.TaskLog(applog.LevelWarning, row.Kind, row.ID, "任务已停止。",
		fmt.Sprintf("cancelledSteps=%d", len(children)))
	return nil
}

func mediaTaskLabel(kind string) string {
	switch kind {
	case "inspection":
		return "巡检"
	case "organize":
		return "整理"
	case "reconcile":
		return "核对"
	case "scan":
		return "扫描入库"
	case "cleanup":
		return "媒体清理"
	case "dedupe":
		return "文件去重"
	case "rename":
		return "重命名"
	case "work":
		return "作品整理"
	default:
		return kind
	}
}

func mapSummary(values map[string]any) string {
	if len(values) == 0 {
		return "{}"
	}
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, key := range keys {
		parts = append(parts, fmt.Sprintf("%s=%v", key, values[key]))
	}
	return strings.Join(parts, " ")
}

func mediaTaskView(row store.MediaTask) MediaTaskView {
	var steps []string
	_ = json.Unmarshal([]byte(row.SelectedSteps), &steps)
	if steps == nil {
		steps = []string{}
	}
	stats := map[string]any{}
	_ = json.Unmarshal([]byte(row.Stats), &stats)
	return MediaTaskView{
		ID: row.ID, ParentID: row.ParentID, MediaItemID: row.MediaItemID,
		MetadataSource: row.MetadataSource, ExternalID: row.ExternalID,
		MediaType: row.MediaType, Title: row.Title, Kind: row.Kind, Status: row.Status,
		SelectedSteps: steps, Stats: stats, Summary: row.Summary,
		ErrorCode: row.ErrorCode, ErrorMessage: row.ErrorMessage,
		StartedAt: row.StartedAt, FinishedAt: row.FinishedAt, CreatedAt: row.CreatedAt,
	}
}

func (s *Service) LibraryStats(ctx context.Context) (map[string]any, error) {
	var files int64
	var bytes int64
	db := s.Store.DB.WithContext(ctx)
	if err := db.Model(&store.CloudFile{}).Count(&files).Error; err != nil {
		return nil, err
	}
	_ = db.Model(&store.CloudFile{}).Select("coalesce(sum(size), 0)").Scan(&bytes).Error
	return map[string]any{"files": files, "bytes": bytes}, nil
}

func (s *Service) SortedAccounts(ctx context.Context) []store.CloudAccount {
	var rows []store.CloudAccount
	_ = s.Store.DB.WithContext(ctx).Where("status <> ?", "disabled").Find(&rows).Error
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].ID < rows[j].ID })
	return rows
}
