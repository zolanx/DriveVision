package domain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

const (
	maxImportScanDepth   = 20
	maxImportScanEntries = 50000
)

var errImportStopped = errors.New("import stopped")

type scannedImportFile struct {
	ID       string
	ParentID string
	Name     string
	Path     string
	Size     int64
}

type importScanResult struct {
	Videos         []scannedImportFile
	Subtitles      []scannedImportFile
	FoldersScanned int
}

func (s *Service) runLibraryImport(importID int64) {
	s.runLibraryImportContext(context.Background(), importID)
}

func (s *Service) startLibraryImport(importID int64) {
	if s.Tasks == nil {
		go s.runLibraryImport(importID)
		return
	}
	if err := s.Tasks.Go(func(ctx context.Context) {
		s.runLibraryImportContext(ctx, importID)
	}); err != nil {
		s.Logger.Warn("library import not started", "import", importID, "error", err)
	}
}

func (s *Service) runLibraryImportContext(ctx context.Context, importID int64) {
	var row store.LibraryImport
	if err := s.Store.DB.WithContext(ctx).First(&row, importID).Error; err != nil {
		return
	}
	now := time.Now().UTC()
	claim := s.Store.DB.WithContext(ctx).Model(&store.LibraryImport{}).
		Where("id = ? AND status = ?", importID, "queued").
		Updates(map[string]any{
			"status": "running", "started_at": now, "finished_at": nil,
			"error_code": nil, "error_message": nil, "updated_at": now,
		})
	if claim.Error != nil || claim.RowsAffected == 0 {
		return
	}
	row.Status = "running"
	row.StartedAt = &now
	row.FinishedAt = nil
	row.ErrorCode = nil
	row.ErrorMessage = nil
	s.TaskLog(applog.LevelInfo, "import", importID, "开始导入。", "folder="+quoteLogValue(row.FolderPath))

	runErr := s.executeLibraryImport(ctx, &row)
	stopped := s.importStopRequested(importID) || errors.Is(runErr, errImportStopped)
	finalCtx := context.WithoutCancel(ctx)

	var items []store.LibraryImportItem
	_ = s.Store.DB.WithContext(finalCtx).Where("import_id = ?", importID).Find(&items).Error
	previous := decodeImportStats(row.Stats)
	stats := computeImportStats(items, previous.FoldersScanned, previous.SkippedSubtitles)

	finished := time.Now().UTC()
	status := "succeeded"
	summary := importStatsSummary(stats)
	var code, message *string
	switch {
	case stopped:
		status = "cancelled"
		summary = "已停止。"
		s.TaskLog(applog.LevelWarning, "import", importID, "导入已停止。")
	case runErr != nil && errors.Is(runErr, context.Canceled) && s.ShuttingDown():
		status = "interrupted"
		code = stringPtr("IMPORT_INTERRUPTED")
		message = stringPtr("应用退出，导入已中断，可重试。")
		summary = "应用退出，导入已中断。"
		s.TaskLog(applog.LevelWarning, "import", importID, "导入已中断。")
	case runErr != nil:
		status = "failed"
		code = stringPtr("IMPORT_FAILED")
		if errors.Is(runErr, context.Canceled) {
			code = stringPtr("IMPORT_INTERRUPTED")
		}
		message = stringPtr(runErr.Error())
		summary = "导入失败：" + runErr.Error()
		s.TaskLog(applog.LevelError, "import", importID, "导入失败。", "error="+quoteLogValue(runErr.Error()))
	default:
		status = deriveImportStatus(stats)
		summary = importStatsSummary(stats)
		if stats.Failed > 0 {
			message = stringPtr(fmt.Sprintf("%d 个条目失败，请在任务内查看。", stats.Failed))
		}
		s.TaskLog(statusLogLevel(status), "import", importID, "导入结束。",
			"status="+status, "summary="+quoteLogValue(summary))
	}
	if status == "interrupted" {
		_ = s.Store.DB.WithContext(finalCtx).Model(&store.LibraryImportItem{}).
			Where("import_id = ? AND state = ?", importID, "running").
			Updates(map[string]any{"state": "pending", "updated_at": finished}).Error
	}
	_ = s.Store.DB.WithContext(finalCtx).Model(&store.LibraryImport{}).Where("id = ?", importID).Updates(map[string]any{
		"status": status, "stats": store.JSONString(importStatsMap(stats)), "summary": summary,
		"error_code": code, "error_message": message, "finished_at": finished, "updated_at": finished,
	}).Error
	s.clearImportStop(importID)
}

func (s *Service) executeLibraryImport(ctx context.Context, row *store.LibraryImport) error {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return fmt.Errorf("读取设置失败：%w", err)
	}
	scan, err := s.scanImportFolder(ctx, *row)
	if err != nil {
		return err
	}
	matchCache := map[string]ImportMatchResult{}
	videoItems := map[string]*store.LibraryImportItem{}
	for _, file := range scan.Videos {
		if s.importStopRequested(row.ID) {
			return errImportStopped
		}
		item, err := s.upsertImportVideo(ctx, *row, file, matchCache)
		if err != nil {
			return err
		}
		videoItems[file.ID] = item
	}
	skippedSubtitles := 0
	for _, file := range scan.Subtitles {
		if s.importStopRequested(row.ID) {
			return errImportStopped
		}
		matched, err := s.upsertImportSubtitle(ctx, *row, file, scan.Videos, videoItems, settings)
		if err != nil {
			return err
		}
		if !matched {
			skippedSubtitles++
		}
	}
	s.saveImportProgress(ctx, row.ID, scan.FoldersScanned, skippedSubtitles)

	var pending []store.LibraryImportItem
	if err := s.Store.DB.WithContext(ctx).
		Where("import_id = ? AND state IN ?", row.ID, []string{"pending", "running"}).
		Order("is_subtitle, id").Find(&pending).Error; err != nil {
		return err
	}
	for index := range pending {
		if s.importStopRequested(row.ID) {
			return errImportStopped
		}
		item := &pending[index]
		if item.MatchStatus != "matched" || item.ExternalID == "" {
			continue
		}
		item.State = "running"
		item.UpdatedAt = time.Now().UTC()
		if err := s.saveImportItem(ctx, item); err != nil {
			return err
		}
		stopped := s.processImportItem(ctx, *row, settings, item)
		item.UpdatedAt = time.Now().UTC()
		if err := s.saveImportItem(ctx, item); err != nil {
			return err
		}
		if stopped {
			return errImportStopped
		}
	}
	return nil
}

