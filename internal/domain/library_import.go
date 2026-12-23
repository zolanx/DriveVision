package domain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

const (
	importRootFolderName = "根目录"
	maxImportTrailCalls  = 300
)

type LibraryImportFolderCrumb struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type LibraryImportFoldersView struct {
	AccountID   int64                      `json:"accountId"`
	ParentID    string                     `json:"parentId"`
	FolderName  string                     `json:"folderName"`
	FolderPath  string                     `json:"folderPath"`
	Breadcrumbs []LibraryImportFolderCrumb `json:"breadcrumbs"`
	Folders     []CloudEntry               `json:"folders"`
}

type CreateLibraryImportInput struct {
	CloudAccountID   int64  `json:"cloudAccountId"`
	FolderID         string `json:"folderId"`
	MigrateFiles     bool   `json:"migrateFiles"`
	RenameFiles      bool   `json:"renameFiles"`
	AddSubscriptions bool   `json:"addSubscriptions"`
}

type ManualMatchImportItemInput struct {
	MetadataSource string `json:"metadataSource"`
	MediaType      string `json:"mediaType"`
	ExternalID     string `json:"externalId"`
}

type LibraryImportItemView struct {
	ID             int64                  `json:"id"`
	ImportID       int64                  `json:"importId"`
	FileID         string                 `json:"fileId"`
	ParentID       string                 `json:"parentId"`
	FileName       string                 `json:"fileName"`
	WorkKey        string                 `json:"workKey,omitempty"`
	SourcePath     string                 `json:"sourcePath"`
	CurrentPath    string                 `json:"currentPath"`
	TargetPath     string                 `json:"targetPath"`
	Size           int64                  `json:"size"`
	IsSubtitle     bool                   `json:"isSubtitle"`
	VideoItemID    *int64                 `json:"videoItemId,omitempty"`
	MediaType      string                 `json:"mediaType"`
	SeasonNumber   int                    `json:"seasonNumber"`
	EpisodeNumber  int                    `json:"episodeNumber"`
	MatchMode      string                 `json:"matchMode"`
	MatchStatus    string                 `json:"matchStatus"`
	MetadataSource string                 `json:"metadataSource"`
	ExternalID     string                 `json:"externalId"`
	Title          string                 `json:"title"`
	OriginalTitle  string                 `json:"originalTitle"`
	Year           *int                   `json:"year"`
	Candidates     []ImportMatchCandidate `json:"candidates"`
	MatchReason    string                 `json:"matchReason"`
	State          string                 `json:"state"`
	Migrated       bool                   `json:"migrated"`
	Renamed        bool                   `json:"renamed"`
	SourceDeleted  bool                   `json:"sourceDeleted"`
	Registered     bool                   `json:"registered"`
	Subscribed     bool                   `json:"subscribed"`
	ErrorMessage   *string                `json:"errorMessage"`
	UpdatedAt      time.Time              `json:"updatedAt"`
}

type LibraryImportView struct {
	ID               int64                   `json:"id"`
	CloudAccountID   int64                   `json:"cloudAccountId"`
	CloudAccountName string                  `json:"cloudAccountName"`
	CloudClientID    string                  `json:"cloudClientId"`
	FolderID         string                  `json:"folderId"`
	FolderPath       string                  `json:"folderPath"`
	FolderName       string                  `json:"folderName"`
	MigrateFiles     bool                    `json:"migrateFiles"`
	RenameFiles      bool                    `json:"renameFiles"`
	AddSubscriptions bool                    `json:"addSubscriptions"`
	Status           string                  `json:"status"`
	Stats            map[string]any          `json:"stats"`
	Summary          string                  `json:"summary"`
	ErrorCode        *string                 `json:"errorCode"`
	ErrorMessage     *string                 `json:"errorMessage"`
	StartedAt        *time.Time              `json:"startedAt"`
	FinishedAt       *time.Time              `json:"finishedAt"`
	CreatedAt        time.Time               `json:"createdAt"`
	UpdatedAt        time.Time               `json:"updatedAt"`
	Items            []LibraryImportItemView `json:"items"`
}

