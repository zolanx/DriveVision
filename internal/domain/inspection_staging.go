package domain

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

type inspectionStagedFile struct {
	Entry CloudEntry
	Path  string
}

type inspectionStagedSelection struct {
	Videos    []inspectionStagedFile
	Subtitles []inspectionStagedFile
}

func inspectionStagingPath(settings *Settings, taskID, candidateID, accountID int64) string {
	root := strings.TrimSpace(settings.LibraryRoot)
	return joinPath(
		joinPath(root, ".drivevision"),
		fmt.Sprintf("staging-inspection-task%d-candidate%d-account%d", taskID, candidateID, accountID),
	)
}

func (s *Service) inspectionTransferCanStage(ctx context.Context, account store.CloudAccount, settings *Settings) bool {
	if settings == nil || strings.TrimSpace(settings.LibraryRoot) == "" ||
		s.CloudList == nil || s.CloudMove == nil || s.CloudDelete == nil {
		return false
	}
	capabilities := s.CloudFileCapabilities(ctx, account.CloudClientID)
	return capabilities.Browse && capabilities.Move && capabilities.Delete
}

func (s *Service) transferInspectionViaStaging(ctx context.Context, task store.InspectionTask, subscription store.Subscription, account store.CloudAccount, settings *Settings, candidate inspectionCandidate, missing []int, stagingPath, targetPath string) (map[string]any, error) {
	s.cleanupInspectionStaging(ctx, account.ID, stagingPath)
	defer s.cleanupInspectionStaging(ctx, account.ID, stagingPath)

	if _, err := s.CloudTransfer(ctx, account.ID, candidate.Raw.ShareURL, deref(candidate.Raw.AccessCode), stagingPath); err != nil {
		return nil, err
	}
	stagingRoot, found, err := s.resolveCloudFolderEntry(ctx, account.ID, stagingPath)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, NewError("CLOUD_CLIENT_UPSTREAM_ERROR", "转存完成，但未找到巡检临时目录。")
	}
	files, err := s.listCloudFilesRecursive(ctx, account.ID, stagingRoot.ID, "")
	if err != nil {
		return nil, err
	}
	selection := selectInspectionStagedFiles(files, subscription, missing, settings.SubtitleLanguages)
	if len(selection.Videos) == 0 {
		return nil, NewError("CANDIDATE_REJECTED", "分享内容没有匹配到目标电影或剧集。")
	}
	fileIDs := make([]string, 0, len(selection.Videos)+len(selection.Subtitles))
	for _, file := range selection.Videos {
		fileIDs = append(fileIDs, file.Entry.ID)
	}
	for _, file := range selection.Subtitles {
		fileIDs = append(fileIDs, file.Entry.ID)
	}
	if err := s.CloudMove(ctx, account.ID, fileIDs, targetPath); err != nil {
		return nil, err
	}
	targetRoot, found, err := s.resolveCloudFolderEntry(ctx, account.ID, targetPath)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, NewError("CLOUD_CLIENT_UPSTREAM_ERROR", "文件已移动，但未找到正式目录。")
	}
	targetFiles, err := s.listCloudFilesRecursive(ctx, account.ID, targetRoot.ID, "")
	if err != nil {
		return nil, err
	}
	videos := verifyMovedStagedFiles(selection.Videos, targetFiles)
	if len(videos) == 0 {
		return nil, NewError("CLOUD_CLIENT_UPSTREAM_ERROR", "文件已移动，但目标目录验证失败。")
	}
	return inspectionTransferResult(videos), nil
}