func (s *Service) scanImportFolder(ctx context.Context, row store.LibraryImport) (importScanResult, error) {
	result := importScanResult{}
	type frame struct {
		id    string
		path  string
		depth int
	}
	rootPath := row.FolderPath
	if strings.TrimSpace(rootPath) == "" {
		rootPath = "/"
	}
	stack := []frame{{id: row.FolderID, path: rootPath, depth: 0}}
	visited := map[string]bool{}
	if row.FolderID != "" {
		visited[row.FolderID] = true
	}
	totalEntries := 0
	for len(stack) > 0 {
		if s.importStopRequested(row.ID) {
			return result, errImportStopped
		}
		if err := ctx.Err(); err != nil {
			return result, err
		}
		current := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		entries, err := s.CloudList(ctx, row.CloudAccountID, current.id)
		if err != nil {
			return result, fmt.Errorf("无法读取目录 %s：%w", current.path, err)
		}
		result.FoldersScanned++
		for _, entry := range entries {
			totalEntries++
			if totalEntries > maxImportScanEntries {
				return result, fmt.Errorf("目录内容过多，已停止扫描。")
			}
			if entry.ID == "" || strings.TrimSpace(entry.Name) == "" {
				continue
			}
			entryPath := joinPath(current.path, entry.Name)
			if entry.IsDir {
				if IsIgnoredImportFolder(entry.Name) || strings.HasPrefix(entry.Name, ".") {
					continue
				}
				if visited[entry.ID] {
					continue
				}
				if current.depth >= maxImportScanDepth {
					return result, fmt.Errorf("目录层级过深：%s", entryPath)
				}
				visited[entry.ID] = true
				stack = append(stack, frame{id: entry.ID, path: entryPath, depth: current.depth + 1})
				continue
			}
			if IsIgnoredImportName(entry.Name) {
				continue
			}
			file := scannedImportFile{
				ID: entry.ID, ParentID: entry.ParentID, Name: entry.Name, Path: entryPath, Size: entry.Size,
			}
			if file.ParentID == "" {
				file.ParentID = current.id
			}
			switch {
			case IsVideoFile(entry.Name):
				result.Videos = append(result.Videos, file)
			case IsSubtitleFile(entry.Name):
				result.Subtitles = append(result.Subtitles, file)
			}
		}
	}
	sort.SliceStable(result.Videos, func(left, right int) bool { return result.Videos[left].Path < result.Videos[right].Path })
	sort.SliceStable(result.Subtitles, func(left, right int) bool { return result.Subtitles[left].Path < result.Subtitles[right].Path })
	return result, nil
}

func (s *Service) upsertImportVideo(ctx context.Context, row store.LibraryImport, file scannedImportFile, cache map[string]ImportMatchResult) (*store.LibraryImportItem, error) {
	var existing store.LibraryImportItem
	err := s.Store.DB.WithContext(ctx).Where("import_id = ? AND file_id = ?", row.ID, file.ID).First(&existing).Error
	isNew := errors.Is(err, gorm.ErrRecordNotFound)
	if err != nil && !isNew {
		return nil, err
	}
	if !isNew && (existing.State == "done" || existing.State == "ignored" || existing.State == "skipped") {
		return &existing, nil
	}
	folderName := importParentFolderName(file.Path, row.FolderName)
	parsed := ParseImportWork(file.Name, folderName)
	workKey := buildImportWorkKey(parsed)
	matchSource := ImportMatchSource{
		FileName: file.Name, FolderName: folderName,
		FolderPath: importMatchFolderPath(file.Path, row.FolderPath),
	}
	item := existing
	now := time.Now().UTC()
	if isNew {
		item = store.LibraryImportItem{
			ImportID: row.ID, CloudAccountID: row.CloudAccountID, FileID: file.ID,
			Candidates: "[]", CreatedAt: now, UpdatedAt: now,
		}
	}
	item.WorkKey = workKey
	item.SourcePath = file.Path
	if !item.Migrated {
		item.ParentID = file.ParentID
		item.FileName = file.Name
		if isNew || item.CurrentPath == "" {
			item.CurrentPath = file.Path
		}
	}
	item.Size = file.Size
	item.IsSubtitle = false
	if item.MatchStatus != "matched" || item.ExternalID == "" {
		result, ok := cache[workKey]
		if !ok {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			result = s.matchImportWork(ctx, parsed, matchSource)
			cache[workKey] = result
		}
		applyImportMatch(&item, parsed, result)
	} else if item.State == "failed" || item.State == "running" {
		item.State = "pending"
		item.ErrorMessage = nil
	}
	if item.State == "" {
		item.State = "pending"
	}
	item.UpdatedAt = now
	if isNew {
		if err := s.Store.DB.WithContext(ctx).Create(&item).Error; err != nil {
			return nil, err
		}
	} else if err := s.Store.DB.WithContext(ctx).Save(&item).Error; err != nil {
		return nil, err
	}
	return &item, nil
}

