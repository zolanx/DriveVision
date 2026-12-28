package domain

import (
	"context"
	"encoding/json"
	"errors"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
)

func (s *Service) SelectOfflineFiles(ctx context.Context, item store.OfflineItem, files []offline.File) ([]string, error) {
	if item.Mode == "download" || len(files) == 0 {
		return nil, nil
	}
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	var staged []inspectionStagedFile
	for _, file := range files {
		name := strings.ReplaceAll(file.Name, "\\", "/")
		if file.ID == "" || name == "" {
			return nil, nil
		}
		staged = append(staged, inspectionStagedFile{Path: name, Entry: CloudEntry{ID: file.ID, Name: path.Base(name), Size: file.Size}})
	}
	var selected inspectionStagedSelection
	if item.Mode == "subscription" {
		selected, err = selectOfflineSubscription(item, staged, settings.SubtitleLanguages)
	} else {
		selected, err = selectOfflineLibraryFiles(item, staged, settings.SubtitleLanguages)
	}
	if err != nil {
		return nil, err
	}
	var ids []string
	for _, file := range append(selected.Videos, selected.Subtitles...) {
		ids = append(ids, file.Entry.ID)
	}
	return ids, nil
}

func selectOfflineLibraryFiles(item store.OfflineItem, files []inspectionStagedFile, languages []string) (inspectionStagedSelection, error) {
	if item.MediaType != "movie" && item.MediaType != "tv" {
		return inspectionStagedSelection{}, nil
	}
	var episodes []int
	if item.Episodes != "" {
		if err := json.Unmarshal([]byte(item.Episodes), &episodes); err != nil {
			return inspectionStagedSelection{}, err
		}
	}
	if len(episodes) == 0 && item.EpisodeNumber > 0 {
		episodes = []int{item.EpisodeNumber}
	}
	if item.MediaType == "tv" && len(episodes) == 0 {
		return inspectionStagedSelection{}, nil
	}
	var eligible []inspectionStagedFile
	for _, file := range files {
		if ignoredOfflineFile(file.Path) {
			continue
		}
		if parsed := ParseEpisodeFromFileName(file.Entry.Name); item.MediaType == "tv" && parsed != nil && parsed.SeasonNumber != nil && *parsed.SeasonNumber != item.SeasonNumber {
			continue
		}
		eligible = append(eligible, file)
	}
	sub := store.Subscription{MediaType: item.MediaType, SeasonNumber: item.SeasonNumber}
	return selectInspectionStagedFiles(eligible, sub, episodes, languages), nil
}

func selectOfflineSubscription(item store.OfflineItem, files []inspectionStagedFile, languages []string) (inspectionStagedSelection, error) {
	var episodes []int
	if item.Episodes != "" {
		if err := json.Unmarshal([]byte(item.Episodes), &episodes); err != nil {
			return inspectionStagedSelection{}, err
		}
	}
	if len(episodes) == 0 && item.EpisodeNumber > 0 {
		episodes = []int{item.EpisodeNumber}
	}
	var eligible []inspectionStagedFile
	for _, file := range files {
		if ignoredOfflineFile(file.Path) {
			continue
		}
		if parsed := ParseEpisodeFromFileName(file.Entry.Name); item.MediaType == "tv" && parsed != nil && parsed.SeasonNumber != nil && *parsed.SeasonNumber != item.SeasonNumber {
			continue
		}
		eligible = append(eligible, file)
	}
	sub := store.Subscription{MediaType: item.MediaType, SeasonNumber: item.SeasonNumber}
	selection := selectInspectionStagedFiles(eligible, sub, episodes, languages)
	if len(selection.Videos) == 0 {
		return selection, errors.New("离线文件中没有匹配的目标视频")
	}
	return selection, nil
}

func ignoredOfflineFile(name string) bool {
	for _, segment := range strings.Split(name, "/") {
		if IsIgnoredImportName(segment) {
			return true
		}
	}
	return false
}