type importStats struct {
	FoldersScanned   int `json:"foldersScanned"`
	Videos           int `json:"videos"`
	Subtitles        int `json:"subtitles"`
	SkippedSubtitles int `json:"skippedSubtitles"`
	Matched          int `json:"matched"`
	Unmatched        int `json:"unmatched"`
	Pending          int `json:"pending"`
	Done             int `json:"done"`
	Failed           int `json:"failed"`
	Ignored          int `json:"ignored"`
	Migrated         int `json:"migrated"`
	Renamed          int `json:"renamed"`
	Registered       int `json:"registered"`
	Subscribed       int `json:"subscribed"`
	Warnings         int `json:"warnings"`
}

func (s *Service) BrowseLibraryImportFolders(ctx context.Context, accountID int64, parentID, nameHint string) (*LibraryImportFoldersView, error) {
	if accountID <= 0 {
		return nil, NewError("VALIDATION_ERROR", "请选择网盘账号。")
	}
	account, _, err := s.AccountCompatible(ctx, accountID)
	if err != nil {
		return nil, err
	}
	if err := s.validateImportCapabilities(ctx, account.CloudClientID, false, false); err != nil {
		return nil, err
	}
	parentID = strings.TrimSpace(parentID)
	entries, err := s.CloudList(ctx, accountID, parentID)
	if err != nil {
		return nil, err
	}
	trail := s.importFolderTrail(ctx, accountID, parentID, nameHint)
	folders := make([]CloudEntry, 0)
	for _, entry := range entries {
		if !entry.IsDir {
			continue
		}
		childTrail := append(append([]LibraryImportFolderCrumb{}, trail...), LibraryImportFolderCrumb{ID: entry.ID, Name: entry.Name})
		s.rememberFolderTrail(accountID, entry.ID, childTrail)
		folders = append(folders, entry)
	}
	sort.SliceStable(folders, func(left, right int) bool {
		return strings.ToLower(folders[left].Name) < strings.ToLower(folders[right].Name)
	})
	names := make([]string, 0, len(trail))
	for _, crumb := range trail {
		names = append(names, crumb.Name)
	}
	path := "/"
	if len(names) > 1 {
		path = "/" + strings.Join(names[1:], "/")
	}
	folderName := importRootFolderName
	if len(trail) > 0 {
		folderName = trail[len(trail)-1].Name
	}
	return &LibraryImportFoldersView{
		AccountID: accountID, ParentID: parentID, FolderName: folderName, FolderPath: path,
		Breadcrumbs: trail, Folders: folders,
	}, nil
}

func (s *Service) importFolderTrail(ctx context.Context, accountID int64, folderID, nameHint string) []LibraryImportFolderCrumb {
	root := []LibraryImportFolderCrumb{{ID: "", Name: importRootFolderName}}
	if folderID == "" {
		return root
	}
	if cached, ok := s.cachedFolderTrail(accountID, folderID); ok {
		return cached
	}
	if found, trail := s.searchImportFolderTrail(ctx, accountID, folderID); found {
		return trail
	}
	name := strings.TrimSpace(nameHint)
	if name == "" {
		name = "当前文件夹"
	}
	return append(root, LibraryImportFolderCrumb{ID: folderID, Name: name})
}

func (s *Service) searchImportFolderTrail(ctx context.Context, accountID int64, folderID string) (bool, []LibraryImportFolderCrumb) {
	type node struct {
		id    string
		trail []LibraryImportFolderCrumb
	}
	root := []LibraryImportFolderCrumb{{ID: "", Name: importRootFolderName}}
	stack := []node{{id: "", trail: root}}
	visited := map[string]bool{"": true}
	calls := 0
	for len(stack) > 0 && calls < maxImportTrailCalls {
		current := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if err := ctx.Err(); err != nil {
			return false, nil
		}
		entries, err := s.CloudList(ctx, accountID, current.id)
		calls++
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if !entry.IsDir || entry.ID == "" || visited[entry.ID] {
				continue
			}
			visited[entry.ID] = true
			next := append(append([]LibraryImportFolderCrumb{}, current.trail...), LibraryImportFolderCrumb{ID: entry.ID, Name: entry.Name})
			s.rememberFolderTrail(accountID, entry.ID, next)
			if entry.ID == folderID {
				return true, next
			}
			stack = append(stack, node{id: entry.ID, trail: next})
		}
	}
	return false, nil
}