func applyImportMatch(item *store.LibraryImportItem, parsed ImportWorkKey, result ImportMatchResult) {
	candidates := result.Candidates
	if candidates == nil {
		candidates = []ImportMatchCandidate{}
	}
	if encoded, err := json.Marshal(candidates); err == nil {
		item.Candidates = string(encoded)
	} else {
		item.Candidates = "[]"
	}
	item.MatchReason = result.Reason
	item.ErrorMessage = nil
	if result.Matched && result.Candidate != nil {
		candidate := result.Candidate
		item.MatchMode = result.Mode
		item.MatchStatus = "matched"
		item.MetadataSource = candidate.MetadataSource
		item.ExternalID = candidate.ExternalID
		item.Title = candidate.Title
		item.OriginalTitle = candidate.OriginalTitle
		item.Year = candidate.Year
		item.MediaType = candidate.MediaType
		if candidate.MediaType == "tv" {
			item.SeasonNumber = parsed.SeasonNumber
			if item.SeasonNumber <= 0 {
				item.SeasonNumber = 1
			}
			item.EpisodeNumber = parsed.EpisodeNumber
		} else {
			item.SeasonNumber = 0
			item.EpisodeNumber = 0
		}
		item.State = "pending"
		return
	}
	item.MatchMode = result.Mode
	item.MatchStatus = "unmatched"
	item.MetadataSource = ""
	item.ExternalID = ""
	item.Title = parsed.Title
	item.OriginalTitle = ""
	item.Year = parsed.Year
	item.MediaType = parsed.MediaType
	item.SeasonNumber = parsed.SeasonNumber
	item.EpisodeNumber = parsed.EpisodeNumber
	item.State = "pending"
}

func (s *Service) upsertImportSubtitle(ctx context.Context, row store.LibraryImport, file scannedImportFile, videos []scannedImportFile, videoItems map[string]*store.LibraryImportItem, settings *Settings) (bool, error) {
	var best *store.LibraryImportItem
	bestScore := 0
	var bestSize int64 = -1
	for _, video := range videos {
		if video.ParentID != file.ParentID {
			continue
		}
		videoItem := videoItems[video.ID]
		if videoItem == nil {
			continue
		}
		subtitle := MediaFile{FID: file.ID, Name: file.Name, Size: file.Size, Path: file.Path}
		videoMedia := MediaFile{FID: video.ID, Name: video.Name, Size: video.Size, Path: video.Path}
		if len(MatchSubtitlesForVideo([]MediaFile{subtitle}, videoMedia, settings.SubtitleLanguages)) == 0 {
			continue
		}
		score := importSubtitleScore(file.Name, video.Name)
		if score <= 0 {
			continue
		}
		if best == nil || score > bestScore || (score == bestScore && video.Size > bestSize) {
			best = videoItem
			bestScore = score
			bestSize = video.Size
		}
	}
	if best == nil {
		return false, nil
	}
	var existing store.LibraryImportItem
	err := s.Store.DB.WithContext(ctx).Where("import_id = ? AND file_id = ?", row.ID, file.ID).First(&existing).Error
	isNew := errors.Is(err, gorm.ErrRecordNotFound)
	if err != nil && !isNew {
		return false, err
	}
	if !isNew && (existing.State == "done" || existing.State == "ignored" || existing.State == "skipped") {
		return true, nil
	}
	now := time.Now().UTC()
	item := existing
	if isNew {
		item = store.LibraryImportItem{
			ImportID: row.ID, CloudAccountID: row.CloudAccountID, FileID: file.ID,
			Candidates: "[]", CreatedAt: now, UpdatedAt: now,
		}
	}
	item.SourcePath = file.Path
	if !item.Migrated {
		item.ParentID = file.ParentID
		item.FileName = file.Name
		if isNew || item.CurrentPath == "" {
			item.CurrentPath = file.Path
		}
	}
	item.Size = file.Size
	item.IsSubtitle = true
	videoID := best.ID
	item.VideoItemID = &videoID
	item.WorkKey = best.WorkKey
	item.MediaType = best.MediaType
	item.SeasonNumber = best.SeasonNumber
	item.EpisodeNumber = best.EpisodeNumber
	item.MatchMode = best.MatchMode
	item.MatchStatus = best.MatchStatus
	item.MetadataSource = best.MetadataSource
	item.ExternalID = best.ExternalID
	item.Title = best.Title
	item.OriginalTitle = best.OriginalTitle
	item.Year = best.Year
	item.Candidates = best.Candidates
	item.MatchReason = best.MatchReason
	if item.State == "" || item.State == "failed" || item.State == "running" {
		item.State = "pending"
		item.ErrorMessage = nil
	}
	item.UpdatedAt = now
	if isNew {
		if err := s.Store.DB.WithContext(ctx).Create(&item).Error; err != nil {
			return false, err
		}
	} else if err := s.Store.DB.WithContext(ctx).Save(&item).Error; err != nil {
		return false, err
	}
	return true, nil
}

