package domain

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

type MediaOrganizationFile struct {
	ID             int64     `json:"id"`
	MediaItemID    int64     `json:"mediaItemId"`
	Title          string    `json:"title"`
	Year           *int      `json:"year"`
	MediaType      string    `json:"mediaType"`
	MetadataSource string    `json:"metadataSource"`
	ExternalID     string    `json:"externalId"`
	CloudAccountID int64     `json:"cloudAccountId"`
	AccountName    string    `json:"accountName"`
	CloudClientID  string    `json:"cloudClientId"`
	RemoteFileID   string    `json:"remoteFileId"`
	RemotePath     string    `json:"remotePath"`
	SeasonNumber   int       `json:"seasonNumber"`
	EpisodeNumber  int       `json:"episodeNumber"`
	Size           *int64    `json:"size"`
	State          string    `json:"state"`
	StrmState      string    `json:"strmState"`
	StrmPath       *string   `json:"strmPath"`
	UpdatedAt      time.Time `json:"updatedAt"`
}

type MediaOrganizationSummary struct {
	MediaCount   int64 `json:"mediaCount"`
	FileCount    int64 `json:"fileCount"`
	PresentCount int64 `json:"presentCount"`
	MissingCount int64 `json:"missingCount"`
	PresentBytes int64 `json:"presentBytes"`
}

func (s *Service) ListMediaOrganizationFiles(ctx context.Context, search string, page, pageSize int) (map[string]any, error) {
	if page < 1 {
		page = 1
	}
	if pageSize <= 0 || pageSize > 100 {
		pageSize = 20
	}
	base := s.Store.DB.WithContext(ctx).Table("cloud_file cf").
		Joins("join media_item mi on mi.id = cf.media_item_id").
		Joins("join cloud_account ca on ca.id = cf.cloud_account_id")
	if strings.TrimSpace(search) != "" {
		like := "%" + strings.ToLower(strings.TrimSpace(search)) + "%"
		base = base.Where("lower(mi.title) LIKE ? OR lower(ca.display_name) LIKE ? OR lower(cf.remote_path) LIKE ?", like, like, like)
	}
	var summary MediaOrganizationSummary
	if err := base.Session(&gorm.Session{}).Select(`count(distinct cf.media_item_id) as media_count,
		count(*) as file_count,
		sum(case when cf.state = 'present' then 1 else 0 end) as present_count,
		sum(case when cf.state <> 'present' then 1 else 0 end) as missing_count,
		coalesce(sum(case when cf.state = 'present' then cf.size else 0 end), 0) as present_bytes`).
		Scan(&summary).Error; err != nil {
		return nil, err
	}
	var total int64
	if err := base.Session(&gorm.Session{}).Count(&total).Error; err != nil {
		return nil, err
	}
	var rows []MediaOrganizationFile
	err := base.Session(&gorm.Session{}).
		Select(`cf.id, cf.media_item_id, mi.title, mi.year, mi.media_type, mi.metadata_source, mi.external_id,
			cf.cloud_account_id, ca.display_name as account_name, ca.cloud_client_id,
			cf.remote_file_id, cf.remote_path, cf.season_number, cf.episode_number,
			cf.size, cf.state, cf.strm_state, cf.strm_path, cf.updated_at`).
		Order("mi.title, cf.season_number, cf.episode_number").
		Limit(pageSize).Offset((page - 1) * pageSize).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	if rows == nil {
		rows = []MediaOrganizationFile{}
	}
	totalPages := 1
	if total > 0 {
		totalPages = int((total + int64(pageSize) - 1) / int64(pageSize))
	}
	return map[string]any{
		"files": rows, "summary": summary, "page": page, "totalPages": totalPages, "total": total,
	}, nil
}

func (s *Service) ReorganizeMediaFile(ctx context.Context, id int64) (map[string]any, error) {
	var file store.CloudFile
	if err := s.Store.DB.WithContext(ctx).First(&file, id).Error; err != nil {
		return nil, NewError("MEDIA_FILE_NOT_FOUND", "媒体文件不存在。")
	}
	var item store.MediaItem
	if err := s.Store.DB.WithContext(ctx).First(&item, file.MediaItemID).Error; err != nil {
		return nil, NewError("MEDIA_NOT_FOUND", "媒体不存在。")
	}
	stats, err := s.renameItem(ctx, item)
	if err != nil {
		return nil, err
	}
	strm, _ := s.GenerateStrmForFiles(ctx, []int64{id})
	return map[string]any{"rename": stats, "strm": strm}, nil
}

func (s *Service) DeleteMediaFile(ctx context.Context, id int64) error {
	var file store.CloudFile
	if err := s.Store.DB.WithContext(ctx).First(&file, id).Error; err != nil {
		return NewError("MEDIA_FILE_NOT_FOUND", "媒体文件不存在。")
	}
	return s.Store.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("cloud_file_id = ?", id).Delete(&store.CoverageRecord{}).Error; err != nil {
			return err
		}
		return tx.Delete(&store.CloudFile{}, id).Error
	})
}

func (s *Service) StrmToken(id int64) string {
	mac := hmac.New(sha256.New, []byte(s.Config.CredentialEncryptionKey))
	_, _ = mac.Write([]byte(fmt.Sprintf("strm:%d", id)))
	return hex.EncodeToString(mac.Sum(nil))
}

func (s *Service) VerifyStrmToken(id int64, token string) bool {
	expected := s.StrmToken(id)
	return hmac.Equal([]byte(expected), []byte(token))
}