func (s *Service) cachedFolderTrail(accountID int64, folderID string) ([]LibraryImportFolderCrumb, bool) {
	s.importMu.Lock()
	defer s.importMu.Unlock()
	if s.folderTrails == nil {
		s.folderTrails = map[int64]map[string][]LibraryImportFolderCrumb{}
	}
	trail, ok := s.folderTrails[accountID][folderID]
	if !ok {
		return nil, false
	}
	return append([]LibraryImportFolderCrumb{}, trail...), true
}

func (s *Service) rememberFolderTrail(accountID int64, folderID string, trail []LibraryImportFolderCrumb) {
	if folderID == "" {
		return
	}
	s.importMu.Lock()
	defer s.importMu.Unlock()
	if s.folderTrails == nil {
		s.folderTrails = map[int64]map[string][]LibraryImportFolderCrumb{}
	}
	accountTrails := s.folderTrails[accountID]
	if accountTrails == nil {
		accountTrails = map[string][]LibraryImportFolderCrumb{}
		s.folderTrails[accountID] = accountTrails
	}
	if len(accountTrails) > 5000 {
		return
	}
	accountTrails[folderID] = append([]LibraryImportFolderCrumb{}, trail...)
}

func (s *Service) validateImportCapabilities(ctx context.Context, clientID string, migrate, rename bool) error {
	capabilities := s.CloudFileCapabilities(ctx, clientID)
	if s.CloudList == nil || !capabilities.Browse {
		return NewError("IMPORT_UNSUPPORTED", importReasonOr(capabilities.BrowseReason, "当前网盘客户端不支持浏览目录。"))
	}
	if migrate && (s.CloudCopy == nil || s.CloudDelete == nil || !capabilities.Copy || !capabilities.Delete) {
		reason := capabilities.CopyReason
		if capabilities.Copy {
			reason = capabilities.DeleteReason
		}
		if !capabilities.Copy && reason == "" {
			reason = "当前网盘客户端不支持文件复制。"
		}
		if capabilities.Copy && reason == "" {
			reason = "当前网盘客户端不支持删除文件。"
		}
		return NewError("IMPORT_UNSUPPORTED", importReasonOr(reason, "当前网盘客户端不支持复制并删除的迁移方式。"))
	}
	if rename && (s.CloudRename == nil || !capabilities.Rename) {
		return NewError("IMPORT_UNSUPPORTED", importReasonOr(capabilities.RenameReason, "当前网盘客户端不支持文件重命名。"))
	}
	return nil
}

func importReasonOr(reason, fallback string) string {
	if strings.TrimSpace(reason) != "" {
		return reason
	}
	return fallback
}

func (s *Service) CreateLibraryImport(ctx context.Context, input CreateLibraryImportInput) (*LibraryImportView, error) {
	if input.CloudAccountID <= 0 {
		return nil, NewError("VALIDATION_ERROR", "请选择网盘账号。")
	}
	account, _, err := s.AccountCompatible(ctx, input.CloudAccountID)
	if err != nil {
		return nil, err
	}
	if err := s.validateImportCapabilities(ctx, account.CloudClientID, input.MigrateFiles, input.RenameFiles); err != nil {
		return nil, err
	}
	var active int64
	if err := s.Store.DB.WithContext(ctx).Model(&store.LibraryImport{}).
		Where("cloud_account_id = ? AND status IN ?", account.ID, []string{"queued", "running"}).
		Count(&active).Error; err != nil {
		return nil, err
	}
	if active > 0 {
		return nil, NewError("IMPORT_ACCOUNT_BUSY", "该账号已有进行中的导入任务。")
	}
	folderID := strings.TrimSpace(input.FolderID)
	folderName, folderPath, err := s.resolveImportSourceFolder(ctx, account.ID, folderID)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	row := store.LibraryImport{
		CloudAccountID: account.ID, CloudClientID: account.CloudClientID,
		FolderID: folderID, FolderPath: folderPath, FolderName: folderName,
		MigrateFiles: input.MigrateFiles, RenameFiles: input.RenameFiles, AddSubscriptions: input.AddSubscriptions,
		Status: "queued", Stats: "{}", Summary: "", CreatedAt: now, UpdatedAt: now,
	}
	if err := s.Store.DB.WithContext(ctx).Create(&row).Error; err != nil {
		if isImportUniqueError(err) {
			return nil, NewError("IMPORT_ACCOUNT_BUSY", "该账号已有进行中的导入任务。")
		}
		return nil, err
	}
	s.TaskLog(applog.LevelInfo, "import", row.ID, "创建导入任务。", "folder="+quoteLogValue(row.FolderPath))
	s.clearImportStop(row.ID)
	go s.runLibraryImport(row.ID)
	return s.libraryImportView(ctx, row, true)
}

