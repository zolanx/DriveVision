package domain

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

type offlinePendingMeta struct {
	Reason            string                 `json:"reason"`
	Candidates        []ImportMatchCandidate `json:"candidates,omitempty"`
	DesiredTargetPath string                 `json:"desiredTargetPath,omitempty"`
}

type OfflineFileDecision struct {
	FileID         int64  `json:"fileId"`
	Action         string `json:"action"`
	MetadataSource string `json:"metadataSource"`
	MediaType      string `json:"mediaType"`
	ExternalID     string `json:"externalId"`
	SeasonNumber   int    `json:"seasonNumber"`
	EpisodeNumber  int    `json:"episodeNumber"`
	ConfirmToken   string `json:"confirmToken"`
}

type OfflinePendingDetails struct {
	Reason       string                 `json:"reason"`
	Candidates   []ImportMatchCandidate `json:"candidates,omitempty"`
	ConfirmToken string                 `json:"confirmToken,omitempty"`
	Replacements []string               `json:"replacements,omitempty"`
}

func decodeOfflinePendingMeta(file store.OfflineFile) offlinePendingMeta {
	var meta offlinePendingMeta
	if strings.TrimSpace(file.Candidates) != "" {
		_ = json.Unmarshal([]byte(file.Candidates), &meta)
	}
	if meta.Reason == "" && file.State == "pending" {
		meta.Reason = "match"
	}
	return meta
}

func decodeOfflineReplacementIDs(file store.OfflineFile) []int64 {
	var ids []int64
	if strings.TrimSpace(file.ReplacementIDs) != "" {
		_ = json.Unmarshal([]byte(file.ReplacementIDs), &ids)
	}
	return ids
}

func (s *Service) offlineConfirmToken(item store.OfflineItem, file store.OfflineFile, ids []int64) string {
	sorted := append([]int64(nil), ids...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	mac := hmac.New(sha256.New, []byte(s.Config.CredentialEncryptionKey))
	_, _ = fmt.Fprintf(mac, "offline-replace:%d:%d:", item.ID, file.ID)
	for _, id := range sorted {
		_, _ = fmt.Fprintf(mac, "%d,", id)
	}
	return hex.EncodeToString(mac.Sum(nil))
}

func (s *Service) OfflinePendingDetails(ctx context.Context, item store.OfflineItem, file store.OfflineFile) (OfflinePendingDetails, error) {
	if file.State != "pending" {
		return OfflinePendingDetails{}, nil
	}
	meta := decodeOfflinePendingMeta(file)
	details := OfflinePendingDetails{Reason: meta.Reason, Candidates: meta.Candidates}
	if meta.Reason != "replace" {
		return details, nil
	}
	ids := decodeOfflineReplacementIDs(file)
	details.ConfirmToken = s.offlineConfirmToken(item, file, ids)
	for _, id := range ids {
		var row store.CloudFile
		if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
			continue
		}
		account := fmt.Sprintf("#%d", row.CloudAccountID)
		var cloudAccount store.CloudAccount
		if err := s.Store.DB.WithContext(ctx).First(&cloudAccount, row.CloudAccountID).Error; err == nil {
			account = cloudAccount.DisplayName
			if account == "" {
				account = cloudAccount.CloudClientID
			}
		}
		details.Replacements = append(details.Replacements, account+" · "+path.Base(row.RemotePath))
	}
	return details, nil
}

func (s *Service) offlinePendingFile(file *store.OfflineFile, reason string, candidates []ImportMatchCandidate) error {
	meta := offlinePendingMeta{Reason: reason, Candidates: candidates}
	file.Candidates = store.JSONString(meta)
	file.State = "pending"
	file.ErrorMessage = ""
	if reason == "match" {
		file.ErrorMessage = "请确认作品或季集"
	} else if reason == "replace" {
		file.ErrorMessage = "请确认替换旧文件"
	} else {
		file.ErrorMessage = "需要人工确认"
	}
	file.UpdatedAt = time.Now().UTC()
	return nil
}