func (s *Service) adoptExistingInspectionVideos(ctx context.Context, subscription store.Subscription, account store.CloudAccount, targetPath string, missing []int) ([]int64, []int, bool, error) {
	if subscription.MediaType != "tv" || len(missing) == 0 || s.CloudList == nil {
		return nil, missing, false, nil
	}
	if !s.CloudFileCapabilities(ctx, account.CloudClientID).Browse {
		return nil, missing, false, nil
	}
	targetRoot, found, err := s.resolveCloudFolderEntry(ctx, account.ID, targetPath)
	if err != nil || !found {
		return nil, missing, false, err
	}
	files, err := s.listCloudFilesRecursive(ctx, account.ID, targetRoot.ID, "")
	if err != nil {
		return nil, missing, false, err
	}
	selected := selectExistingInspectionVideos(files, subscription, missing)
	if len(selected) == 0 {
		return nil, missing, false, nil
	}
	fileIDs, err := s.recordTransferredFiles(ctx, subscription, account, targetPath, inspectionTransferResult(selected))
	if err != nil {
		return nil, missing, false, err
	}
	if item, itemErr := s.ensureSubscriptionMediaItem(ctx, subscription); itemErr == nil {
		if _, scanErr := s.scanItem(ctx, *item); scanErr != nil {
			return nil, missing, false, scanErr
		}
	}
	covered := map[int]bool{}
	for _, file := range selected {
		if parsed := ParseEpisodeFromFileName(file.Entry.Name); parsed != nil {
			covered[parsed.EpisodeNumber] = true
		}
	}
	remaining := make([]int, 0, len(missing))
	for _, episode := range missing {
		if !covered[episode] {
			remaining = append(remaining, episode)
		}
	}
	return fileIDs, remaining, len(remaining) == 0, nil
}

func selectExistingInspectionVideos(files []inspectionStagedFile, subscription store.Subscription, missing []int) []inspectionStagedFile {
	videos := make([]MediaFile, 0, len(files))
	byID := map[string]inspectionStagedFile{}
	for _, file := range files {
		if file.Entry.IsDir || !IsVideoFile(file.Entry.Name) {
			continue
		}
		byID[file.Entry.ID] = file
		videos = append(videos, MediaFile{
			FID: file.Entry.ID, Name: file.Entry.Name, Size: file.Entry.Size, Path: file.Path,
		})
	}
	matched := MatchVideoFilesToEpisodes(videos, missing, subscription.SeasonNumber)
	episodes := make([]int, 0, len(matched))
	for episode := range matched {
		episodes = append(episodes, episode)
	}
	sort.Ints(episodes)
	output := make([]inspectionStagedFile, 0, len(episodes))
	for _, episode := range episodes {
		output = append(output, byID[matched[episode].FID])
	}
	return output
}

func (s *Service) resolveCloudFolderEntry(ctx context.Context, accountID int64, folderPath string) (CloudEntry, bool, error) {
	parentID := ""
	var current CloudEntry
	for _, segment := range strings.Split(strings.Trim(folderPath, "/"), "/") {
		if segment == "" {
			continue
		}
		entries, err := s.CloudList(ctx, accountID, parentID)
		if err != nil {
			return CloudEntry{}, false, err
		}
		found := false
		for _, entry := range entries {
			if entry.IsDir && entry.Name == segment {
				current = entry
				parentID = entry.ID
				found = true
				break
			}
		}
		if !found {
			return CloudEntry{}, false, nil
		}
	}
	if current.ID == "" {
		return CloudEntry{}, false, nil
	}
	return current, true, nil
}

func (s *Service) listCloudFilesRecursive(ctx context.Context, accountID int64, parentID, prefix string) ([]inspectionStagedFile, error) {
	output := []inspectionStagedFile{}
	visited := map[string]bool{}
	var walk func(string, string) error
	walk = func(folderID, folderPath string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if folderID == "" || visited[folderID] {
			return nil
		}
		visited[folderID] = true
		entries, err := s.CloudList(ctx, accountID, folderID)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			relative := joinPath(folderPath, entry.Name)
			if entry.IsDir {
				if err := walk(entry.ID, relative); err != nil {
					return err
				}
				continue
			}
			entry.ParentID = folderID
			output = append(output, inspectionStagedFile{Entry: entry, Path: relative})
		}
		return nil
	}
	if err := walk(parentID, prefix); err != nil {
		return nil, err
	}
	return output, nil
}