func (s *Service) resolveImportSourceFolder(ctx context.Context, accountID int64, folderID string) (string, string, error) {
	if folderID == "" {
		if _, err := s.CloudList(ctx, accountID, ""); err != nil {
			return "", "", err
		}
		return importRootFolderName, "/", nil
	}
	found, trail := s.searchImportFolderTrail(ctx, accountID, folderID)
	if !found {
		return "", "", NewError("IMPORT_FOLDER_NOT_FOUND", "所选文件夹不存在或无法访问。")
	}
	if _, err := s.CloudList(ctx, accountID, folderID); err != nil {
		return "", "", err
	}
	names := make([]string, 0, len(trail))
	for _, crumb := range trail {
		names = append(names, crumb.Name)
	}
	path := "/"
	if len(names) > 1 {
		path = "/" + strings.Join(names[1:], "/")
	}
	return trail[len(trail)-1].Name, path, nil
}

func (s *Service) LibraryImport(ctx context.Context, id int64) (*LibraryImportView, error) {
	var row store.LibraryImport
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NewError("IMPORT_NOT_FOUND", "导入任务不存在。")
		}
		return nil, err
	}
	return s.libraryImportView(ctx, row, true)
}

func (s *Service) libraryImportView(ctx context.Context, row store.LibraryImport, withItems bool) (*LibraryImportView, error) {
	view := &LibraryImportView{
		ID: row.ID, CloudAccountID: row.CloudAccountID, CloudAccountName: s.CloudAccountName(ctx, row.CloudAccountID),
		CloudClientID: row.CloudClientID, FolderID: row.FolderID, FolderPath: row.FolderPath, FolderName: row.FolderName,
		MigrateFiles: row.MigrateFiles, RenameFiles: row.RenameFiles, AddSubscriptions: row.AddSubscriptions,
		Status: row.Status, Stats: importStatsToMap(decodeImportStats(row.Stats)), Summary: row.Summary,
		ErrorCode: row.ErrorCode, ErrorMessage: row.ErrorMessage, StartedAt: row.StartedAt, FinishedAt: row.FinishedAt,
		CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt, Items: []LibraryImportItemView{},
	}
	if !withItems {
		return view, nil
	}
	var items []store.LibraryImportItem
	if err := s.Store.DB.WithContext(ctx).Where("import_id = ?", row.ID).Order("is_subtitle, id").Find(&items).Error; err != nil {
		return nil, err
	}
	view.Items = make([]LibraryImportItemView, 0, len(items))
	for _, item := range items {
		view.Items = append(view.Items, libraryImportItemView(item))
	}
	return view, nil
}