func (s *Service) MatchOfflineFile(ctx context.Context, item store.OfflineItem, file *store.OfflineFile) error {
	if item.Mode != "library" || file.IsSubtitle {
		return nil
	}
	source := strings.TrimSpace(item.MetadataSource)
	if source == "" {
		source = "tmdb"
	}
	mediaType := strings.TrimSpace(item.MediaType)
	externalID := strings.TrimSpace(item.ExternalID)
	season, episode := item.SeasonNumber, item.EpisodeNumber
	parsed := ParseEpisodeFromFileName(file.Name)
	if externalID != "" {
		if mediaType != "movie" && mediaType != "tv" {
			_ = s.offlinePendingFile(file, "match", nil)
			return nil
		}
		if mediaType == "tv" {
			if season <= 0 && parsed != nil && parsed.SeasonNumber != nil {
				season = *parsed.SeasonNumber
			}
			if season <= 0 {
				season = 1
			}
			if episode <= 0 && parsed != nil {
				episode = parsed.EpisodeNumber
			}
			if episode <= 0 {
				_ = s.offlinePendingFile(file, "match", nil)
				return nil
			}
		} else {
			season, episode = 0, 0
		}
		detail, err := s.importDetail(ctx, source, mediaType, externalID)
		if err != nil || detail == nil {
			_ = s.offlinePendingFile(file, "match", nil)
			return nil
		}
		file.MetadataSource, file.MediaType, file.ExternalID = source, mediaType, externalID
		file.Title, file.SeasonNumber, file.EpisodeNumber = detail.Title, season, episode
		file.State, file.ErrorMessage, file.Candidates = "matched", "", ""
		file.UpdatedAt = time.Now().UTC()
		return nil
	}
	work := ParseImportWork(file.Name, item.Name)
	if len(work.titleQueries()) == 0 {
		_ = s.offlinePendingFile(file, "match", nil)
		return nil
	}
	var result ImportMatchResult
	if sibling := s.offlineBatchWorkMatch(ctx, item, *file, work); sibling != nil {
		result = ImportMatchResult{
			Matched: true, Mode: "reuse",
			Candidate: &ImportMatchCandidate{
				MetadataSource: sibling.MetadataSource, MediaType: sibling.MediaType,
				ExternalID: sibling.ExternalID, Title: sibling.Title,
			},
			Reason: "同批次已识别作品",
		}
	} else {
		result = s.matchImportWork(ctx, work, ImportMatchSource{FileName: file.Name, FolderName: item.Name})
	}
	if !result.Matched || result.Candidate == nil {
		_ = s.offlinePendingFile(file, "match", result.Candidates)
		return nil
	}
	candidate := *result.Candidate
	if candidate.MetadataSource == "" {
		candidate.MetadataSource = "tmdb"
	}
	if candidate.MediaType == "tv" {
		if work.SeasonNumber > 0 {
			season = work.SeasonNumber
		}
		if season <= 0 {
			season = 1
		}
		if episode <= 0 {
			episode = work.EpisodeNumber
		}
		if episode <= 0 {
			_ = s.offlinePendingFile(file, "match", result.Candidates)
			return nil
		}
	} else {
		season, episode = 0, 0
	}
	detail, err := s.importDetail(ctx, candidate.MetadataSource, candidate.MediaType, candidate.ExternalID)
	if err != nil || detail == nil {
		_ = s.offlinePendingFile(file, "match", result.Candidates)
		return nil
	}
	file.MetadataSource, file.MediaType, file.ExternalID = candidate.MetadataSource, candidate.MediaType, candidate.ExternalID
	file.Title, file.SeasonNumber, file.EpisodeNumber = detail.Title, season, episode
	file.State, file.ErrorMessage, file.Candidates = "matched", "", ""
	file.UpdatedAt = time.Now().UTC()
	return nil
}

type offlineKnownWork struct {
	store.OfflineFile
	ItemName string `gorm:"column:item_name"`
}

// offlineBatchWorkMatch reuses the work identity already recognized for the same parsed work key in this batch.
func (s *Service) offlineBatchWorkMatch(ctx context.Context, item store.OfflineItem, file store.OfflineFile, work ImportWorkKey) *store.OfflineFile {
	key := buildImportWorkKey(work)
	if key == "" {
		return nil
	}
	var rows []offlineKnownWork
	if err := s.Store.DB.WithContext(ctx).Raw(
		"SELECT f.*, i.name AS item_name FROM offline_file f JOIN offline_item i ON i.id = f.item_id "+
			"WHERE i.batch_id = ? AND f.id <> ? AND f.external_id <> '' AND f.media_type <> '' ORDER BY f.id",
		item.BatchID, file.ID,
	).Scan(&rows).Error; err != nil {
		return nil
	}
	for index := range rows {
		row := rows[index]
		if buildImportWorkKey(ParseImportWork(row.Name, row.ItemName)) != key {
			continue
		}
		found := row.OfflineFile
		return &found
	}
	return nil
}