func importSubtitleScore(subtitleName, videoName string) int {
	subBase := NormalizeStem(subtitleName)
	videoBase := NormalizeStem(videoName)
	if subBase != "" && videoBase != "" {
		switch {
		case subBase == videoBase:
			return 100
		case strings.HasPrefix(subBase, videoBase):
			return 90
		case strings.HasPrefix(videoBase, subBase):
			return 80
		}
	}
	subEpisode := ParseEpisodeFromFileName(subtitleName)
	videoEpisode := ParseEpisodeFromFileName(videoName)
	if subEpisode != nil && videoEpisode != nil && subEpisode.EpisodeNumber == videoEpisode.EpisodeNumber {
		if subEpisode.SeasonNumber == nil || videoEpisode.SeasonNumber == nil || *subEpisode.SeasonNumber == *videoEpisode.SeasonNumber {
			return 60
		}
	}
	return 0
}

func (s *Service) processImportItem(ctx context.Context, row store.LibraryImport, settings *Settings, item *store.LibraryImportItem) bool {
	if item.IsSubtitle && row.MigrateFiles && !item.SourceDeleted && item.VideoItemID != nil {
		var video store.LibraryImportItem
		if err := s.Store.DB.WithContext(ctx).First(&video, *item.VideoItemID).Error; err == nil &&
			!(video.Migrated && video.SourceDeleted) {
			item.State = "pending"
			return false
		}
	}
	if row.MigrateFiles && !item.SourceDeleted {
		if s.importStopRequested(row.ID) {
			item.State = "pending"
			return true
		}
		stopped := s.migrateImportItem(ctx, row, settings, item)
		if stopped || item.State == "failed" {
			return stopped
		}
	}

	if !row.MigrateFiles && row.RenameFiles && !item.Renamed {
		if s.importStopRequested(row.ID) {
			item.State = "pending"
			return true
		}
		newName := s.importRenamedFileName(settings, *item)
		switch {
		case newName == "" || newName == item.FileName:
			item.Renamed = true
		case s.CloudRename == nil:
			setImportItemWarning(item, "当前网盘客户端不支持文件重命名。")
		default:
			entries, err := s.CloudList(ctx, row.CloudAccountID, item.ParentID)
			if err != nil {
				setImportItemWarning(item, "重命名前检查目录失败："+err.Error())
				break
			}
			existing := findCloudEntryByName(entries, newName)
			if existing != nil && existing.ID != item.FileID {
				setImportItemWarning(item, "重命名目标已存在同名文件："+newName)
				break
			}
			if existing != nil && existing.ID == item.FileID {
				item.Renamed = true
				item.FileName = existing.Name
				item.CurrentPath = joinPath(pathDir(item.CurrentPath), existing.Name)
				item.TargetPath = item.CurrentPath
				break
			}
			if err := s.CloudRename(ctx, row.CloudAccountID, item.FileID, newName); err != nil {
				setImportItemWarning(item, "重命名失败："+err.Error())
				break
			}
			item.Renamed = true
			item.FileName = newName
			item.CurrentPath = joinPath(pathDir(item.CurrentPath), newName)
			item.TargetPath = item.CurrentPath
		}
	}

	if !item.IsSubtitle && !item.Registered {
		if s.importStopRequested(row.ID) {
			item.State = "pending"
			return true
		}
		if err := s.registerImportVideo(ctx, row, settings, item); err != nil {
			markImportItemFailed(item, err.Error())
			return false
		}
		item.Registered = true
	}

	if !item.IsSubtitle && row.AddSubscriptions && !item.Subscribed {
		if s.importStopRequested(row.ID) {
			item.State = "pending"
			return true
		}
		if _, err := s.subscribeImportVideo(ctx, row, item); err != nil {
			setImportItemWarning(item, "添加订阅失败："+err.Error())
		} else {
			item.Subscribed = true
		}
	}

	item.State = "done"
	return false
}