func libraryImportItemView(item store.LibraryImportItem) LibraryImportItemView {
	candidates := []ImportMatchCandidate{}
	if strings.TrimSpace(item.Candidates) != "" {
		_ = json.Unmarshal([]byte(item.Candidates), &candidates)
	}
	if candidates == nil {
		candidates = []ImportMatchCandidate{}
	}
	return LibraryImportItemView{
		ID: item.ID, ImportID: item.ImportID, FileID: item.FileID, ParentID: item.ParentID, FileName: item.FileName,
		WorkKey: item.WorkKey, SourcePath: item.SourcePath, CurrentPath: item.CurrentPath, TargetPath: item.TargetPath,
		Size: item.Size, IsSubtitle: item.IsSubtitle, VideoItemID: item.VideoItemID,
		MediaType: item.MediaType, SeasonNumber: item.SeasonNumber, EpisodeNumber: item.EpisodeNumber,
		MatchMode: item.MatchMode, MatchStatus: item.MatchStatus, MetadataSource: item.MetadataSource,
		ExternalID: item.ExternalID, Title: item.Title, OriginalTitle: item.OriginalTitle, Year: item.Year,
		Candidates: candidates, MatchReason: item.MatchReason, State: item.State,
		Migrated: item.Migrated, Renamed: item.Renamed, SourceDeleted: item.SourceDeleted,
		Registered: item.Registered, Subscribed: item.Subscribed,
		ErrorMessage: item.ErrorMessage, UpdatedAt: item.UpdatedAt,
	}
}

func (s *Service) RetryLibraryImport(ctx context.Context, id int64) (*LibraryImportView, error) {
	var row store.LibraryImport
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, NewError("IMPORT_NOT_FOUND", "导入任务不存在。")
		}
		return nil, err
	}
	if row.Status == "queued" || row.Status == "running" {
		return nil, NewError("IMPORT_BUSY", "导入任务正在运行。")
	}
	if _, _, err := s.AccountCompatible(ctx, row.CloudAccountID); err != nil {
		return nil, err
	}
	if err := s.validateImportCapabilities(ctx, row.CloudClientID, row.MigrateFiles, row.RenameFiles); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	if err := s.Store.DB.WithContext(ctx).Model(&store.LibraryImportItem{}).
		Where("import_id = ? AND state IN ?", id, []string{"failed", "interrupted", "running"}).
		Updates(map[string]any{"state": "pending", "error_message": nil, "updated_at": now}).Error; err != nil {
		return nil, err
	}
	if err := s.queueLibraryImport(ctx, id); err != nil {
		return nil, err
	}
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		return nil, err
	}
	return s.libraryImportView(ctx, row, true)
}

func (s *Service) queueLibraryImport(ctx context.Context, id int64) error {
	var row store.LibraryImport
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		return NewError("IMPORT_NOT_FOUND", "导入任务不存在。")
	}
	if row.Status == "queued" || row.Status == "running" {
		return NewError("IMPORT_BUSY", "导入任务正在运行。")
	}
	var others int64
	if err := s.Store.DB.WithContext(ctx).Model(&store.LibraryImport{}).
		Where("cloud_account_id = ? AND id <> ? AND status IN ?", row.CloudAccountID, id, []string{"queued", "running"}).
		Count(&others).Error; err != nil {
		return err
	}
	if others > 0 {
		return NewError("IMPORT_ACCOUNT_BUSY", "该账号已有进行中的导入任务。")
	}
	now := time.Now().UTC()
	result := s.Store.DB.WithContext(ctx).Model(&store.LibraryImport{}).
		Where("id = ? AND status NOT IN ?", id, []string{"queued", "running"}).
		Updates(map[string]any{
			"status": "queued", "started_at": nil, "finished_at": nil,
			"error_code": nil, "error_message": nil, "summary": "", "updated_at": now,
		})
	if result.Error != nil {
		if isImportUniqueError(result.Error) {
			return NewError("IMPORT_ACCOUNT_BUSY", "该账号已有进行中的导入任务。")
		}
		return result.Error
	}
	if result.RowsAffected == 0 {
		return NewError("IMPORT_BUSY", "导入任务正在运行。")
	}
	s.clearImportStop(id)
	go s.runLibraryImport(id)
	return nil
}

func (s *Service) StopLibraryImport(ctx context.Context, id int64) error {
	var row store.LibraryImport
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		return NewError("IMPORT_NOT_FOUND", "导入任务不存在。")
	}
	if row.Status != "queued" && row.Status != "running" {
		return NewError("TASK_NOT_RUNNING", "任务不在运行中。")
	}
	s.requestImportStop(id)
	now := time.Now().UTC()
	result := s.Store.DB.WithContext(ctx).Model(&store.LibraryImport{}).
		Where("id = ? AND status = ?", id, "queued").
		Updates(map[string]any{"status": "cancelled", "summary": "已停止。", "finished_at": now, "updated_at": now})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected > 0 {
		s.TaskLog(applog.LevelWarning, "import", id, "导入已停止。")
	}
	return nil
}