func (s *Service) FinalizeOffline(ctx context.Context, item store.OfflineItem) (OfflineOutcome, error) {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return OfflineOutcome{}, err
	}
	files, err := s.offlineFiles(ctx, item, settings)
	if err != nil {
		return OfflineOutcome{}, err
	}
	sort.SliceStable(files, func(i, j int) bool {
		if files[i].IsSubtitle != files[j].IsSubtitle {
			return !files[i].IsSubtitle
		}
		return files[i].ID < files[j].ID
	})
	var failures []error
	pending := false
	completed := 0
	skipped := 0
	for i := range files {
		file := &files[i]
		if file.State == "completed" {
			completed++
			continue
		}
		if file.State == "skipped" {
			skipped++
			continue
		}
		if file.State == "pending" {
			pending = true
			continue
		}
		if err := s.finalizeOfflineFile(ctx, item, settings, files, file); err != nil {
			failures = append(failures, err)
			continue
		}
		if file.State == "pending" {
			pending = true
		} else if file.State == "skipped" {
			skipped++
		} else if file.State == "completed" {
			completed++
		}
	}
	if len(failures) > 0 {
		return OfflineOutcome{}, errors.Join(failures...)
	}
	if pending {
		return OfflineOutcome{Status: "pending", Message: "部分文件等待处理"}, nil
	}
	if err := s.CleanupOffline(ctx, item); err != nil {
		return OfflineOutcome{Status: "completed", Message: "已完成，临时目录待清理", Registered: completed > 0}, nil
	}
	if completed == 0 && skipped > 0 {
		return OfflineOutcome{Status: "skipped", Message: "目标已存在，已跳过"}, nil
	}
	return OfflineOutcome{Status: "completed", Message: "已完成离线下载处理", Registered: completed > 0 && item.Mode != "download"}, nil
}

func (s *Service) finalizeOfflineFile(ctx context.Context, item store.OfflineItem, settings *Settings, files []store.OfflineFile, file *store.OfflineFile) error {
	if item.Mode != "download" && !file.IsSubtitle {
		if file.State == "staged" {
			if err := s.MatchOfflineFile(ctx, item, file); err != nil {
				return err
			}
		}
		if file.State == "pending" || file.State == "skipped" {
			return s.Store.DB.WithContext(ctx).Save(file).Error
		}
		if err := s.offlineDestination(ctx, item, settings, file); err != nil {
			return err
		}
		if file.State == "matched" {
			existing, conflicts, err := s.offlineConflicts(ctx, item, file)
			if err != nil {
				return err
			}
			if len(existing) > 0 || len(conflicts) > 0 {
				if err := s.ResolveOfflineDuplicate(ctx, item, file, existing, conflicts); err != nil {
					return err
				}
			}
			if file.State == "pending" || file.State == "skipped" {
				return s.Store.DB.WithContext(ctx).Save(file).Error
			}
		}
	} else if item.Mode != "download" && file.IsSubtitle {
		if err := offlineSubtitleDestination(files, file); err != nil {
			return err
		}
		if file.State == "pending" || file.State == "skipped" {
			return s.Store.DB.WithContext(ctx).Save(file).Error
		}
	} else if item.Mode == "download" {
		if file.State == "staged" {
			conflicts, err := s.offlineDirectory(ctx, item.AccountID, path.Dir(file.TargetPath))
			if err != nil {
				return err
			}
			if len(conflicts) > 0 {
				if err := s.ResolveOfflineDuplicate(ctx, item, file, nil, conflicts); err != nil {
					return err
				}
			}
		}
		if file.State == "pending" || file.State == "skipped" {
			return s.Store.DB.WithContext(ctx).Save(file).Error
		}
	}
	if !file.Registered {
		if err := s.moveOfflineFile(ctx, item, file); err != nil {
			return err
		}
		if item.Mode != "download" && !file.IsSubtitle {
			if err := s.registerOfflineVideo(ctx, item, settings, file); err != nil {
				return err
			}
		}
	}
	if file.Registered && settings.StrmEnabled {
		summary, err := s.GenerateStrmForFiles(ctx, []int64{file.CloudFileID})
		if err != nil {
			return err
		}
		if failed, _ := summary["failed"].(int); failed != 0 {
			return errors.New("离线文件 STRM 生成失败")
		}
	}
	if item.Mode != "download" && !file.IsSubtitle && len(decodeOfflineReplacementIDs(*file)) > 0 {
		if err := s.FinishOfflineReplacement(ctx, item, file); err != nil {
			return err
		}
	}
	file.State = "completed"
	file.UpdatedAt = time.Now().UTC()
	return s.Store.DB.WithContext(ctx).Save(file).Error
}