func (s *Service) migrateImportItem(ctx context.Context, row store.LibraryImport, settings *Settings, item *store.LibraryImportItem) bool {
	if item.Migrated && item.TargetFileID == "" {
		item.TargetFileID = item.FileID
		item.SourceDeleted = true
		if !s.persistImportItem(ctx, item) {
			return false
		}
	}
	if !item.SourceDeleted && (s.CloudCopy == nil || s.CloudDelete == nil) {
		markImportItemFailed(item, "当前网盘客户端不支持复制并删除的迁移方式。")
		return false
	}
	targetDir := s.importTargetDirectory(ctx, row, settings, *item)
	if item.TargetPath == "" || !item.Migrated {
		item.TargetPath = joinPath(targetDir, item.FileName)
	}
	if !item.Migrated {
		if s.importStopRequested(row.ID) {
			item.State = "pending"
			return true
		}
		targetID, entries, found, err := s.resolveCloudFolder(ctx, row.CloudAccountID, targetDir)
		if err != nil {
			markImportItemFailed(item, "迁移前检查目标目录失败："+err.Error())
			return false
		}
		if found {
			existing := findCloudEntryByName(entries, item.FileName)
			if existing != nil {
				switch {
				case existing.ID == item.FileID:
					item.Migrated = true
					item.TargetFileID = existing.ID
					item.ParentID = targetID
					item.FileName = existing.Name
					item.CurrentPath = joinPath(targetDir, existing.Name)
					item.TargetPath = item.CurrentPath
					item.SourceDeleted = true
					if !s.persistImportItem(ctx, item) {
						return false
					}
				case item.CopyStarted && (item.Size <= 0 || existing.Size == item.Size):
					item.Migrated = true
					item.TargetFileID = existing.ID
					item.ParentID = targetID
					item.FileName = existing.Name
					item.CurrentPath = joinPath(targetDir, existing.Name)
					item.TargetPath = item.CurrentPath
					if !s.persistImportItem(ctx, item) {
						return false
					}
				default:
					markImportItemFailed(item, "目标目录已存在同名文件："+existing.Name)
					return false
				}
			}
		}
		if row.RenameFiles && !item.Renamed && found {
			newName := s.importRenamedFileName(settings, *item)
			if newName != "" && newName != item.FileName {
				targetID := item.TargetFileID
				if targetID == "" {
					targetID = item.FileID
				}
				if conflict := findCloudEntryByName(entries, newName); conflict != nil && conflict.ID != targetID {
					markImportItemFailed(item, "重命名目标已存在同名文件："+newName+"。源文件已保留。")
					return false
				}
			}
		}
		if !item.Migrated {
			sourceName := pathBase(item.SourcePath)
			if sourceName == "" {
				sourceName = item.FileName
			}
			if !item.CopyStarted {
				item.CopyStarted = true
				if !s.persistImportItem(ctx, item) {
					return false
				}
			}
			if err := s.CloudCopy(ctx, row.CloudAccountID, []CloudEntry{{
				ID: item.FileID, Name: sourceName, Size: item.Size,
			}}, targetDir); err != nil {
				markImportItemFailed(item, "复制文件失败："+err.Error()+"。源文件已保留。")
				return false
			}
			verifiedID, foundEntry, verifyErr := s.verifyImportTargetEntry(
				ctx, row.CloudAccountID, targetDir, sourceName, "", item.FileID,
			)
			if verifyErr != nil {
				markImportItemFailed(item, "复制后查询目标目录失败："+verifyErr.Error()+"。源文件已保留。")
				return false
			}
			if foundEntry == nil {
				markImportItemFailed(item, "复制已提交，但目标目录暂未找到文件（已重试 3 次，每次间隔 3 秒）。源文件已保留，可稍后重试。")
				return false
			}
			item.Migrated = true
			item.TargetFileID = foundEntry.ID
			item.ParentID = verifiedID
			item.FileName = foundEntry.Name
			item.CurrentPath = joinPath(targetDir, foundEntry.Name)
			item.TargetPath = item.CurrentPath
			if !s.persistImportItem(ctx, item) {
				return false
			}
		}
	}
	if row.RenameFiles && !item.Renamed {
		if s.importStopRequested(row.ID) {
			item.State = "pending"
			return true
		}
		newName := s.importRenamedFileName(settings, *item)
		switch {
		case newName == "" || newName == item.FileName:
			item.Renamed = true
		case s.CloudRename == nil:
			markImportItemFailed(item, "当前网盘客户端不支持文件重命名，源文件未删除。")
			return false
		default:
			targetID := item.TargetFileID
			if targetID == "" {
				targetID = item.FileID
			}
			entries, err := s.CloudList(ctx, row.CloudAccountID, item.ParentID)
			if err != nil {
				markImportItemFailed(item, "重命名前检查目标目录失败："+err.Error()+"。源文件已保留。")
				return false
			}
			existing := findCloudEntryByName(entries, newName)
			if existing != nil && existing.ID != targetID {
				markImportItemFailed(item, "重命名目标已存在同名文件："+newName+"。源文件已保留。")
				return false
			}
			if existing == nil {
				if err := s.CloudRename(ctx, row.CloudAccountID, targetID, newName); err != nil {
					markImportItemFailed(item, "重命名失败："+err.Error()+"。源文件已保留。")
					return false
				}
				_, renamedEntry, verifyErr := s.verifyImportTargetEntry(
					ctx, row.CloudAccountID, targetDir, newName, targetID, "",
				)
				if verifyErr != nil {
					markImportItemFailed(item, "重命名后查询目标目录失败："+verifyErr.Error()+"。源文件已保留。")
					return false
				}
				if renamedEntry == nil {
					markImportItemFailed(item, "重命名已提交，但目标目录暂未找到新文件名（已重试 3 次，每次间隔 3 秒）。源文件已保留，可稍后重试。")
					return false
				}
			}
			item.Renamed = true
			item.FileName = newName
			item.CurrentPath = joinPath(targetDir, newName)
			item.TargetPath = item.CurrentPath
			if !s.persistImportItem(ctx, item) {
				return false
			}
		}
	}
	if !item.SourceDeleted {
		if s.importStopRequested(row.ID) {
			item.State = "pending"
			return true
		}
		sourceName := pathBase(item.SourcePath)
		if sourceName == "" {
			sourceName = item.FileName
		}
		if err := s.CloudDelete(ctx, row.CloudAccountID, []CloudEntry{{
			ID: item.FileID, Name: sourceName, Size: item.Size,
		}}); err != nil {
			markImportItemFailed(item, "删除原文件失败："+err.Error()+"。目标文件已保留，可重试删除。")
			return false
		}
		item.SourceDeleted = true
		if !s.persistImportItem(ctx, item) {
			return false
		}
	}
	return false
}

func (s *Service) verifyImportTargetEntry(ctx context.Context, accountID int64, targetDir, name, expectedID, excludeID string) (string, *CloudEntry, error) {
	retries := s.ImportVerifyRetries
	if retries <= 0 {
		retries = 3
	}
	var lastErr error
	for attempt := 0; attempt <= retries; attempt++ {
		if attempt > 0 {
			if err := s.waitImportVerify(ctx); err != nil {
				return "", nil, err
			}
		}
		folderID, entries, found, err := s.resolveCloudFolder(ctx, accountID, targetDir)
		if err != nil {
			lastErr = err
			continue
		}
		if !found {
			lastErr = nil
			continue
		}
		for index := range entries {
			entry := &entries[index]
			if entry.IsDir || strings.TrimSpace(entry.ID) == "" {
				continue
			}
			if name != "" && !strings.EqualFold(entry.Name, name) {
				continue
			}
			if expectedID != "" && entry.ID != expectedID {
				continue
			}
			if excludeID != "" && entry.ID == excludeID {
				continue
			}
			return folderID, entry, nil
		}
		lastErr = nil
	}
	return "", nil, lastErr
}