func (s *Service) requestImportStop(id int64) {
	s.importMu.Lock()
	defer s.importMu.Unlock()
	if s.importStops == nil {
		s.importStops = map[int64]bool{}
	}
	s.importStops[id] = true
}

func (s *Service) importStopRequested(id int64) bool {
	s.importMu.Lock()
	defer s.importMu.Unlock()
	return s.importStops[id]
}

func (s *Service) clearImportStop(id int64) {
	s.importMu.Lock()
	defer s.importMu.Unlock()
	delete(s.importStops, id)
}

func (s *Service) ManualMatchLibraryImportItem(ctx context.Context, importID, itemID int64, input ManualMatchImportItemInput) (*LibraryImportView, error) {
	var row store.LibraryImport
	if err := s.Store.DB.WithContext(ctx).First(&row, importID).Error; err != nil {
		return nil, NewError("IMPORT_NOT_FOUND", "导入任务不存在。")
	}
	if row.Status == "queued" || row.Status == "running" {
		return nil, NewError("IMPORT_BUSY", "导入任务正在运行。")
	}
	var item store.LibraryImportItem
	if err := s.Store.DB.WithContext(ctx).Where("id = ? AND import_id = ?", itemID, importID).First(&item).Error; err != nil {
		return nil, NewError("IMPORT_ITEM_NOT_FOUND", "导入条目不存在。")
	}
	source := strings.TrimSpace(input.MetadataSource)
	if source == "" {
		source = "tmdb"
	}
	mediaType := strings.TrimSpace(input.MediaType)
	if mediaType != "movie" && mediaType != "tv" {
		return nil, NewError("VALIDATION_ERROR", "媒体类型不合法。")
	}
	externalID := strings.TrimSpace(input.ExternalID)
	if externalID == "" {
		return nil, NewError("VALIDATION_ERROR", "请选择要匹配的条目。")
	}
	if item.MediaType != "" && item.MediaType != mediaType {
		return nil, NewError("VALIDATION_ERROR", "所选条目类型与文件解析结果不一致。")
	}
	detail, err := s.importDetail(ctx, source, mediaType, externalID)
	if err != nil || detail == nil {
		return nil, NewError("MEDIA_NOT_FOUND", "未找到所选条目。")
	}
	season := item.SeasonNumber
	if mediaType == "tv" {
		if season <= 0 {
			season = 1
		}
		if detail.NumberOfSeasons > 0 && season > detail.NumberOfSeasons {
			return nil, NewError("VALIDATION_ERROR", "所选剧集不包含该季。")
		}
		if item.EpisodeNumber > 0 && source == "tmdb" {
			episodes, seasonErr := s.importMetadataSeason(ctx, externalID, season)
			if seasonErr != nil {
				return nil, NewError("VALIDATION_ERROR", "无法校验所选剧集的季集。")
			}
			if len(episodes) > 0 && !importSeasonHasEpisode(episodes, season, item.EpisodeNumber) {
				return nil, NewError("VALIDATION_ERROR", "所选剧集不包含该集。")
			}
		}
	}
	now := time.Now().UTC()
	candidate := ImportMatchCandidate{
		MetadataSource: source, ExternalID: externalID, MediaType: mediaType,
		Title: detail.Title, OriginalTitle: detail.OriginalTitle, Year: detail.Year, Overview: detail.Overview,
	}
	candidates, _ := json.Marshal([]ImportMatchCandidate{candidate})
	updates := map[string]any{
		"match_mode": "manual", "match_status": "matched", "metadata_source": source, "external_id": externalID,
		"media_type": mediaType, "title": detail.Title, "original_title": detail.OriginalTitle,
		"year": detail.Year, "candidates": string(candidates), "match_reason": "手动匹配",
		"state": "pending", "error_message": nil, "updated_at": now,
	}
	query := s.Store.DB.WithContext(ctx).Model(&store.LibraryImportItem{}).
		Where("import_id = ? AND state NOT IN ?", importID, []string{"done", "ignored", "skipped"})
	if item.WorkKey != "" {
		query = query.Where("work_key = ?", item.WorkKey)
	} else {
		query = query.Where("id = ?", item.ID)
	}
	if err := query.Updates(updates).Error; err != nil {
		return nil, err
	}
	if mediaType == "tv" {
		seasonQuery := s.Store.DB.WithContext(ctx).Model(&store.LibraryImportItem{}).
			Where("import_id = ? AND season_number <= 0 AND state NOT IN ?", importID, []string{"done", "ignored", "skipped"})
		if item.WorkKey != "" {
			seasonQuery = seasonQuery.Where("work_key = ?", item.WorkKey)
		} else {
			seasonQuery = seasonQuery.Where("id = ?", item.ID)
		}
		_ = seasonQuery.Updates(map[string]any{"season_number": season, "updated_at": now}).Error
	}
	if err := s.queueLibraryImport(ctx, importID); err != nil {
		return nil, err
	}
	if err := s.Store.DB.WithContext(ctx).First(&row, importID).Error; err != nil {
		return nil, err
	}
	return s.libraryImportView(ctx, row, true)
}