func selectInspectionStagedFiles(files []inspectionStagedFile, subscription store.Subscription, missing []int, subtitleLanguages []string) inspectionStagedSelection {
	videos := []MediaFile{}
	subtitles := []MediaFile{}
	byID := map[string]inspectionStagedFile{}
	for _, file := range files {
		media := MediaFile{
			FID: file.Entry.ID, Name: file.Entry.Name, Size: file.Entry.Size,
			Path: file.Path, IsDirectory: file.Entry.IsDir,
		}
		byID[file.Entry.ID] = file
		if IsVideoFile(file.Entry.Name) {
			videos = append(videos, media)
		} else if IsSubtitleFile(file.Entry.Name) &&
			(subscription.MediaType == "movie" || FileMatchesSeason(file.Entry.Name, file.Path, subscription.SeasonNumber)) {
			subtitles = append(subtitles, media)
		}
	}
	selectedVideos := []MediaFile{}
	if subscription.MediaType == "movie" {
		if video := PickLargestVideo(videos); video != nil {
			selectedVideos = append(selectedVideos, *video)
		}
	} else {
		matched := MatchVideoFilesToEpisodes(videos, missing, subscription.SeasonNumber)
		episodes := make([]int, 0, len(matched))
		for episode := range matched {
			episodes = append(episodes, episode)
		}
		sort.Ints(episodes)
		for _, episode := range episodes {
			selectedVideos = append(selectedVideos, matched[episode])
		}
	}
	selection := inspectionStagedSelection{}
	selectedSubtitleIDs := map[string]bool{}
	for _, video := range selectedVideos {
		selection.Videos = append(selection.Videos, byID[video.FID])
		for _, subtitle := range MatchSubtitlesForVideo(subtitles, video, subtitleLanguages) {
			if selectedSubtitleIDs[subtitle.FID] {
				continue
			}
			selectedSubtitleIDs[subtitle.FID] = true
			selection.Subtitles = append(selection.Subtitles, byID[subtitle.FID])
		}
	}
	return selection
}

func verifyMovedStagedFiles(expected, target []inspectionStagedFile) []inspectionStagedFile {
	byID := map[string]inspectionStagedFile{}
	byNameSize := map[string][]inspectionStagedFile{}
	for _, file := range target {
		byID[file.Entry.ID] = file
		key := fmt.Sprintf("%s\x00%d", file.Entry.Name, file.Entry.Size)
		byNameSize[key] = append(byNameSize[key], file)
	}
	used := map[string]bool{}
	output := []inspectionStagedFile{}
	for _, file := range expected {
		actual, ok := byID[file.Entry.ID]
		if !ok {
			key := fmt.Sprintf("%s\x00%d", file.Entry.Name, file.Entry.Size)
			matches := byNameSize[key]
			for len(matches) > 0 {
				candidate := matches[0]
				matches = matches[1:]
				if !used[candidate.Entry.ID] {
					actual = candidate
					ok = true
					break
				}
			}
			byNameSize[key] = matches
		}
		if !ok || used[actual.Entry.ID] {
			continue
		}
		used[actual.Entry.ID] = true
		output = append(output, actual)
	}
	return output
}

func inspectionTransferResult(videos []inspectionStagedFile) map[string]any {
	files := make([]any, 0, len(videos))
	for _, file := range videos {
		files = append(files, map[string]any{
			"fid": file.Entry.ID, "name": file.Entry.Name,
			"size": file.Entry.Size, "isDirectory": false,
		})
	}
	return map[string]any{"files": files}
}

func (s *Service) cleanupInspectionStaging(ctx context.Context, accountID int64, stagingPath string) {
	if s.CloudDelete == nil || strings.TrimSpace(stagingPath) == "" {
		return
	}
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	folder, found, err := s.resolveCloudFolderEntry(cleanupCtx, accountID, stagingPath)
	if err != nil || !found {
		return
	}
	_ = s.CloudDelete(cleanupCtx, accountID, []CloudEntry{folder})
}