func (s *Service) waitImportVerify(ctx context.Context) error {
	interval := s.ImportVerifyInterval
	if interval <= 0 {
		interval = 3 * time.Second
	}
	if s.importVerifySleep != nil {
		return s.importVerifySleep(ctx, interval)
	}
	timer := time.NewTimer(interval)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (s *Service) persistImportItem(ctx context.Context, item *store.LibraryImportItem) bool {
	item.UpdatedAt = time.Now().UTC()
	if err := s.saveImportItem(ctx, item); err != nil {
		markImportItemFailed(item, "保存迁移状态失败："+err.Error())
		return false
	}
	return true
}

func markImportItemFailed(item *store.LibraryImportItem, message string) {
	item.State = "failed"
	item.ErrorMessage = stringPtr(message)
}

func setImportItemWarning(item *store.LibraryImportItem, message string) {
	if item.ErrorMessage != nil && *item.ErrorMessage != "" {
		if !strings.Contains(*item.ErrorMessage, message) {
			item.ErrorMessage = stringPtr(*item.ErrorMessage + "；" + message)
		}
		return
	}
	item.ErrorMessage = stringPtr(message)
}

func (s *Service) registerImportVideo(ctx context.Context, row store.LibraryImport, settings *Settings, item *store.LibraryImportItem) error {
	detail, err := s.importDetail(ctx, item.MetadataSource, item.MediaType, item.ExternalID)
	if err != nil || detail == nil {
		return fmt.Errorf("读取元数据失败。")
	}
	identity := Identity{MetadataSource: item.MetadataSource, MediaType: item.MediaType, ExternalID: item.ExternalID}
	mediaItem, err := s.ensureMediaItem(ctx, identity, detail)
	if err != nil {
		return fmt.Errorf("写入媒体条目失败：%w", err)
	}
	if mediaItem.CustomDirectoryPath == nil || strings.TrimSpace(*mediaItem.CustomDirectoryPath) == "" {
		directory := "未分类"
		if resolved, resolveErr := ResolveDirectoryPath(settings.CustomDirectoryRules, detail); resolveErr == nil && strings.TrimSpace(resolved) != "" {
			directory = strings.Trim(strings.TrimSpace(resolved), "/")
		}
		now := time.Now().UTC()
		if err := s.Store.DB.WithContext(ctx).Model(&store.MediaItem{}).Where("id = ?", mediaItem.ID).
			Updates(map[string]any{"custom_directory_path": directory, "updated_at": now}).Error; err != nil {
			return fmt.Errorf("保存作品目录失败：%w", err)
		}
		mediaItem.CustomDirectoryPath = stringPtr(directory)
	}
	now := time.Now().UTC()
	targetFileID := strings.TrimSpace(item.TargetFileID)
	if targetFileID == "" {
		targetFileID = item.FileID
	}
	if targetFileID != item.FileID {
		if err := s.Store.DB.WithContext(ctx).Model(&store.CloudFile{}).
			Where("cloud_account_id = ? AND remote_file_id = ?", row.CloudAccountID, item.FileID).
			Updates(map[string]any{"state": "missing", "updated_at": now}).Error; err != nil {
			return fmt.Errorf("更新原文件记录失败：%w", err)
		}
	}
	var file store.CloudFile
	err = s.Store.DB.WithContext(ctx).
		Where("cloud_account_id = ? AND remote_file_id = ?", row.CloudAccountID, targetFileID).
		First(&file).Error
	switch {
	case err == nil:
		updates := map[string]any{
			"remote_path": item.CurrentPath, "media_item_id": mediaItem.ID,
			"season_number": item.SeasonNumber, "episode_number": item.EpisodeNumber,
			"state": "present", "updated_at": now,
		}
		if item.Size > 0 {
			updates["size"] = item.Size
		}
		if err := s.Store.DB.WithContext(ctx).Model(&file).Updates(updates).Error; err != nil {
			return fmt.Errorf("更新文件记录失败：%w", err)
		}
	case errors.Is(err, gorm.ErrRecordNotFound):
		file = store.CloudFile{
			CloudAccountID: row.CloudAccountID, RemoteFileID: targetFileID, RemotePath: item.CurrentPath,
			MediaItemID: mediaItem.ID, SeasonNumber: item.SeasonNumber, EpisodeNumber: item.EpisodeNumber,
			State: "present", StrmState: "pending", CreatedAt: now, UpdatedAt: now,
		}
		if item.Size > 0 {
			size := item.Size
			file.Size = &size
		}
		if err := s.Store.DB.WithContext(ctx).Create(&file).Error; err != nil {
			return fmt.Errorf("写入文件记录失败：%w", err)
		}
	default:
		return fmt.Errorf("读取文件记录失败：%w", err)
	}
	return s.refreshImportCoverage(ctx, *mediaItem, *item, settings)
}

func (s *Service) refreshImportCoverage(ctx context.Context, mediaItem store.MediaItem, item store.LibraryImportItem, settings *Settings) error {
	var files []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).
		Where("media_item_id = ? AND cloud_account_id = ? AND season_number = ? AND episode_number = ? AND state = ?",
			mediaItem.ID, item.CloudAccountID, item.SeasonNumber, item.EpisodeNumber, "present").
		Order("id").Find(&files).Error; err != nil {
		return err
	}
	if len(files) == 0 {
		return nil
	}
	best := files[0]
	for _, candidate := range files[1:] {
		if betterImportVersion(candidate, best, settings.SourcePreferences) {
			best = candidate
		}
	}
	now := time.Now().UTC()
	var records []store.CoverageRecord
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ? AND season_number = ? AND episode_number = ? AND cloud_account_id = ?",
			mediaItem.MetadataSource, mediaItem.MediaType, mediaItem.ExternalID,
			item.SeasonNumber, item.EpisodeNumber, item.CloudAccountID).
		Order("id").Find(&records).Error; err != nil {
		return err
	}
	if len(records) == 0 {
		record := store.CoverageRecord{
			MetadataSource: mediaItem.MetadataSource, MediaType: mediaItem.MediaType, ExternalID: mediaItem.ExternalID,
			MediaItemID: &mediaItem.ID, SeasonNumber: item.SeasonNumber, EpisodeNumber: item.EpisodeNumber,
			CloudAccountID: item.CloudAccountID, CloudFileID: best.ID, State: "present",
			VerifiedAt: now, CreatedAt: now, UpdatedAt: now,
		}
		return s.Store.DB.WithContext(ctx).Create(&record).Error
	}
	if err := s.Store.DB.WithContext(ctx).Model(&store.CoverageRecord{}).Where("id = ?", records[0].ID).
		Updates(map[string]any{
			"media_item_id": mediaItem.ID, "cloud_file_id": best.ID, "state": "present",
			"verified_at": now, "updated_at": now,
		}).Error; err != nil {
		return err
	}
	for _, extra := range records[1:] {
		_ = s.Store.DB.WithContext(ctx).Delete(&store.CoverageRecord{}, extra.ID).Error
	}
	return nil
}