func (s *Service) IgnoreLibraryImportItem(ctx context.Context, importID, itemID int64) (*LibraryImportView, error) {
	var row store.LibraryImport
	if err := s.Store.DB.WithContext(ctx).First(&row, importID).Error; err != nil {
		return nil, NewError("IMPORT_NOT_FOUND", "导入任务不存在。")
	}
	if row.Status == "queued" || row.Status == "running" {
		return nil, NewError("IMPORT_BUSY", "导入任务正在运行。")
	}
	var item store.LibraryImportItem
	if err := s.Store.DB.WithContext(ctx).Where("id = ? AND import_id = ?", itemID, importID).First(&item).Error; err != nil {
		return nil, NewError("IMPORT_ITEM_NOT_FOUND", "导入条目不存在。")
	}
	now := time.Now().UTC()
	updates := map[string]any{
		"match_status": "ignored", "state": "ignored", "match_reason": "已忽略", "error_message": nil, "updated_at": now,
	}
	if err := s.Store.DB.WithContext(ctx).Model(&store.LibraryImportItem{}).Where("id = ?", item.ID).Updates(updates).Error; err != nil {
		return nil, err
	}
	if !item.IsSubtitle {
		if err := s.Store.DB.WithContext(ctx).Model(&store.LibraryImportItem{}).
			Where("import_id = ? AND video_item_id = ? AND state <> ?", importID, item.ID, "done").
			Updates(updates).Error; err != nil {
			return nil, err
		}
	}
	if err := s.refreshLibraryImportResult(ctx, importID); err != nil {
		return nil, err
	}
	if err := s.Store.DB.WithContext(ctx).First(&row, importID).Error; err != nil {
		return nil, err
	}
	return s.libraryImportView(ctx, row, true)
}

func (s *Service) refreshLibraryImportResult(ctx context.Context, importID int64) error {
	var row store.LibraryImport
	if err := s.Store.DB.WithContext(ctx).First(&row, importID).Error; err != nil {
		return err
	}
	if row.Status == "queued" || row.Status == "running" {
		return nil
	}
	previous := decodeImportStats(row.Stats)
	var items []store.LibraryImportItem
	if err := s.Store.DB.WithContext(ctx).Where("import_id = ?", importID).Find(&items).Error; err != nil {
		return err
	}
	stats := computeImportStats(items, previous.FoldersScanned, previous.SkippedSubtitles)
	status := deriveImportStatus(stats)
	summary := importStatsSummary(stats)
	now := time.Now().UTC()
	return s.Store.DB.WithContext(ctx).Model(&store.LibraryImport{}).Where("id = ?", importID).Updates(map[string]any{
		"status": status, "stats": store.JSONString(importStatsMap(stats)), "summary": summary,
		"finished_at": row.FinishedAt, "updated_at": now,
	}).Error
}