func (s *Service) ResolveOfflineDuplicate(ctx context.Context, item store.OfflineItem, file *store.OfflineFile, existing []store.CloudFile, conflicts []CloudEntry) error {
	meta := decodeOfflinePendingMeta(*file)
	desired := file.TargetPath
	if meta.DesiredTargetPath != "" {
		desired = meta.DesiredTargetPath
	}
	if item.Mode == "download" {
		if len(conflicts) == 0 {
			file.State = "staged"
			file.ErrorMessage = ""
			file.UpdatedAt = time.Now().UTC()
			return nil
		}
		if item.Duplicate == "keep" {
			unique, err := s.uniqueOfflineTargetPath(ctx, item.AccountID, desired)
			if err != nil {
				return err
			}
			meta.DesiredTargetPath = desired
			file.TargetPath = unique
			file.Candidates = store.JSONString(meta)
			file.State = "keep"
			file.ErrorMessage = ""
			file.UpdatedAt = time.Now().UTC()
			return nil
		}
		file.State = "skipped"
		file.ErrorMessage = "目标目录已有同名文件，已跳过"
		file.UpdatedAt = time.Now().UTC()
		return nil
	}
	if item.Duplicate == "skip" {
		file.State = "skipped"
		file.ErrorMessage = "目标已存在，已跳过"
		file.UpdatedAt = time.Now().UTC()
		return nil
	}
	if item.Duplicate == "keep" {
		if len(conflicts) > 0 {
			unique, err := s.uniqueOfflineTargetPath(ctx, item.AccountID, desired)
			if err != nil {
				return err
			}
			meta.DesiredTargetPath = desired
			file.TargetPath = unique
			file.Candidates = store.JSONString(meta)
		}
		file.State = "keep"
		file.ErrorMessage = ""
		file.UpdatedAt = time.Now().UTC()
		return nil
	}
	// replace: only existing library versions are eligible for deletion.
	if len(existing) == 0 {
		if len(conflicts) > 0 {
			unique, err := s.uniqueOfflineTargetPath(ctx, item.AccountID, desired)
			if err != nil {
				return err
			}
			meta.DesiredTargetPath = desired
			file.TargetPath = unique
			file.Candidates = store.JSONString(meta)
		}
		file.State = "keep"
		file.ErrorMessage = ""
		file.UpdatedAt = time.Now().UTC()
		return nil
	}
	ids := make([]int64, 0, len(existing))
	for _, row := range existing {
		ids = append(ids, row.ID)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	meta.Reason = "replace"
	meta.DesiredTargetPath = desired
	file.ReplacementIDs = store.JSONString(ids)
	file.Candidates = store.JSONString(meta)
	if len(conflicts) > 0 {
		unique, err := s.uniqueOfflineTargetPath(ctx, item.AccountID, desired)
		if err != nil {
			return err
		}
		file.TargetPath = unique
	}
	file.State = "pending"
	file.ErrorMessage = "请确认替换旧文件"
	file.UpdatedAt = time.Now().UTC()
	return nil
}

func (s *Service) uniqueOfflineTargetPath(ctx context.Context, accountID int64, targetPath string) (string, error) {
	dir := path.Dir(targetPath)
	entries, err := s.offlineDirectory(ctx, accountID, dir)
	if err != nil {
		return "", err
	}
	base := path.Base(targetPath)
	if findCloudEntryByName(entries, base) == nil {
		return targetPath, nil
	}
	ext := path.Ext(base)
	stem := strings.TrimSuffix(base, ext)
	for i := 2; i <= 999; i++ {
		name := fmt.Sprintf("%s (%d)%s", stem, i, ext)
		if findCloudEntryByName(entries, name) == nil {
			return joinPath(dir, name), nil
		}
	}
	return "", errors.New("目标目录中没有可用的文件名")
}

func (s *Service) DecideOfflineFiles(ctx context.Context, batchID int64, decisions []OfflineFileDecision) error {
	if len(decisions) == 0 {
		return NewError("VALIDATION_ERROR", "没有需要处理的文件。")
	}
	affected := map[int64]bool{}
	for _, decision := range decisions {
		var file store.OfflineFile
		if err := s.Store.DB.WithContext(ctx).
			Where("id = ? AND item_id IN (SELECT id FROM offline_item WHERE batch_id = ?)", decision.FileID, batchID).
			First(&file).Error; err != nil {
			return NewError("OFFLINE_FILE_NOT_FOUND", "离线文件不存在。")
		}
		var item store.OfflineItem
		if err := s.Store.DB.WithContext(ctx).First(&item, file.ItemID).Error; err != nil {
			return NewError("OFFLINE_NOT_FOUND", "离线任务不存在。")
		}
		now := time.Now().UTC()
		switch strings.ToLower(strings.TrimSpace(decision.Action)) {
		case "match":
			if decision.MediaType != "movie" && decision.MediaType != "tv" {
				return NewError("VALIDATION_ERROR", "请选择电影或剧集。")
			}
			source := strings.TrimSpace(decision.MetadataSource)
			if source == "" {
				source = "tmdb"
			}
			externalID := strings.TrimSpace(decision.ExternalID)
			if externalID == "" {
				return NewError("VALIDATION_ERROR", "请选择匹配的作品。")
			}
			season, episode := decision.SeasonNumber, decision.EpisodeNumber
			if decision.MediaType == "movie" {
				season, episode = 0, 0
			} else {
				if season <= 0 {
					season = 1
				}
				if episode <= 0 {
					return NewError("VALIDATION_ERROR", "请填写目标集数。")
				}
			}
			detail, err := s.importDetail(ctx, source, decision.MediaType, externalID)
			if err != nil || detail == nil {
				return NewError("MEDIA_NOT_FOUND", "未找到所选条目。")
			}
			file.MetadataSource, file.MediaType, file.ExternalID = source, decision.MediaType, externalID
			file.Title, file.SeasonNumber, file.EpisodeNumber = detail.Title, season, episode
			file.State, file.ErrorMessage, file.Candidates = "matched", "", ""
		case "skip":
			file.State, file.ErrorMessage, file.Candidates = "skipped", "已跳过", ""
			file.ReplacementIDs = ""
		case "keep":
			if file.State != "pending" {
				return NewError("VALIDATION_ERROR", "当前文件不需要确认。")
			}
			file.State, file.ErrorMessage = "keep", ""
			file.ReplacementIDs = ""
			meta := decodeOfflinePendingMeta(file)
			meta.Reason = ""
			meta.Candidates = nil
			file.Candidates = store.JSONString(meta)
		case "replace":
			if file.State != "pending" {
				return NewError("VALIDATION_ERROR", "当前文件不需要确认。")
			}
			meta := decodeOfflinePendingMeta(file)
			ids := decodeOfflineReplacementIDs(file)
			expected := s.offlineConfirmToken(item, file, ids)
			if meta.Reason != "replace" || len(ids) == 0 || decision.ConfirmToken == "" || !hmac.Equal([]byte(expected), []byte(decision.ConfirmToken)) {
				return NewError("OFFLINE_CONFIRM_INVALID", "替换确认已失效，请刷新后重新确认。")
			}
			file.State, file.ErrorMessage = "replace", ""
		case "rematch":
			if file.State != "pending" {
				return NewError("VALIDATION_ERROR", "当前文件不需要重新识别。")
			}
			meta := decodeOfflinePendingMeta(file)
			if meta.Reason == "replace" {
				return NewError("VALIDATION_ERROR", "当前文件需要确认替换，不能重新识别。")
			}
			file.State, file.ErrorMessage, file.Candidates = "staged", "", ""
			if err := s.MatchOfflineFile(ctx, item, &file); err != nil {
				return err
			}
		default:
			return NewError("VALIDATION_ERROR", "不支持的文件处理操作。")
		}
		file.UpdatedAt = now
		if err := s.Store.DB.WithContext(ctx).Save(&file).Error; err != nil {
			return err
		}
		affected[item.ID] = true
	}
	for id := range affected {
		var item store.OfflineItem
		if err := s.Store.DB.WithContext(ctx).First(&item, id).Error; err == nil && item.Status == "pending" {
			if err := s.ResumeOffline(ctx, item.BatchID, []int64{item.ID}); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Service) FinishOfflineReplacement(ctx context.Context, item store.OfflineItem, file *store.OfflineFile) error {
	ids := decodeOfflineReplacementIDs(*file)
	if len(ids) == 0 {
		return nil
	}
	meta := decodeOfflinePendingMeta(*file)
	for _, oldID := range ids {
		if oldID == file.CloudFileID {
			continue
		}
		var old store.CloudFile
		if err := s.Store.DB.WithContext(ctx).First(&old, oldID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				continue
			}
			return err
		}
		dir := path.Dir(old.RemotePath)
		entries, err := s.offlineDirectory(ctx, old.CloudAccountID, dir)
		if err != nil {
			return err
		}
		entry := findCloudEntryByID(entries, old.RemoteFileID)
		if entry != nil {
			if entry.IsDir || !strings.EqualFold(entry.Name, path.Base(old.RemotePath)) {
				return errors.New("待替换文件已变化，无法安全删除")
			}
			if s.CloudDelete == nil {
				return errors.New("当前网盘不支持删除旧版本")
			}
			if old.CloudAccountID == item.AccountID {
				err = s.CloudDelete(ctx, old.CloudAccountID, []CloudEntry{*entry})
			} else {
				err = s.deleteCloudFiles(ctx, old.CloudAccountID, []CloudEntry{*entry})
			}
			if err != nil {
				return err
			}
		}
		if err := s.Store.DB.WithContext(ctx).Delete(&store.CloudFile{}, old.ID).Error; err != nil {
			return err
		}
		if old.StrmPath != nil && strings.TrimSpace(*old.StrmPath) != "" {
			_ = os.Remove(*old.StrmPath)
		}
		if err := s.refreshOfflineCoverageAfterDelete(ctx, old, file.CloudFileID); err != nil {
			return err
		}
	}
	if meta.DesiredTargetPath != "" && meta.DesiredTargetPath != file.TargetPath {
		dir := path.Dir(meta.DesiredTargetPath)
		entries, err := s.offlineDirectory(ctx, item.AccountID, dir)
		if err != nil {
			return err
		}
		desiredName := path.Base(meta.DesiredTargetPath)
		conflict := findCloudEntryByName(entries, desiredName)
		if conflict == nil || conflict.ID == file.TargetFileID {
			if conflict == nil && s.CloudRename != nil && file.TargetFileID != "" {
				if err := s.CloudRename(ctx, item.AccountID, file.TargetFileID, desiredName); err != nil {
					return err
				}
				entries, err = s.offlineDirectory(ctx, item.AccountID, dir)
				if err != nil {
					return err
				}
				if found := findCloudEntryByID(entries, file.TargetFileID); found == nil || !strings.EqualFold(found.Name, desiredName) {
					return errors.New("新版本改名后未核验到目标文件")
				}
			}
			file.TargetPath = meta.DesiredTargetPath
			if err := s.Store.DB.WithContext(ctx).Model(&store.CloudFile{}).Where("id = ?", file.CloudFileID).
				Updates(map[string]any{"remote_path": file.TargetPath, "updated_at": time.Now().UTC()}).Error; err != nil {
				return err
			}
			_, _ = s.GenerateStrmForFiles(ctx, []int64{file.CloudFileID})
		}
	}
	file.ReplacementIDs = ""
	file.UpdatedAt = time.Now().UTC()
	return s.Store.DB.WithContext(ctx).Save(file).Error
}

func (s *Service) refreshOfflineCoverageAfterDelete(ctx context.Context, old store.CloudFile, newID int64) error {
	var records []store.CoverageRecord
	if err := s.Store.DB.WithContext(ctx).Where("cloud_file_id = ?", old.ID).Find(&records).Error; err != nil {
		return err
	}
	if len(records) == 0 {
		return nil
	}
	now := time.Now().UTC()
	for _, record := range records {
		var files []store.CloudFile
		if err := s.Store.DB.WithContext(ctx).
			Where("media_item_id = ? AND season_number = ? AND episode_number = ? AND state = 'present'", old.MediaItemID, old.SeasonNumber, old.EpisodeNumber).
			Order("id").Find(&files).Error; err != nil {
			return err
		}
		bestID, bestAccount := int64(0), int64(0)
		for _, candidate := range files {
			if bestID == 0 {
				bestID, bestAccount = candidate.ID, candidate.CloudAccountID
				continue
			}
			var current, next store.CloudFile
			if err := s.Store.DB.WithContext(ctx).First(&current, bestID).Error; err != nil {
				return err
			}
			next = candidate
			if betterImportVersion(next, current, nil) {
				bestID, bestAccount = next.ID, next.CloudAccountID
			}
		}
		if bestID == 0 {
			if err := s.Store.DB.WithContext(ctx).Delete(&store.CoverageRecord{}, record.ID).Error; err != nil {
				return err
			}
			continue
		}
		if err := s.Store.DB.WithContext(ctx).Model(&store.CoverageRecord{}).Where("id = ?", record.ID).
			Updates(map[string]any{"cloud_file_id": bestID, "cloud_account_id": bestAccount, "verified_at": now, "updated_at": now}).Error; err != nil {
			return err
		}
	}
	return nil
}