func betterImportVersion(candidate, current store.CloudFile, preferences []string) bool {
	candidatePreferred := len(preferences) > 0 && SourcePreferenceMatches(pathBase(candidate.RemotePath), preferences)
	currentPreferred := len(preferences) > 0 && SourcePreferenceMatches(pathBase(current.RemotePath), preferences)
	if candidatePreferred != currentPreferred {
		return candidatePreferred
	}
	var candidateSize, currentSize int64
	if candidate.Size != nil {
		candidateSize = *candidate.Size
	}
	if current.Size != nil {
		currentSize = *current.Size
	}
	if candidateSize != currentSize {
		return candidateSize > currentSize
	}
	return candidate.ID < current.ID
}

func (s *Service) subscribeImportVideo(ctx context.Context, row store.LibraryImport, item *store.LibraryImportItem) (bool, error) {
	identity := Identity{MetadataSource: item.MetadataSource, MediaType: item.MediaType, ExternalID: item.ExternalID}
	seasons := []int{0}
	if item.MediaType == "tv" {
		season := item.SeasonNumber
		if season <= 0 {
			season = 1
		}
		seasons = []int{season}
	}
	var existing int64
	if err := s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).
		Where("metadata_source = ? AND media_type = ? AND external_id = ? AND season_number = ? AND status IN ?",
			identity.MetadataSource, identity.MediaType, identity.ExternalID, seasons[0], []string{"active", "completed"}).
		Count(&existing).Error; err != nil {
		return false, err
	}
	if existing > 0 {
		return false, nil
	}
	detail, err := s.importDetail(ctx, identity.MetadataSource, identity.MediaType, identity.ExternalID)
	if err != nil || detail == nil {
		return false, fmt.Errorf("读取元数据失败。")
	}
	mediaItem, err := s.ensureMediaItem(ctx, identity, detail)
	if err != nil {
		return false, err
	}
	accountID := row.CloudAccountID
	result, err := s.createSubscriptionsWithDetail(ctx, identity, detail, mediaItem, seasons, &accountID, "system", "import", "import", func(season int) ([]MetadataEpisode, error) {
		if identity.MediaType != "tv" {
			return nil, nil
		}
		if identity.MetadataSource == "tmdb" {
			return s.importMetadataSeason(ctx, identity.ExternalID, season)
		}
		return s.MetadataSeason(ctx, identity.MetadataSource, identity.ExternalID, season)
	})
	if err != nil {
		return false, err
	}
	return result != nil && len(result.Subscriptions) > 0, nil
}

func (s *Service) importDetail(ctx context.Context, source, mediaType, externalID string) (*MetadataDetail, error) {
	if strings.TrimSpace(source) == "" {
		source = "tmdb"
	}
	if source == "tmdb" {
		return s.importMetadataDetail(ctx, mediaType, externalID)
	}
	return s.MetadataDetail(ctx, source, mediaType, externalID)
}

