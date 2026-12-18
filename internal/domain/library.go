package domain

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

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
	stats := map[string]any{}
	var failures []string
	for _, step := range steps {
		stepStats, err := s.runStep(ctx, *item, step)
		if err != nil {
			failures = append(failures, step+": "+err.Error())
			stats[step] = map[string]any{"ok": false, "error": err.Error()}
			continue
		}
		stats[step] = stepStats
	}
	finished := time.Now().UTC()
	status := "succeeded"
	summary := "整理完成。"
	row.ErrorMessage = nil
	if len(failures) > 0 {
		status = "failed"
		summary = strings.Join(failures, "；")
		row.ErrorMessage = &summary
	}
	row.Status = status
	row.Summary = summary
	row.Stats = store.JSONString(stats)
	row.FinishedAt = &finished
	row.UpdatedAt = finished
	if err := s.Store.DB.WithContext(ctx).Save(&row).Error; err != nil {
		return nil, err
	}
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
	updated := 0
	now := time.Now().UTC()
	for _, file := range files {
		accounts[file.CloudAccountID] = true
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
		"accountsScanned": len(accounts), "foldersScanned": len(files),
		"presentFiles": len(files), "coverageUpdated": updated,
	}, nil
}

func (s *Service) cleanupItem(ctx context.Context, item store.MediaItem) (map[string]any, error) {
	var removed int64
	if err := s.Store.DB.WithContext(ctx).
		Where("media_item_id = ? AND (remote_file_id = '' OR state = 'missing')", item.ID).
		Delete(&store.CloudFile{}).Error; err != nil {
		return nil, err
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
	removed += result.RowsAffected
	return map[string]any{"removedFiles": removed}, nil
}

func (s *Service) dedupeItem(ctx context.Context, item store.MediaItem) (map[string]any, error) {
	var files []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).Where("media_item_id = ?", item.ID).
		Order("season_number, episode_number, size desc").Find(&files).Error; err != nil {
		return nil, err
	}
	seen := map[string]int64{}
	var deleteIDs []int64
	for _, file := range files {
		key := fmt.Sprintf("%d:%d", file.SeasonNumber, file.EpisodeNumber)
		if _, exists := seen[key]; exists {
			deleteIDs = append(deleteIDs, file.ID)
			continue
		}
		seen[key] = file.ID
	}
	if len(deleteIDs) > 0 {
		if err := s.Store.DB.WithContext(ctx).Where("id IN ?", deleteIDs).Delete(&store.CloudFile{}).Error; err != nil {
			return nil, err
		}
		_ = s.Store.DB.WithContext(ctx).Where("cloud_file_id IN ?", deleteIDs).Delete(&store.CoverageRecord{}).Error
	}
	return map[string]any{"removedDuplicates": len(deleteIDs)}, nil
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
	return map[string]any{"renamedVideos": renamed}, nil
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
	return s.Store.DB.WithContext(ctx).Model(&row).Updates(map[string]any{
		"status": "cancelled", "finished_at": now, "updated_at": now,
	}).Error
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