func (s *Service) offlineConflicts(ctx context.Context, item store.OfflineItem, file *store.OfflineFile) ([]store.CloudFile, []CloudEntry, error) {
	entries, err := s.offlineDirectory(ctx, item.AccountID, path.Dir(file.TargetPath))
	if err != nil {
		return nil, nil, err
	}
	var conflicts []CloudEntry
	name := path.Base(file.TargetPath)
	if entry := findCloudEntryByName(entries, name); entry != nil {
		conflicts = append(conflicts, *entry)
	}
	var existing []store.CloudFile
	if item.Mode != "download" && file.MetadataSource != "" && file.ExternalID != "" {
		media, mediaErr := s.offlineMedia(ctx, item, file)
		if mediaErr == nil && media != nil {
			query := s.Store.DB.WithContext(ctx).Where("media_item_id = ? AND season_number = ? AND episode_number = ? AND state = 'present'",
				media.ID, file.SeasonNumber, file.EpisodeNumber)
			if err := query.Order("id").Find(&existing).Error; err != nil {
				return nil, nil, err
			}
		}
	}
	return existing, conflicts, nil
}

func (s *Service) offlineFiles(ctx context.Context, item store.OfflineItem, settings *Settings) ([]store.OfflineFile, error) {
	db := s.Store.DB.WithContext(ctx)
	var files []store.OfflineFile
	if err := db.Where("item_id = ?", item.ID).Order("id").Find(&files).Error; err != nil {
		return nil, err
	}
	if len(files) > 0 {
		return files, nil
	}
	if s.CloudList == nil || item.StagingPath == "" || item.TargetPath == "" {
		return nil, errors.New("缺少离线目录或列盘能力")
	}
	root, found, err := s.resolveCloudFolderEntry(ctx, item.AccountID, item.StagingPath)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, errors.New("未找到离线临时目录")
	}
	staged, err := s.listCloudFilesRecursive(ctx, item.AccountID, root.ID, "")
	if err != nil {
		return nil, err
	}
	if item.Mode == "subscription" {
		selection, err := selectOfflineSubscription(item, staged, settings.SubtitleLanguages)
		if err != nil {
			return nil, err
		}
		staged = append(selection.Videos, selection.Subtitles...)
	}
	for _, source := range staged {
		entry := source.Entry
		if entry.ID == "" || entry.Name == "" || strings.ContainsAny(entry.Name, "/\\") || entry.Name == "." || entry.Name == ".." {
			return nil, errors.New("离线文件标识或名称无效")
		}
		if item.Mode == "library" && (ignoredOfflineFile(source.Path) || (!IsVideoFile(entry.Name) && !IsSubtitleFile(entry.Name))) {
			continue
		}
		if item.Mode == "subscription" && ignoredOfflineFile(source.Path) {
			continue
		}
		targetName := entry.Name
		if item.Mode == "download" {
			targetName = strings.TrimPrefix(source.Path, "/")
		}
		file := store.OfflineFile{
			ItemID: item.ID, FileID: entry.ID, Name: entry.Name, Size: entry.Size,
			SourcePath: joinPath(item.StagingPath, source.Path),
			TargetPath: joinPath(item.TargetPath, targetName), State: "staged",
			IsSubtitle: IsSubtitleFile(entry.Name),
		}
		if item.Mode == "subscription" {
			file.MetadataSource, file.MediaType, file.ExternalID = item.MetadataSource, item.MediaType, item.ExternalID
			file.State = "matched"
			if item.MediaType == "tv" && !file.IsSubtitle {
				file.SeasonNumber = item.SeasonNumber
				if parsed := ParseEpisodeFromFileName(entry.Name); parsed != nil {
					file.EpisodeNumber = parsed.EpisodeNumber
				}
			}
		}
		files = append(files, file)
	}
	if len(files) == 0 {
		return nil, errors.New("尚未找到离线下载结果")
	}
	return files, db.Create(&files).Error
}