func (s *Service) GenerateStrmForFiles(ctx context.Context, ids []int64) (map[string]any, error) {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	summary := map[string]any{"generated": 0, "failed": 0, "unsupported": 0, "skipped": 0}
	if !settings.StrmEnabled || strings.TrimSpace(settings.StrmRoot) == "" {
		summary["skipped"] = len(ids)
		return summary, nil
	}
	root, err := filepath.Abs(settings.StrmRoot)
	if err != nil {
		return nil, NewError("VALIDATION_ERROR", "STRM 根目录不合法。")
	}
	query := s.Store.DB.WithContext(ctx).Model(&store.CloudFile{}).Where("state = 'present'")
	if len(ids) > 0 {
		query = query.Where("id IN ?", ids)
	}
	var files []store.CloudFile
	if err := query.Find(&files).Error; err != nil {
		return nil, err
	}
	generated, failed, unsupported, skipped := 0, 0, 0, 0
	var failures []string
	for _, file := range files {
		name := file.RemotePath
		if index := strings.LastIndexAny(name, `/\`); index >= 0 {
			name = name[index+1:]
		}
		if !IsVideoFile(name) {
			skipped++
			continue
		}
		var account store.CloudAccount
		if err := s.Store.DB.WithContext(ctx).First(&account, file.CloudAccountID).Error; err != nil {
			failed++
			failures = append(failures, "网盘账号不存在")
			continue
		}
		definition := FindCloudClient(account.CloudClientID)
		if definition == nil || !definition.Capabilities["strm"] {
			unsupported++
			_ = s.Store.DB.WithContext(ctx).Model(&file).Updates(map[string]any{
				"strm_state": "unsupported", "strm_error": "当前网盘不支持 STRM 播放。", "updated_at": time.Now().UTC(),
			}).Error
			continue
		}
		var item store.MediaItem
		if err := s.Store.DB.WithContext(ctx).First(&item, file.MediaItemID).Error; err != nil {
			skipped++
			continue
		}
		segments := s.strmSegments(settings, item, file)
		target := filepath.Join(append([]string{root}, segments...)...)
		if !pathInside(root, target) {
			failed++
			failures = append(failures, "STRM 目标路径超出根目录")
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			failed++
			failures = append(failures, err.Error())
			continue
		}
		publicURL := strings.TrimRight(settings.AppBaseURL, "/") + fmt.Sprintf("/api/strm/%d?token=%s", file.ID, s.StrmToken(file.ID))
		if err := os.WriteFile(target, []byte(publicURL), 0o644); err != nil {
			failed++
			failures = append(failures, err.Error())
			continue
		}
		if file.StrmPath != nil && *file.StrmPath != "" && *file.StrmPath != target {
			_ = os.Remove(*file.StrmPath)
		}
		now := time.Now().UTC()
		_ = s.Store.DB.WithContext(ctx).Model(&file).Updates(map[string]any{
			"strm_state": "generated", "strm_path": target, "strm_generated_at": now,
			"strm_error": nil, "updated_at": now,
		}).Error
		generated++
	}
	summary["generated"] = generated
	summary["failed"] = failed
	summary["unsupported"] = unsupported
	summary["skipped"] = summary["skipped"].(int) + skipped
	if len(failures) > 0 {
		summary["errors"] = failures
	}
	return summary, nil
}

func (s *Service) strmSegments(settings *Settings, item store.MediaItem, file store.CloudFile) []string {
	directory := "未分类"
	if item.CustomDirectoryPath != nil && strings.TrimSpace(*item.CustomDirectoryPath) != "" {
		directory = strings.TrimSpace(*item.CustomDirectoryPath)
	}
	segments := []string{}
	for _, part := range strings.Split(directory, "/") {
		if part != "" && part != "." && part != ".." {
			segments = append(segments, part)
		}
	}
	originalTitle := ""
	if item.OriginalTitle != nil {
		originalTitle = *item.OriginalTitle
	}
	segments = append(segments, workFolderName(
		settings, item.Title, originalTitle, item.Year, item.MetadataSource, item.ExternalID,
	))
	if item.MediaType == "tv" {
		season := file.SeasonNumber
		if season <= 0 {
			season = 1
		}
		segments = append(segments, fmt.Sprintf("Season %02d", season))
	}
	name := file.RemotePath
	if index := strings.LastIndexAny(name, `/\`); index >= 0 {
		name = name[index+1:]
	}
	extension := filepath.Ext(name)
	if extension == "" {
		name += ".strm"
	} else {
		name = strings.TrimSuffix(name, extension) + ".strm"
	}
	segments = append(segments, name)
	return segments
}

func pathInside(root, target string) bool {
	relative, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	return relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

func (s *Service) StrmFile(ctx context.Context, id int64) (*store.CloudFile, *store.CloudAccount, error) {
	var file store.CloudFile
	if err := s.Store.DB.WithContext(ctx).First(&file, id).Error; err != nil {
		return nil, nil, NewError("MEDIA_FILE_NOT_FOUND", "媒体文件不存在。")
	}
	var account store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).First(&account, file.CloudAccountID).Error; err != nil {
		return nil, nil, NewError("MEDIA_FILE_NOT_FOUND", "网盘账号不存在。")
	}
	return &file, &account, nil
}

func (s *Service) RebuildAllStrm(ctx context.Context) (map[string]any, error) {
	return s.GenerateStrmForFiles(ctx, nil)
}

// UpdateAppBaseURL saves appBaseUrl and rebuilds all STRM files so they point at the new address.
func (s *Service) UpdateAppBaseURL(ctx context.Context, baseURL string) (map[string]any, error) {
	if _, err := s.SaveSettings(ctx, map[string]any{"appBaseUrl": baseURL}); err != nil {
		return nil, err
	}
	return s.RebuildAllStrm(ctx)
}