func (s *Service) RecoverInterruptedLibraryImports(ctx context.Context) {
	var rows []store.LibraryImport
	if err := s.Store.DB.WithContext(ctx).Where("status IN ?", []string{"queued", "running"}).Find(&rows).Error; err != nil {
		return
	}
	now := time.Now().UTC()
	for _, row := range rows {
		message := "服务重启，导入任务已中断，可重试。"
		_ = s.Store.DB.WithContext(ctx).Model(&store.LibraryImport{}).Where("id = ?", row.ID).Updates(map[string]any{
			"status": "interrupted", "error_code": "IMPORT_INTERRUPTED", "error_message": message,
			"finished_at": now, "updated_at": now,
		}).Error
		_ = s.Store.DB.WithContext(ctx).Model(&store.LibraryImportItem{}).
			Where("import_id = ? AND state = ?", row.ID, "running").
			Updates(map[string]any{"state": "pending", "updated_at": now}).Error
		s.TaskLog(applog.LevelWarning, "import", row.ID, message)
	}
}

func isImportUniqueError(err error) bool {
	if err == nil {
		return false
	}
	text := strings.ToLower(err.Error())
	return strings.Contains(text, "unique") || strings.Contains(text, "duplicate") || strings.Contains(text, "constraint")
}

func decodeImportStats(raw string) importStats {
	stats := importStats{}
	if strings.TrimSpace(raw) != "" {
		_ = json.Unmarshal([]byte(raw), &stats)
	}
	return stats
}

func importStatsMap(stats importStats) map[string]any {
	body, _ := json.Marshal(stats)
	output := map[string]any{}
	_ = json.Unmarshal(body, &output)
	return output
}

func importStatsToMap(stats importStats) map[string]any {
	return importStatsMap(stats)
}

func computeImportStats(items []store.LibraryImportItem, foldersScanned, skippedSubtitles int) importStats {
	stats := importStats{FoldersScanned: foldersScanned, SkippedSubtitles: skippedSubtitles}
	for _, item := range items {
		if item.IsSubtitle {
			stats.Subtitles++
		} else {
			stats.Videos++
			switch item.MatchStatus {
			case "matched":
				stats.Matched++
			case "unmatched":
				stats.Unmatched++
			}
		}
		switch item.State {
		case "done":
			stats.Done++
		case "failed":
			stats.Failed++
		case "ignored":
			stats.Ignored++
		case "pending", "running":
			stats.Pending++
		}
		if item.Migrated && item.SourceDeleted {
			stats.Migrated++
		}
		if item.Renamed {
			stats.Renamed++
		}
		if item.Registered {
			stats.Registered++
		}
		if item.Subscribed {
			stats.Subscribed++
		}
		if item.ErrorMessage != nil && *item.ErrorMessage != "" && item.State != "failed" && item.State != "ignored" {
			stats.Warnings++
		}
	}
	return stats
}

func deriveImportStatus(stats importStats) string {
	if stats.Failed > 0 {
		if stats.Done == 0 && stats.Pending == 0 && stats.Unmatched == 0 {
			return "failed"
		}
		return "partial_failed"
	}
	if stats.Pending > 0 || stats.Unmatched > 0 || stats.Warnings > 0 {
		return "partial_failed"
	}
	return "succeeded"
}

func importStatsSummary(stats importStats) string {
	parts := []string{fmt.Sprintf("视频 %d 个", stats.Videos), fmt.Sprintf("完成 %d", stats.Done)}
	if stats.Unmatched > 0 {
		parts = append(parts, fmt.Sprintf("待处理 %d", stats.Unmatched))
	}
	if stats.Failed > 0 {
		parts = append(parts, fmt.Sprintf("失败 %d", stats.Failed))
	}
	if stats.Warnings > 0 {
		parts = append(parts, fmt.Sprintf("警告 %d", stats.Warnings))
	}
	if stats.SkippedSubtitles > 0 {
		parts = append(parts, fmt.Sprintf("跳过字幕 %d", stats.SkippedSubtitles))
	}
	return strings.Join(parts, "，")
}

func importSeasonHasEpisode(episodes []MetadataEpisode, seasonNumber, episodeNumber int) bool {
	for _, episode := range episodes {
		if episode.SeasonNumber == seasonNumber && episode.EpisodeNumber == episodeNumber {
			return true
		}
	}
	return false
}