func (s *Service) offlineDirectory(ctx context.Context, accountID int64, dir string) ([]CloudEntry, error) {
	parent, entries, _, err := s.resolveCloudFolder(ctx, accountID, dir)
	if err != nil {
		return nil, err
	}
	for i := range entries {
		entries[i].ParentID = parent
	}
	return entries, nil
}

func offlineFileVisible(entries []CloudEntry, file *store.OfflineFile, name string) bool {
	for _, entry := range entries {
		if !entry.IsDir && entry.ID == file.FileID && entry.Name == name && (file.Size <= 0 || file.Size == entry.Size) {
			return true
		}
	}
	return false
}

func (s *Service) moveOfflineFile(ctx context.Context, item store.OfflineItem, file *store.OfflineFile) error {
	dir, name := path.Split(file.TargetPath)
	dir = path.Clean(dir)
	target, err := s.offlineDirectory(ctx, item.AccountID, dir)
	if err != nil {
		return err
	}
	if file.State == "moving" && offlineFileVisible(target, file, name) {
		file.TargetFileID = file.FileID
		file.State = "registered"
		return s.Store.DB.WithContext(ctx).Save(file).Error
	}
	if findCloudEntryByName(target, name) != nil {
		return errors.New("目标文件已存在，无法确认文件归属")
	}
	source, err := s.offlineDirectory(ctx, item.AccountID, path.Dir(file.SourcePath))
	if err != nil {
		return err
	}
	renamed := offlineFileVisible(source, file, name)
	if !renamed && !offlineFileVisible(source, file, file.Name) {
		return errors.New("临时文件不可见或发生变化")
	}
	if s.CloudMove == nil {
		return errors.New("当前网盘不支持移动文件")
	}
	file.State = "moving"
	file.UpdatedAt = time.Now().UTC()
	if err := s.Store.DB.WithContext(ctx).Save(file).Error; err != nil {
		return err
	}
	if !renamed {
		if s.CloudRename == nil || findCloudEntryByName(source, name) != nil {
			return errors.New("无法安全重命名临时文件")
		}
		if err := s.CloudRename(ctx, item.AccountID, file.FileID, name); err != nil {
			return err
		}
	}
	if err := s.CloudMove(ctx, item.AccountID, []string{file.FileID}, dir); err != nil {
		return err
	}
	target, err = s.offlineDirectory(ctx, item.AccountID, dir)
	if err != nil {
		return err
	}
	if !offlineFileVisible(target, file, name) {
		return errors.New("正式目录尚未核验到目标文件")
	}
	file.TargetFileID = file.FileID
	file.State = "registered"
	return s.Store.DB.WithContext(ctx).Save(file).Error
}

func (s *Service) CleanupOffline(ctx context.Context, item store.OfflineItem) error {
	if s.CloudDelete == nil || strings.TrimSpace(item.StagingPath) == "" {
		return nil
	}
	staging := normalizeCloudDirectory(item.StagingPath)
	target := normalizeCloudDirectory(item.TargetPath)
	if staging == target || !(strings.Contains(staging, "/.drivevision/offline-") || strings.Contains(staging, "/.drivevision/staging-offline-")) {
		return nil
	}
	folder, found, err := s.resolveCloudFolderEntry(ctx, item.AccountID, staging)
	if err != nil {
		return err
	}
	if !found {
		return nil
	}
	return s.CloudDelete(ctx, item.AccountID, []CloudEntry{folder})
}