func (s *Service) importTargetDirectory(ctx context.Context, row store.LibraryImport, settings *Settings, item store.LibraryImportItem) string {
	directory := "未分类"
	var mediaItem store.MediaItem
	err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ?", item.MetadataSource, item.MediaType, item.ExternalID).
		First(&mediaItem).Error
	if err == nil && mediaItem.CustomDirectoryPath != nil && strings.TrimSpace(*mediaItem.CustomDirectoryPath) != "" {
		directory = strings.TrimSpace(*mediaItem.CustomDirectoryPath)
	} else if detail, detailErr := s.importDetail(ctx, item.MetadataSource, item.MediaType, item.ExternalID); detailErr == nil && detail != nil {
		if resolved, resolveErr := ResolveDirectoryPath(settings.CustomDirectoryRules, detail); resolveErr == nil && strings.TrimSpace(resolved) != "" {
			directory = strings.Trim(strings.TrimSpace(resolved), "/")
		}
	}
	root := strings.TrimSpace(settings.LibraryRoot)
	if root == "" {
		root = "/DriveVision"
	}
	root = strings.TrimRight(root, "/")
	segments := []string{}
	if root != "" {
		segments = append(segments, strings.Trim(root, "/"))
	}
	if directory = strings.Trim(strings.TrimSpace(directory), "/"); directory != "" {
		segments = append(segments, directory)
	}
	segments = append(segments, workFolderName(settings, item.Title, item.OriginalTitle, item.Year, item.MetadataSource, item.ExternalID))
	if item.MediaType == "tv" {
		season := item.SeasonNumber
		if season <= 0 {
			season = 1
		}
		segments = append(segments, fmt.Sprintf("Season %02d", season))
	}
	return "/" + strings.Join(segments, "/")
}

func (s *Service) importRenamedFileName(settings *Settings, item store.LibraryImportItem) string {
	extension := FileExtension(item.FileName)
	if extension == "" {
		extension = FileExtension(item.SourcePath)
	}
	stem := importNamingStem(settings, item)
	if stem == "" {
		return ""
	}
	if !item.IsSubtitle {
		return stem + extension
	}
	if language := DetectSubtitleLanguage(item.FileName); language != "" {
		return stem + "." + language + extension
	}
	return stem + extension
}

func importNamingStem(settings *Settings, item store.LibraryImportItem) string {
	parts := settings.NamingParts
	if item.MediaType == "movie" {
		parts = settings.MovieNamingParts
	}
	season := item.SeasonNumber
	episode := item.EpisodeNumber
	values := NamingValues{
		TitleZh: item.Title, TitleEn: item.OriginalTitle, Year: item.Year,
		SeasonNumber: &season, EpisodeNumber: &episode, EpisodePadding: settings.EpisodePadding,
	}
	metadata := ParseVideoMetadata(item.FileName)
	values.Resolution = metadata.Resolution
	values.Source = metadata.Source
	values.VideoCodec = metadata.VideoCodec
	values.AudioCodec = metadata.AudioCodec
	values.Edition = metadata.Edition
	return BuildNamingStem(parts, values)
}

func (s *Service) resolveCloudFolder(ctx context.Context, accountID int64, folderPath string) (string, []CloudEntry, bool, error) {
	if s.CloudList == nil {
		return "", nil, false, fmt.Errorf("当前网盘客户端不支持浏览目录。")
	}
	segments := PathSegments(folderPath)
	parentID := ""
	for _, segment := range segments {
		entries, err := s.CloudList(ctx, accountID, parentID)
		if err != nil {
			return "", nil, false, err
		}
		folder := findCloudEntryByName(entries, segment)
		if folder == nil || !folder.IsDir {
			return "", nil, false, nil
		}
		parentID = folder.ID
	}
	entries, err := s.CloudList(ctx, accountID, parentID)
	if err != nil {
		return "", nil, false, err
	}
	return parentID, entries, true, nil
}

func findCloudEntryByName(entries []CloudEntry, name string) *CloudEntry {
	for index := range entries {
		if strings.TrimSpace(entries[index].ID) != "" && entries[index].Name == name {
			return &entries[index]
		}
	}
	for index := range entries {
		if strings.TrimSpace(entries[index].ID) != "" && strings.EqualFold(entries[index].Name, name) {
			return &entries[index]
		}
	}
	return nil
}

func findCloudEntryByID(entries []CloudEntry, id string) *CloudEntry {
	for index := range entries {
		if entries[index].ID == id {
			return &entries[index]
		}
	}
	return nil
}

func importParentFolderName(filePath, fallback string) string {
	directory := pathDir(filePath)
	if directory == "" {
		return fallback
	}
	if index := strings.LastIndex(directory, "/"); index >= 0 {
		return directory[index+1:]
	}
	return directory
}

func buildImportWorkKey(parsed ImportWorkKey) string {
	title := normalizeForMatch(parsed.Title)
	if title == "" {
		return ""
	}
	year := ""
	if parsed.Year != nil {
		year = strconv.Itoa(*parsed.Year)
	}
	return title + "|" + year + "|" + parsed.MediaType
}

func pathBase(value string) string {
	value = strings.ReplaceAll(value, "\\", "/")
	if index := strings.LastIndex(value, "/"); index >= 0 {
		return value[index+1:]
	}
	return value
}

func (s *Service) saveImportProgress(ctx context.Context, importID int64, foldersScanned, skippedSubtitles int) {
	var items []store.LibraryImportItem
	if err := s.Store.DB.WithContext(ctx).Where("import_id = ?", importID).Find(&items).Error; err != nil {
		return
	}
	stats := computeImportStats(items, foldersScanned, skippedSubtitles)
	_ = s.Store.DB.WithContext(ctx).Model(&store.LibraryImport{}).Where("id = ?", importID).Updates(map[string]any{
		"stats": store.JSONString(importStatsMap(stats)), "summary": importStatsSummary(stats),
		"updated_at": time.Now().UTC(),
	}).Error
}

func (s *Service) saveImportItem(ctx context.Context, item *store.LibraryImportItem) error {
	return s.Store.DB.WithContext(ctx).Save(item).Error
}
