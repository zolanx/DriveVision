package domain

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

type maintenanceCloudFile struct {
	Account   store.CloudAccount
	Entry     CloudEntry
	Directory string
	Path      string
}

type maintenanceListing struct {
	AccountID int64
	Directory string
	Exists    bool
	Entries   []CloudEntry
	Files     []maintenanceCloudFile
	Err       error
}

type maintenancePlan struct {
	Accounts    []store.CloudAccount
	Directories map[int64][]string
}

func workDirectoryForItem(settings *Settings, item store.MediaItem, season int) string {
	originalTitle := ""
	if item.OriginalTitle != nil {
		originalTitle = *item.OriginalTitle
	}
	category := "未分类"
	if item.CustomDirectoryPath != nil && strings.TrimSpace(*item.CustomDirectoryPath) != "" {
		category = strings.Trim(strings.TrimSpace(*item.CustomDirectoryPath), "/")
	}
	root := "/DriveVision"
	if settings != nil && strings.TrimSpace(settings.LibraryRoot) != "" {
		root = strings.TrimSpace(settings.LibraryRoot)
	}
	segments := []string{}
	if trimmed := strings.Trim(root, "/"); trimmed != "" {
		segments = append(segments, trimmed)
	}
	if trimmed := strings.Trim(category, "/"); trimmed != "" {
		segments = append(segments, trimmed)
	}
	segments = append(segments, workFolderName(
		settings, item.Title, originalTitle, item.Year, item.MetadataSource, item.ExternalID,
	))
	if item.MediaType == "tv" {
		if season <= 0 {
			season = 1
		}
		segments = append(segments, fmt.Sprintf("Season %02d", season))
	}
	return "/" + strings.Join(segments, "/")
}

func (s *Service) enabledConnectedAccounts(ctx context.Context) ([]store.CloudAccount, error) {
	clientIDs, err := s.enabledCloudClientIDs(ctx)
	if err != nil {
		return nil, err
	}
	if len(clientIDs) == 0 {
		return []store.CloudAccount{}, nil
	}
	var accounts []store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).
		Where("status = ? AND cloud_client_id IN ?", "connected", clientIDs).
		Order("id asc").
		Find(&accounts).Error; err != nil {
		return nil, err
	}
	return accounts, nil
}

func (s *Service) maintenancePlanForItem(ctx context.Context, item store.MediaItem, settings *Settings) (maintenancePlan, error) {
	accounts, err := s.enabledConnectedAccounts(ctx)
	if err != nil {
		return maintenancePlan{}, err
	}
	plan := maintenancePlan{
		Accounts:    accounts,
		Directories: map[int64][]string{},
	}
	if len(accounts) == 0 {
		return plan, nil
	}
	enabled := make(map[int64]bool, len(accounts))
	for _, account := range accounts {
		enabled[account.ID] = true
	}
	seasons := []int{}
	if item.MediaType == "tv" {
		seasonSet := map[int]bool{}
		var episodes []store.Episode
		if err := s.Store.DB.WithContext(ctx).
			Where("metadata_source = ? AND external_id = ?", item.MetadataSource, item.ExternalID).
			Find(&episodes).Error; err != nil {
			return maintenancePlan{}, err
		}
		for _, episode := range episodes {
			if episode.SeasonNumber > 0 {
				seasonSet[episode.SeasonNumber] = true
			}
		}
		var subscriptions []store.Subscription
		if err := s.Store.DB.WithContext(ctx).
			Where(
				"metadata_source = ? AND media_type = ? AND external_id = ? AND status IN ?",
				item.MetadataSource, item.MediaType, item.ExternalID, []string{"active", "completed"},
			).
			Find(&subscriptions).Error; err != nil {
			return maintenancePlan{}, err
		}
		for _, subscription := range subscriptions {
			if subscription.SeasonNumber > 0 {
				seasonSet[subscription.SeasonNumber] = true
			}
		}
		var files []store.CloudFile
		if err := s.Store.DB.WithContext(ctx).Where("media_item_id = ?", item.ID).Find(&files).Error; err != nil {
			return maintenancePlan{}, err
		}
		for _, file := range files {
			if file.SeasonNumber > 0 {
				seasonSet[file.SeasonNumber] = true
			}
		}
		for season := range seasonSet {
			seasons = append(seasons, season)
		}
		sort.Ints(seasons)
		if len(seasons) == 0 {
			seasons = []int{1}
		}
	}
	targets := []string{}
	if item.MediaType == "tv" {
		for _, season := range seasons {
			targets = append(targets, workDirectoryForItem(settings, item, season))
		}
	} else {
		targets = append(targets, workDirectoryForItem(settings, item, 0))
	}
	for _, account := range accounts {
		seen := map[string]bool{}
		dirs := make([]string, 0, len(targets))
		for _, directory := range targets {
			key := normalizeCloudDirectory(directory)
			if key != "" && !seen[key] {
				seen[key] = true
				dirs = append(dirs, directory)
			}
		}
		plan.Directories[account.ID] = dirs
	}
	var files []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).Where("media_item_id = ?", item.ID).Find(&files).Error; err != nil {
		return maintenancePlan{}, err
	}
	for _, file := range files {
		if !enabled[file.CloudAccountID] {
			continue
		}
		directory := pathDir(strings.ReplaceAll(file.RemotePath, "\\", "/"))
		key := normalizeCloudDirectory(directory)
		if key == "" {
			continue
		}
		exists := false
		for _, existing := range plan.Directories[file.CloudAccountID] {
			if normalizeCloudDirectory(existing) == key {
				exists = true
				break
			}
		}
		if !exists {
			plan.Directories[file.CloudAccountID] = append(plan.Directories[file.CloudAccountID], directory)
		}
	}
	for accountID := range plan.Directories {
		sort.SliceStable(plan.Directories[accountID], func(left, right int) bool {
			return plan.Directories[accountID][left] < plan.Directories[accountID][right]
		})
	}
	return plan, nil
}

func (s *Service) collectMaintenanceListings(ctx context.Context, plan maintenancePlan) []maintenanceListing {
	listings := make([]maintenanceListing, 0)
	if s.CloudList == nil {
		for _, account := range plan.Accounts {
			listings = append(listings, maintenanceListing{
				AccountID: account.ID,
				Err:       NewError("MEDIA_UNSUPPORTED", "当前网盘客户端不支持浏览目录。"),
			})
		}
		return listings
	}
	for _, account := range plan.Accounts {
		capabilities := s.CloudFileCapabilities(ctx, account.CloudClientID)
		if !capabilities.Browse {
			reason := importReasonOr(capabilities.BrowseReason, "当前网盘客户端不支持浏览目录。")
			listings = append(listings, maintenanceListing{
				AccountID: account.ID,
				Err:       NewError("MEDIA_UNSUPPORTED", reason),
			})
			continue
		}
		for _, directory := range plan.Directories[account.ID] {
			if err := ctx.Err(); err != nil {
				listings = append(listings, maintenanceListing{
					AccountID: account.ID, Directory: directory, Err: err,
				})
				return listings
			}
			_, entries, exists, err := s.listCloudFolder(ctx, account.ID, directory)
			listing := maintenanceListing{
				AccountID: account.ID, Directory: directory, Exists: exists, Err: err,
			}
			if err == nil && exists {
				listing.Entries = entries
				for _, entry := range entries {
					if entry.IsDir || strings.TrimSpace(entry.ID) == "" || strings.TrimSpace(entry.Name) == "" {
						continue
					}
					listing.Files = append(listing.Files, maintenanceCloudFile{
						Account: account, Entry: entry, Directory: directory,
						Path: joinPath(directory, entry.Name),
					})
				}
			}
			listings = append(listings, listing)
		}
	}
	return listings
}

func (s *Service) listCloudFolder(ctx context.Context, accountID int64, folderPath string) (string, []CloudEntry, bool, error) {
	release, err := s.acquireAccountOperation(ctx, accountID)
	if err != nil {
		return "", nil, false, err
	}
	defer release()
	return s.resolveCloudFolder(ctx, accountID, folderPath)
}

func (s *Service) acquireAccountOperation(ctx context.Context, accountID int64) (func(), error) {
	s.accountLocksMu.Lock()
	if s.accountLocks == nil {
		s.accountLocks = map[int64]chan struct{}{}
	}
	lock := s.accountLocks[accountID]
	if lock == nil {
		lock = make(chan struct{}, 1)
		s.accountLocks[accountID] = lock
	}
	s.accountLocksMu.Unlock()
	select {
	case lock <- struct{}{}:
		return func() { <-lock }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func normalizeCloudDirectory(value string) string {
	value = strings.ReplaceAll(strings.TrimSpace(value), "\\", "/")
	value = strings.TrimRight(value, "/")
	if value == "" {
		return "/"
	}
	if !strings.HasPrefix(value, "/") {
		return "/" + value
	}
	return value
}

func maintenanceDirectoryMatches(filePath, directory string) bool {
	return normalizeCloudDirectory(pathDir(strings.ReplaceAll(filePath, "\\", "/"))) ==
		normalizeCloudDirectory(directory)
}

func maintenanceFileKey(accountID int64, remoteFileID string) string {
	return strconv.FormatInt(accountID, 10) + "\x00" + remoteFileID
}

func maintenanceListingSummary(listings []maintenanceListing) (accountsScanned, foldersScanned, missingFolders, failed, succeededScopes int) {
	accountSet := map[int64]bool{}
	for _, listing := range listings {
		if listing.Err != nil {
			failed++
			continue
		}
		succeededScopes++
		accountSet[listing.AccountID] = true
		if !listing.Exists {
			missingFolders++
			continue
		}
		foldersScanned++
	}
	return len(accountSet), foldersScanned, missingFolders, failed, succeededScopes
}

func (s *Service) scanItem(ctx context.Context, item store.MediaItem) (map[string]any, error) {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	plan, err := s.maintenancePlanForItem(ctx, item, settings)
	if err != nil {
		return nil, err
	}
	if len(plan.Accounts) == 0 {
		return map[string]any{
			"accountsScanned": 0, "foldersScanned": 0, "missingFolders": 0,
			"filesFound": 0, "filesAdded": 0, "presentFiles": 0, "coverageUpdated": 0,
			"failed": 1, "ok": false, "succeededScopes": 0,
		}, nil
	}
	listings := s.collectMaintenanceListings(ctx, plan)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	knownEpisodes, err := maintenanceKnownEpisodes(ctx, s, item)
	if err != nil {
		return nil, err
	}
	discovered := map[string]maintenanceCloudFile{}
	for _, listing := range listings {
		if listing.Err != nil || !listing.Exists {
			continue
		}
		for _, file := range listing.Files {
			if !IsVideoFile(file.Entry.Name) {
				continue
			}
			season, episode, ok := classifyMaintenanceVideo(item, file, knownEpisodes)
			if !ok {
				continue
			}
			discovered[maintenanceFileKey(file.Account.ID, file.Entry.ID)] = maintenanceCloudFile{
				Account: file.Account, Entry: file.Entry, Directory: file.Directory,
				Path: file.Path,
			}
			_ = season
			_ = episode
		}
	}
	now := time.Now().UTC()
	added := 0
	fileIDs := make([]int64, 0, len(discovered))
	keys := make([]string, 0, len(discovered))
	for key := range discovered {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		file := discovered[key]
		season, episode, ok := classifyMaintenanceVideo(item, file, knownEpisodes)
		if !ok {
			continue
		}
		row, created, err := s.upsertMaintenanceCloudFile(ctx, item, file.Account.ID, file.Entry, file.Path, season, episode, false, now)
		if err != nil {
			return nil, err
		}
		if created {
			added++
		}
		fileIDs = append(fileIDs, row.ID)
	}
	coverageUpdated, err := s.recomputeItemCoverage(ctx, item, settings)
	if err != nil {
		return nil, err
	}
	if len(fileIDs) > 0 {
		if _, err := s.GenerateStrmForFiles(ctx, fileIDs); err != nil {
			return nil, err
		}
	}
	if len(discovered) > 0 {
		if err := s.Store.DB.WithContext(ctx).Model(&store.MediaItem{}).
			Where("id = ?", item.ID).
			Updates(map[string]any{"status": "available", "updated_at": time.Now().UTC()}).Error; err != nil {
			return nil, err
		}
	}
	accountsScanned, foldersScanned, missingFolders, failed, succeededScopes := maintenanceListingSummary(listings)
	return map[string]any{
		"accountsScanned": accountsScanned, "foldersScanned": foldersScanned,
		"missingFolders": missingFolders, "filesFound": len(discovered), "filesAdded": added,
		"presentFiles": len(discovered), "coverageUpdated": coverageUpdated,
		"failed": failed, "ok": failed == 0, "succeededScopes": succeededScopes,
	}, nil
}

func maintenanceKnownEpisodes(ctx context.Context, s *Service, item store.MediaItem) (map[string]bool, error) {
	if item.MediaType != "tv" {
		return nil, nil
	}
	known := map[string]bool{}
	add := func(season, episode int) {
		if season > 0 && episode > 0 {
			known[fmt.Sprintf("%d:%d", season, episode)] = true
		}
	}
	var episodes []store.Episode
	if err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND external_id = ?", item.MetadataSource, item.ExternalID).
		Find(&episodes).Error; err != nil {
		return nil, err
	}
	for _, episode := range episodes {
		add(episode.SeasonNumber, episode.EpisodeNumber)
	}
	var coverage []store.CoverageRecord
	if err := s.Store.DB.WithContext(ctx).
		Where(
			"metadata_source = ? AND media_type = ? AND external_id = ?",
			item.MetadataSource, item.MediaType, item.ExternalID,
		).
		Find(&coverage).Error; err != nil {
		return nil, err
	}
	for _, record := range coverage {
		add(record.SeasonNumber, record.EpisodeNumber)
	}
	var files []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).Where("media_item_id = ?", item.ID).Find(&files).Error; err != nil {
		return nil, err
	}
	for _, file := range files {
		add(file.SeasonNumber, file.EpisodeNumber)
	}
	return known, nil
}

func classifyMaintenanceVideo(item store.MediaItem, file maintenanceCloudFile, known map[string]bool) (int, int, bool) {
	if item.MediaType == "movie" {
		return 0, 0, true
	}
	parsed := ParseEpisodeFromFileName(file.Entry.Name)
	if parsed == nil || parsed.EpisodeNumber <= 0 {
		return 0, 0, false
	}
	pathSeason := maintenanceSeasonFromPath(file.Directory)
	season := 0
	if parsed.SeasonNumber != nil {
		season = *parsed.SeasonNumber
	}
	if season > 0 && pathSeason > 0 && season != pathSeason {
		return 0, 0, false
	}
	if season <= 0 {
		season = pathSeason
	}
	if season <= 0 {
		season = 1
	}
	if len(known) > 0 && !known[fmt.Sprintf("%d:%d", season, parsed.EpisodeNumber)] {
		return 0, 0, false
	}
	return season, parsed.EpisodeNumber, true
}

func maintenanceSeasonFromPath(value string) int {
	parts := strings.Split(strings.ReplaceAll(value, "\\", "/"), "/")
	for index := len(parts) - 1; index >= 0; index-- {
		part := strings.TrimSpace(parts[index])
		lower := strings.ToLower(part)
		if strings.HasPrefix(lower, "season ") {
			season, err := strconv.Atoi(strings.TrimSpace(part[len("season "):]))
			if err == nil && season > 0 {
				return season
			}
		}
		if season := SingleSeasonNumber(part); season != nil && *season > 0 {
			return *season
		}
	}
	return 0
}

func (s *Service) upsertMaintenanceCloudFile(
	ctx context.Context,
	item store.MediaItem,
	accountID int64,
	entry CloudEntry,
	path string,
	season, episode int,
	forcePending bool,
	now time.Time,
) (store.CloudFile, bool, error) {
	var file store.CloudFile
	err := s.Store.DB.WithContext(ctx).
		Where("cloud_account_id = ? AND remote_file_id = ?", accountID, entry.ID).
		First(&file).Error
	created := errors.Is(err, gorm.ErrRecordNotFound)
	if err != nil && !created {
		return file, false, err
	}
	size := entry.Size
	if created {
		file = store.CloudFile{
			CloudAccountID: accountID, RemoteFileID: entry.ID, RemotePath: path,
			MediaItemID: item.ID, SeasonNumber: season, EpisodeNumber: episode,
			State: "present", StrmState: "pending", CreatedAt: now, UpdatedAt: now,
		}
		if size > 0 {
			file.Size = &size
		}
		if err := s.Store.DB.WithContext(ctx).Create(&file).Error; err != nil {
			return file, false, err
		}
		return file, true, nil
	}
	updates := map[string]any{
		"remote_path": path, "media_item_id": item.ID, "season_number": season,
		"episode_number": episode, "state": "present", "updated_at": now,
	}
	if size > 0 {
		updates["size"] = size
		file.Size = &size
	}
	if forcePending || file.RemotePath != path {
		updates["strm_state"] = "pending"
	}
	if err := s.Store.DB.WithContext(ctx).Model(&file).Updates(updates).Error; err != nil {
		return file, false, err
	}
	file.RemotePath = path
	file.MediaItemID = item.ID
	file.SeasonNumber = season
	file.EpisodeNumber = episode
	file.State = "present"
	if forcePending || file.StrmState == "" {
		file.StrmState = "pending"
	}
	file.UpdatedAt = now
	return file, false, nil
}

func (s *Service) cleanupItem(ctx context.Context, item store.MediaItem) (map[string]any, error) {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	plan, err := s.maintenancePlanForItem(ctx, item, settings)
	if err != nil {
		return nil, err
	}
	if len(plan.Accounts) == 0 {
		return map[string]any{
			"accountsScanned": 0, "foldersScanned": 0, "missingFolders": 0,
			"removedFiles": 0, "coverageRemoved": 0, "failed": 1, "ok": false,
			"succeededScopes": 0,
		}, nil
	}
	listings := s.collectMaintenanceListings(ctx, plan)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var stored []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).Where("media_item_id = ?", item.ID).Find(&stored).Error; err != nil {
		return nil, err
	}
	removedFiles := 0
	coverageRemoved := 0
	for _, listing := range listings {
		if listing.Err != nil {
			continue
		}
		observed := map[string]bool{}
		if listing.Exists {
			for _, entry := range listing.Entries {
				if !entry.IsDir && strings.TrimSpace(entry.ID) != "" {
					observed[entry.ID] = true
				}
			}
		}
		for index := range stored {
			file := &stored[index]
			if file.CloudAccountID != listing.AccountID ||
				!maintenanceDirectoryMatches(file.RemotePath, listing.Directory) {
				continue
			}
			if observed[file.RemoteFileID] {
				continue
			}
			removed, coverage, err := s.deleteMaintenanceFileRecord(ctx, *file)
			if err != nil {
				return nil, err
			}
			if removed {
				removedFiles++
			}
			coverageRemoved += coverage
		}
	}
	if _, err := s.recomputeItemCoverage(ctx, item, settings); err != nil {
		return nil, err
	}
	accountsScanned, foldersScanned, missingFolders, failed, succeededScopes := maintenanceListingSummary(listings)
	return map[string]any{
		"accountsScanned": accountsScanned, "foldersScanned": foldersScanned,
		"missingFolders": missingFolders, "removedFiles": removedFiles,
		"coverageRemoved": coverageRemoved, "failed": failed, "ok": failed == 0,
		"succeededScopes": succeededScopes,
	}, nil
}

func (s *Service) deleteMaintenanceFileRecord(ctx context.Context, file store.CloudFile) (bool, int, error) {
	removeLocalStrm(file)
	coverageRemoved := int64(0)
	removed := false
	err := s.Store.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Where("cloud_file_id = ?", file.ID).Delete(&store.CoverageRecord{})
		if result.Error != nil {
			return result.Error
		}
		coverageRemoved = result.RowsAffected
		result = tx.Delete(&store.CloudFile{}, file.ID)
		if result.Error != nil {
			return result.Error
		}
		removed = result.RowsAffected > 0
		return nil
	})
	return removed, int(coverageRemoved), err
}

func removeLocalStrm(file store.CloudFile) {
	if file.StrmPath != nil && strings.TrimSpace(*file.StrmPath) != "" {
		_ = os.Remove(*file.StrmPath)
	}
}

func (s *Service) recomputeItemCoverage(ctx context.Context, item store.MediaItem, settings *Settings) (int, error) {
	var files []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).
		Where("media_item_id = ? AND state = ?", item.ID, "present").
		Order("id asc").
		Find(&files).Error; err != nil {
		return 0, err
	}
	accounts := map[int64]store.CloudAccount{}
	accountIDs := make([]int64, 0)
	for _, file := range files {
		if _, exists := accounts[file.CloudAccountID]; exists {
			continue
		}
		accountIDs = append(accountIDs, file.CloudAccountID)
	}
	if len(accountIDs) > 0 {
		var rows []store.CloudAccount
		if err := s.Store.DB.WithContext(ctx).Where("id IN ?", accountIDs).Find(&rows).Error; err != nil {
			return 0, err
		}
		for _, row := range rows {
			accounts[row.ID] = row
		}
	}
	var subscriptions []store.Subscription
	if err := s.Store.DB.WithContext(ctx).
		Where(
			"metadata_source = ? AND media_type = ? AND external_id = ? AND status IN ?",
			item.MetadataSource, item.MediaType, item.ExternalID, []string{"active", "completed"},
		).
		Find(&subscriptions).Error; err != nil {
		return 0, err
	}
	clientOrder, accountOrder := s.driveOrderLists(ctx)
	clientRanks := make(map[string]int, len(clientOrder))
	for index, id := range clientOrder {
		if _, exists := clientRanks[id]; !exists {
			clientRanks[id] = index
		}
	}
	accountRanks := make(map[string]int, len(accountOrder))
	for index, id := range accountOrder {
		if _, exists := accountRanks[id]; !exists {
			accountRanks[id] = index
		}
	}
	groups := map[string][]store.CloudFile{}
	for _, file := range files {
		if item.MediaType == "tv" && (file.SeasonNumber <= 0 || file.EpisodeNumber <= 0) {
			continue
		}
		key := fmt.Sprintf("%d:%d", file.SeasonNumber, file.EpisodeNumber)
		groups[key] = append(groups[key], file)
	}
	now := time.Now().UTC()
	changed := 0
	kept := map[string]bool{}
	for key, candidates := range groups {
		if len(candidates) == 0 {
			continue
		}
		season, _ := strconv.Atoi(strings.SplitN(key, ":", 2)[0])
		targets := maintenanceTargetAccounts(subscriptions, season)
		best := candidates[0]
		for _, candidate := range candidates[1:] {
			if maintenanceFileBetter(
				candidate, best, settings.SourcePreferences, targets, accounts,
				clientRanks, accountRanks, len(clientOrder),
			) {
				best = candidate
			}
		}
		kept[key] = true
		var existing store.CoverageRecord
		err := s.Store.DB.WithContext(ctx).
			Where(
				"metadata_source = ? AND media_type = ? AND external_id = ? AND season_number = ? AND episode_number = ?",
				item.MetadataSource, item.MediaType, item.ExternalID, best.SeasonNumber, best.EpisodeNumber,
			).
			First(&existing).Error
		switch {
		case err == nil:
			updates := map[string]any{
				"media_item_id": item.ID, "cloud_account_id": best.CloudAccountID,
				"cloud_file_id": best.ID, "state": "present", "verified_at": now, "updated_at": now,
			}
			if existing.MediaItemID == nil || *existing.MediaItemID != item.ID ||
				existing.CloudAccountID != best.CloudAccountID || existing.CloudFileID != best.ID ||
				existing.State != "present" {
				changed++
			}
			if err := s.Store.DB.WithContext(ctx).Model(&existing).Updates(updates).Error; err != nil {
				return 0, err
			}
		case errors.Is(err, gorm.ErrRecordNotFound):
			record := store.CoverageRecord{
				MetadataSource: item.MetadataSource, MediaType: item.MediaType, ExternalID: item.ExternalID,
				MediaItemID: &item.ID, SeasonNumber: best.SeasonNumber, EpisodeNumber: best.EpisodeNumber,
				CloudAccountID: best.CloudAccountID, CloudFileID: best.ID, State: "present",
				VerifiedAt: now, CreatedAt: now, UpdatedAt: now,
			}
			if err := s.Store.DB.WithContext(ctx).Create(&record).Error; err != nil {
				return 0, err
			}
			changed++
		default:
			return 0, err
		}
	}
	var coverage []store.CoverageRecord
	if err := s.Store.DB.WithContext(ctx).
		Where(
			"metadata_source = ? AND media_type = ? AND external_id = ?",
			item.MetadataSource, item.MediaType, item.ExternalID,
		).
		Find(&coverage).Error; err != nil {
		return 0, err
	}
	for _, record := range coverage {
		key := fmt.Sprintf("%d:%d", record.SeasonNumber, record.EpisodeNumber)
		if kept[key] {
			continue
		}
		if err := s.Store.DB.WithContext(ctx).Delete(&store.CoverageRecord{}, record.ID).Error; err != nil {
			return 0, err
		}
		changed++
	}
	return changed, nil
}

func (s *Service) driveOrderLists(ctx context.Context) ([]string, []string) {
	order := s.GlobalDriveOrder(ctx)
	clientOrder, _ := stringSlice(order["cloudClientOrder"])
	accountOrder, _ := stringSlice(order["accountOrder"])
	return clientOrder, accountOrder
}

func maintenanceTargetAccounts(subscriptions []store.Subscription, season int) map[int64]bool {
	targets := map[int64]bool{}
	for _, subscription := range subscriptions {
		if subscription.TargetCloudAccountID == nil {
			continue
		}
		if season > 0 && subscription.SeasonNumber != season {
			continue
		}
		targets[*subscription.TargetCloudAccountID] = true
	}
	return targets
}

func maintenanceSourceRank(name string, preferences []string) int {
	normalizedName := normalizeForMatch(name)
	for index, preference := range preferences {
		normalizedPreference := normalizeForMatch(preference)
		if normalizedPreference != "" && strings.Contains(normalizedName, normalizedPreference) {
			return index
		}
	}
	return len(preferences)
}

func maintenanceFileBetter(
	candidate, current store.CloudFile,
	preferences []string,
	targetAccounts map[int64]bool,
	accounts map[int64]store.CloudAccount,
	clientRanks map[string]int,
	accountRanks map[string]int,
	orderedClients int,
) bool {
	candidateName := pathBase(strings.ReplaceAll(candidate.RemotePath, "\\", "/"))
	currentName := pathBase(strings.ReplaceAll(current.RemotePath, "\\", "/"))
	candidateRank := maintenanceSourceRank(candidateName, preferences)
	currentRank := maintenanceSourceRank(currentName, preferences)
	if candidateRank != currentRank {
		return candidateRank < currentRank
	}
	candidateTarget := targetAccounts[candidate.CloudAccountID]
	currentTarget := targetAccounts[current.CloudAccountID]
	if candidateTarget != currentTarget {
		return candidateTarget
	}
	candidateClient := cloudClientOrderRank(accounts[candidate.CloudAccountID].CloudClientID, clientRanks, orderedClients)
	currentClient := cloudClientOrderRank(accounts[current.CloudAccountID].CloudClientID, clientRanks, orderedClients)
	if candidateClient != currentClient {
		return candidateClient < currentClient
	}
	candidateAccount, candidateOrdered := accountRanks[strconv.FormatInt(candidate.CloudAccountID, 10)]
	currentAccount, currentOrdered := accountRanks[strconv.FormatInt(current.CloudAccountID, 10)]
	if candidateOrdered != currentOrdered {
		return candidateOrdered
	}
	if candidateOrdered && candidateAccount != currentAccount {
		return candidateAccount < currentAccount
	}
	if candidate.CloudAccountID != current.CloudAccountID {
		return candidate.CloudAccountID < current.CloudAccountID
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
	candidateLower := strings.ToLower(candidateName)
	currentLower := strings.ToLower(currentName)
	if candidateLower != currentLower {
		return candidateLower < currentLower
	}
	if candidateName != currentName {
		return candidateName < currentName
	}
	if candidate.RemoteFileID != current.RemoteFileID {
		return candidate.RemoteFileID < current.RemoteFileID
	}
	return candidate.ID < current.ID
}

type maintenanceDeletion struct {
	File       maintenanceCloudFile
	IsSubtitle bool
}

func (s *Service) dedupeItem(ctx context.Context, item store.MediaItem) (map[string]any, error) {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	plan, err := s.maintenancePlanForItem(ctx, item, settings)
	if err != nil {
		return nil, err
	}
	if len(plan.Accounts) == 0 {
		return map[string]any{
			"accountsScanned": 0, "foldersScanned": 0, "missingFolders": 0,
			"groupsScanned": 0, "duplicateGroups": 0, "deletedVideos": 0,
			"deletedSubtitles": 0, "freedBytes": int64(0), "registeredFiles": 0,
			"coverageUpdated": 0, "failed": 1, "ok": false, "succeededScopes": 0,
		}, nil
	}
	listings := s.collectMaintenanceListings(ctx, plan)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	accountsScanned, foldersScanned, missingFolders, failed, succeededScopes := maintenanceListingSummary(listings)
	if failed > 0 {
		return map[string]any{
			"accountsScanned": accountsScanned, "foldersScanned": foldersScanned,
			"missingFolders": missingFolders, "groupsScanned": 0, "duplicateGroups": 0,
			"deletedVideos": 0, "deletedSubtitles": 0, "freedBytes": int64(0),
			"registeredFiles": 0, "coverageUpdated": 0, "failed": failed, "ok": false,
			"succeededScopes": succeededScopes,
		}, nil
	}
	knownEpisodes, err := maintenanceKnownEpisodes(ctx, s, item)
	if err != nil {
		return nil, err
	}
	groups := map[string][]maintenanceCloudFile{}
	subtitlesByDirectory := map[string][]maintenanceCloudFile{}
	for _, listing := range listings {
		if listing.Err != nil || !listing.Exists {
			continue
		}
		for _, file := range listing.Files {
			switch {
			case IsVideoFile(file.Entry.Name):
				if maintenanceIsExtraVideo(file.Entry.Name) {
					continue
				}
				season, episode, ok := classifyMaintenanceVideo(item, file, knownEpisodes)
				if !ok {
					continue
				}
				key := fmt.Sprintf("%d:%d", season, episode)
				groups[key] = append(groups[key], file)
			case IsSubtitleFile(file.Entry.Name):
				directoryKey := strconv.FormatInt(file.Account.ID, 10) + "\x00" +
					normalizeCloudDirectory(file.Directory)
				subtitlesByDirectory[directoryKey] = append(subtitlesByDirectory[directoryKey], file)
			}
		}
	}
	var subscriptions []store.Subscription
	if err := s.Store.DB.WithContext(ctx).
		Where(
			"metadata_source = ? AND media_type = ? AND external_id = ? AND status IN ?",
			item.MetadataSource, item.MediaType, item.ExternalID, []string{"active", "completed"},
		).
		Find(&subscriptions).Error; err != nil {
		return nil, err
	}
	accountMap := map[int64]store.CloudAccount{}
	for _, account := range plan.Accounts {
		accountMap[account.ID] = account
	}
	clientOrder, accountOrder := s.driveOrderLists(ctx)
	clientRanks := make(map[string]int, len(clientOrder))
	for index, id := range clientOrder {
		if _, exists := clientRanks[id]; !exists {
			clientRanks[id] = index
		}
	}
	accountRanks := make(map[string]int, len(accountOrder))
	for index, id := range accountOrder {
		if _, exists := accountRanks[id]; !exists {
			accountRanks[id] = index
		}
	}
	var existingFiles []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).Where("media_item_id = ?", item.ID).Find(&existingFiles).Error; err != nil {
		return nil, err
	}
	existingByKey := map[string]store.CloudFile{}
	for _, file := range existingFiles {
		existingByKey[maintenanceFileKey(file.CloudAccountID, file.RemoteFileID)] = file
	}
	now := time.Now().UTC()
	duplicateGroups := 0
	registeredFiles := 0
	claimedSubtitles := map[string]bool{}
	deletionsByAccount := map[int64][]maintenanceDeletion{}
	groupKeys := make([]string, 0, len(groups))
	for key := range groups {
		groupKeys = append(groupKeys, key)
	}
	sort.Strings(groupKeys)
	for _, key := range groupKeys {
		candidates := groups[key]
		if len(candidates) == 0 {
			continue
		}
		season, _ := strconv.Atoi(strings.SplitN(key, ":", 2)[0])
		targets := maintenanceTargetAccounts(subscriptions, season)
		sort.SliceStable(candidates, func(left, right int) bool {
			return maintenanceRemoteFileBetter(
				candidates[left], candidates[right], settings.SourcePreferences, targets,
				accountMap, clientRanks, accountRanks, len(clientOrder),
			)
		})
		kept := candidates[0]
		keptSeason, keptEpisode, _ := classifyMaintenanceVideo(item, kept, knownEpisodes)
		if _, created, err := s.upsertMaintenanceCloudFile(
			ctx, item, kept.Account.ID, kept.Entry, kept.Path, keptSeason, keptEpisode, false, now,
		); err != nil {
			return nil, err
		} else if created {
			registeredFiles++
		}
		directoryKey := strconv.FormatInt(kept.Account.ID, 10) + "\x00" + normalizeCloudDirectory(kept.Directory)
		keptSubtitles := matchedMaintenanceSubtitles(
			kept, subtitlesByDirectory[directoryKey], settings.SubtitleLanguages, item.MediaType == "movie",
		)
		sort.SliceStable(keptSubtitles, func(left, right int) bool {
			leftName := strings.ToLower(keptSubtitles[left].Entry.Name)
			rightName := strings.ToLower(keptSubtitles[right].Entry.Name)
			if leftName != rightName {
				return leftName < rightName
			}
			return keptSubtitles[left].Entry.ID < keptSubtitles[right].Entry.ID
		})
		keptLanguages := map[string]bool{}
		hasDuplicate := len(candidates) > 1
		for _, subtitle := range keptSubtitles {
			claimedSubtitles[maintenanceFileKey(subtitle.Account.ID, subtitle.Entry.ID)] = true
			language := DetectSubtitleLanguage(subtitle.Entry.Name)
			if language == "" {
				language = "und"
			}
			if keptLanguages[language] {
				hasDuplicate = true
				deletionsByAccount[subtitle.Account.ID] = append(
					deletionsByAccount[subtitle.Account.ID],
					maintenanceDeletion{File: subtitle, IsSubtitle: true},
				)
				continue
			}
			keptLanguages[language] = true
		}
		for _, duplicate := range candidates[1:] {
			duplicateDirectoryKey := strconv.FormatInt(duplicate.Account.ID, 10) + "\x00" +
				normalizeCloudDirectory(duplicate.Directory)
			deletionsByAccount[duplicate.Account.ID] = append(
				deletionsByAccount[duplicate.Account.ID],
				maintenanceDeletion{File: duplicate, IsSubtitle: false},
			)
			for _, subtitle := range matchedMaintenanceSubtitles(
				duplicate, subtitlesByDirectory[duplicateDirectoryKey], settings.SubtitleLanguages, item.MediaType == "movie",
			) {
				subtitleKey := maintenanceFileKey(subtitle.Account.ID, subtitle.Entry.ID)
				if claimedSubtitles[subtitleKey] {
					continue
				}
				claimedSubtitles[subtitleKey] = true
				deletionsByAccount[subtitle.Account.ID] = append(
					deletionsByAccount[subtitle.Account.ID],
					maintenanceDeletion{File: subtitle, IsSubtitle: true},
				)
			}
		}
		if hasDuplicate {
			duplicateGroups++
		}
	}
	accountIDs := make([]int64, 0, len(deletionsByAccount))
	for accountID := range deletionsByAccount {
		accountIDs = append(accountIDs, accountID)
	}
	sort.Slice(accountIDs, func(left, right int) bool { return accountIDs[left] < accountIDs[right] })
	deletedVideos := 0
	deletedSubtitles := 0
	var freedBytes int64
	deleteFailures := 0
	deleteSuccesses := 0
	for _, accountID := range accountIDs {
		deletions := deletionsByAccount[accountID]
		entries := make([]CloudEntry, 0, len(deletions))
		for _, deletion := range deletions {
			entries = append(entries, deletion.File.Entry)
		}
		if err := s.deleteCloudFiles(ctx, accountID, entries); err != nil {
			deleteFailures++
			continue
		}
		deleteSuccesses++
		for _, deletion := range deletions {
			if deletion.IsSubtitle {
				deletedSubtitles++
			} else {
				deletedVideos++
			}
			if deletion.File.Entry.Size > 0 {
				freedBytes += deletion.File.Entry.Size
			}
			key := maintenanceFileKey(accountID, deletion.File.Entry.ID)
			if file, exists := existingByKey[key]; exists {
				if _, _, err := s.deleteMaintenanceFileRecord(ctx, file); err != nil {
					return nil, err
				}
			}
		}
	}
	coverageUpdated, err := s.recomputeItemCoverage(ctx, item, settings)
	if err != nil {
		return nil, err
	}
	if deleteSuccesses > 0 {
		succeededScopes = deleteSuccesses
	}
	return map[string]any{
		"accountsScanned": accountsScanned, "foldersScanned": foldersScanned,
		"missingFolders": missingFolders, "groupsScanned": len(groups),
		"duplicateGroups": duplicateGroups, "deletedVideos": deletedVideos,
		"deletedSubtitles": deletedSubtitles, "freedBytes": freedBytes,
		"registeredFiles": registeredFiles, "coverageUpdated": coverageUpdated,
		"failed": deleteFailures, "ok": deleteFailures == 0, "succeededScopes": succeededScopes,
	}, nil
}

func maintenanceRemoteFileBetter(
	candidate, current maintenanceCloudFile,
	preferences []string,
	targetAccounts map[int64]bool,
	accounts map[int64]store.CloudAccount,
	clientRanks map[string]int,
	accountRanks map[string]int,
	orderedClients int,
) bool {
	candidateSize := candidate.Entry.Size
	currentSize := current.Entry.Size
	candidateFile := store.CloudFile{
		CloudAccountID: candidate.Account.ID, RemotePath: candidate.Path,
		Size: &candidateSize, RemoteFileID: candidate.Entry.ID,
	}
	currentFile := store.CloudFile{
		CloudAccountID: current.Account.ID, RemotePath: current.Path,
		Size: &currentSize, RemoteFileID: current.Entry.ID,
	}
	return maintenanceFileBetter(
		candidateFile, currentFile, preferences, targetAccounts,
		accounts, clientRanks, accountRanks, orderedClients,
	)
}

func matchedMaintenanceSubtitles(
	video maintenanceCloudFile,
	subtitles []maintenanceCloudFile,
	languages []string,
	movie bool,
) []maintenanceCloudFile {
	if len(subtitles) == 0 {
		return nil
	}
	mediaSubtitles := make([]MediaFile, 0, len(subtitles))
	byID := map[string]maintenanceCloudFile{}
	for _, subtitle := range subtitles {
		mediaSubtitles = append(mediaSubtitles, MediaFile{
			FID: subtitle.Entry.ID, Name: subtitle.Entry.Name, Size: subtitle.Entry.Size, Path: subtitle.Path,
		})
		byID[subtitle.Entry.ID] = subtitle
	}
	matches := MatchSubtitlesForVideo(mediaSubtitles, MediaFile{
		FID: video.Entry.ID, Name: video.Entry.Name, Size: video.Entry.Size, Path: video.Path,
	}, languages)
	output := make([]maintenanceCloudFile, 0, len(matches))
	for _, match := range matches {
		if subtitle, ok := byID[match.FID]; ok {
			output = append(output, subtitle)
		}
	}
	matched := map[string]bool{}
	for _, subtitle := range output {
		matched[subtitle.Entry.ID] = true
	}
	for _, subtitle := range subtitles {
		if matched[subtitle.Entry.ID] || !SubtitleLanguageAllowed(subtitle.Entry.Name, languages) {
			continue
		}
		if maintenanceSubtitleNameMatches(video.Entry.Name, subtitle.Entry.Name) {
			output = append(output, subtitle)
		}
	}
	return output
}

func maintenanceIsExtraVideo(name string) bool {
	lower := strings.ToLower(name)
	for _, token := range []string{"预告", "花絮", "样片", "幕后"} {
		if strings.Contains(lower, token) {
			return true
		}
	}
	tokens := strings.FieldsFunc(lower, func(value rune) bool {
		return !unicode.IsLetter(value) && !unicode.IsDigit(value)
	})
	for _, token := range tokens {
		switch token {
		case "sample", "trailer", "teaser", "featurette":
			return true
		}
	}
	return false
}

func maintenanceSubtitleNameMatches(videoName, subtitleName string) bool {
	videoBase := maintenanceComparableStem(videoName)
	subtitleBase := maintenanceComparableStem(subtitleName)
	if videoBase == "" || subtitleBase == "" {
		return false
	}
	return videoBase == subtitleBase ||
		strings.HasPrefix(videoBase, subtitleBase+" ") ||
		strings.HasPrefix(subtitleBase, videoBase+" ")
}

func maintenanceComparableStem(name string) string {
	name = strings.ToLower(name)
	if index := strings.LastIndex(name, "."); index > 0 {
		name = name[:index]
	}
	ignored := map[string]bool{
		"zh": true, "cn": true, "chs": true, "cht": true, "sc": true, "tc": true,
		"hans": true, "hant": true, "en": true, "eng": true, "ja": true, "jp": true,
		"jpn": true, "ko": true, "kor": true, "简": true, "繁": true, "简体": true,
		"繁体": true, "简中": true, "繁中": true, "中文": true, "英文": true,
		"英语": true, "日文": true, "日语": true, "韩文": true, "韩语": true,
		"480p": true, "576p": true, "720p": true, "1080p": true, "2160p": true,
		"4k": true, "8k": true, "web": true, "dl": true, "webdl": true,
		"webrip": true, "bluray": true, "bdrip": true, "remux": true, "h264": true,
		"h265": true, "hevc": true, "x264": true, "x265": true, "avc": true,
		"av1": true, "aac": true, "ac3": true, "dts": true, "flac": true,
		"ddp": true, "10bit": true,
	}
	tokens := strings.FieldsFunc(name, func(value rune) bool {
		return !unicode.IsLetter(value) && !unicode.IsDigit(value)
	})
	filtered := make([]string, 0, len(tokens))
	for _, token := range tokens {
		if !ignored[token] {
			filtered = append(filtered, token)
		}
	}
	return strings.Join(filtered, " ")
}

func (s *Service) deleteCloudFiles(ctx context.Context, accountID int64, entries []CloudEntry) error {
	if len(entries) == 0 {
		return nil
	}
	if s.CloudDelete == nil {
		return NewError("MEDIA_UNSUPPORTED", "当前网盘客户端不支持删除文件。")
	}
	release, err := s.acquireAccountOperation(ctx, accountID)
	if err != nil {
		return err
	}
	defer release()
	return s.CloudDelete(ctx, accountID, entries)
}

func (s *Service) renameItem(ctx context.Context, item store.MediaItem) (map[string]any, error) {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	plan, err := s.maintenancePlanForItem(ctx, item, settings)
	if err != nil {
		return nil, err
	}
	if len(plan.Accounts) == 0 {
		return map[string]any{
			"accountsScanned": 0, "foldersScanned": 0, "missingFolders": 0,
			"renamedVideos": 0, "renamedSubtitles": 0, "failed": 1, "ok": false,
			"succeededScopes": 0,
		}, nil
	}
	listings := s.collectMaintenanceListings(ctx, plan)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	knownEpisodes, err := maintenanceKnownEpisodes(ctx, s, item)
	if err != nil {
		return nil, err
	}
	accountsScanned, foldersScanned, missingFolders, failed, _ := maintenanceListingSummary(listings)
	var stored []store.CloudFile
	if err := s.Store.DB.WithContext(ctx).Where("media_item_id = ?", item.ID).Find(&stored).Error; err != nil {
		return nil, err
	}
	storedByKey := map[string]store.CloudFile{}
	for _, file := range stored {
		storedByKey[maintenanceFileKey(file.CloudAccountID, file.RemoteFileID)] = file
	}
	now := time.Now().UTC()
	renamedVideos := 0
	renamedSubtitles := 0
	affectedFileIDs := make([]int64, 0)
	scopeOK := make([]bool, len(listings))
	for listingIndex, listing := range listings {
		if listing.Err != nil {
			continue
		}
		if !listing.Exists {
			scopeOK[listingIndex] = true
			continue
		}
		files := append([]maintenanceCloudFile{}, listing.Files...)
		sort.SliceStable(files, func(left, right int) bool {
			return strings.ToLower(files[left].Path) < strings.ToLower(files[right].Path)
		})
		videos := make([]maintenanceCloudFile, 0)
		subtitles := make([]maintenanceCloudFile, 0)
		nameSet := map[string]bool{}
		for _, file := range files {
			nameSet[strings.ToLower(file.Entry.Name)] = true
			if IsVideoFile(file.Entry.Name) {
				videos = append(videos, file)
			} else if IsSubtitleFile(file.Entry.Name) {
				subtitles = append(subtitles, file)
			}
		}
		handledSubtitles := map[string]bool{}
		scopeHadFailure := false
		scopeHadSuccess := false
		for _, video := range videos {
			originalVideo := video
			season, episode, ok := classifyMaintenanceVideo(item, video, knownEpisodes)
			if !ok {
				continue
			}
			stem := maintenanceNamingStem(settings, item, season, episode, originalVideo.Entry.Name)
			if stem == "" {
				continue
			}
			extension := FileExtension(originalVideo.Entry.Name)
			desiredVideoName := stem + extension
			finalVideoName := originalVideo.Entry.Name
			if desiredVideoName != originalVideo.Entry.Name {
				finalVideoName = uniqueMaintenanceName(desiredVideoName, nameSet, originalVideo.Entry.Name)
				if finalVideoName != originalVideo.Entry.Name {
					if err := s.renameCloudFile(ctx, video.Account.ID, video.Entry.ID, finalVideoName); err != nil {
						failed++
						scopeHadFailure = true
						continue
					}
					nameSet[strings.ToLower(originalVideo.Entry.Name)] = false
					delete(nameSet, strings.ToLower(originalVideo.Entry.Name))
					nameSet[strings.ToLower(finalVideoName)] = true
					video.Entry.Name = finalVideoName
					video.Path = joinPath(video.Directory, finalVideoName)
					renamedVideos++
					scopeHadSuccess = true
					key := maintenanceFileKey(video.Account.ID, video.Entry.ID)
					record, exists := storedByKey[key]
					updatedID, err := s.updateRenamedMaintenanceFile(
						ctx, item, video, video.Path, season, episode, record, exists, true, now,
					)
					if err != nil {
						return nil, err
					}
					if updatedID > 0 {
						affectedFileIDs = append(affectedFileIDs, updatedID)
					}
				}
			}
			for _, subtitle := range matchedMaintenanceSubtitles(
				originalVideo, subtitles, settings.SubtitleLanguages, item.MediaType == "movie",
			) {
				subtitleKey := maintenanceFileKey(subtitle.Account.ID, subtitle.Entry.ID)
				if handledSubtitles[subtitleKey] {
					continue
				}
				subtitleExtension := FileExtension(subtitle.Entry.Name)
				subtitleStem := finalVideoName
				if extension := FileExtension(finalVideoName); extension != "" {
					subtitleStem = strings.TrimSuffix(finalVideoName, extension)
				}
				desiredSubtitleName := subtitleStem + subtitleExtension
				if language := DetectSubtitleLanguage(subtitle.Entry.Name); language != "" {
					desiredSubtitleName = subtitleStem + "." + language + subtitleExtension
				}
				finalSubtitleName := uniqueMaintenanceName(
					desiredSubtitleName, nameSet, subtitle.Entry.Name,
				)
				if finalSubtitleName != subtitle.Entry.Name {
					if err := s.renameCloudFile(
						ctx, subtitle.Account.ID, subtitle.Entry.ID, finalSubtitleName,
					); err != nil {
						failed++
						scopeHadFailure = true
						continue
					}
					nameSet[strings.ToLower(subtitle.Entry.Name)] = false
					delete(nameSet, strings.ToLower(subtitle.Entry.Name))
					nameSet[strings.ToLower(finalSubtitleName)] = true
					subtitle.Entry.Name = finalSubtitleName
					subtitle.Path = joinPath(subtitle.Directory, finalSubtitleName)
					renamedSubtitles++
					scopeHadSuccess = true
					key := maintenanceFileKey(subtitle.Account.ID, subtitle.Entry.ID)
					record, exists := storedByKey[key]
					if exists {
						updatedID, err := s.updateRenamedMaintenanceFile(
							ctx, item, subtitle, subtitle.Path, 0, 0, record, true, false, now,
						)
						if err != nil {
							return nil, err
						}
						if updatedID > 0 {
							affectedFileIDs = append(affectedFileIDs, updatedID)
						}
					}
				}
				handledSubtitles[subtitleKey] = true
			}
			_ = finalVideoName
		}
		scopeOK[listingIndex] = !scopeHadFailure || scopeHadSuccess
	}
	if len(affectedFileIDs) > 0 {
		sort.Slice(affectedFileIDs, func(left, right int) bool {
			return affectedFileIDs[left] < affectedFileIDs[right]
		})
		if _, err := s.GenerateStrmForFiles(ctx, affectedFileIDs); err != nil {
			return nil, err
		}
	}
	succeededScopes := 0
	for _, ok := range scopeOK {
		if ok {
			succeededScopes++
		}
	}
	return map[string]any{
		"accountsScanned": accountsScanned, "foldersScanned": foldersScanned,
		"missingFolders": missingFolders, "renamedVideos": renamedVideos,
		"renamedSubtitles": renamedSubtitles, "failed": failed, "ok": failed == 0,
		"succeededScopes": succeededScopes,
	}, nil
}

func maintenanceNamingStem(
	settings *Settings,
	item store.MediaItem,
	season, episode int,
	sourceName string,
) string {
	parts := settings.NamingParts
	if item.MediaType == "movie" {
		parts = settings.MovieNamingParts
	}
	values := NamingValues{
		TitleZh: item.Title, Year: item.Year, EpisodePadding: settings.EpisodePadding,
		MetadataSource: item.MetadataSource, ExternalID: item.ExternalID,
	}
	if item.OriginalTitle != nil {
		values.TitleEn = *item.OriginalTitle
	}
	if item.MediaType == "tv" {
		values.SeasonNumber = &season
		values.EpisodeNumber = &episode
	}
	metadata := ParseVideoMetadata(sourceName)
	values.Resolution = metadata.Resolution
	values.Source = metadata.Source
	values.VideoCodec = metadata.VideoCodec
	values.AudioCodec = metadata.AudioCodec
	values.Edition = metadata.Edition
	return sanitizeFolderSegment(BuildNamingStem(parts, values))
}

func uniqueMaintenanceName(desired string, existing map[string]bool, current string) string {
	names := make(map[string]bool, len(existing))
	for name, present := range existing {
		if present && name != strings.ToLower(current) {
			names[name] = true
		}
	}
	return UniqueFileName(desired, names)
}

func (s *Service) renameCloudFile(ctx context.Context, accountID int64, fileID, newName string) error {
	if s.CloudRename == nil {
		return NewError("MEDIA_UNSUPPORTED", "当前网盘客户端不支持文件重命名。")
	}
	release, err := s.acquireAccountOperation(ctx, accountID)
	if err != nil {
		return err
	}
	defer release()
	return s.CloudRename(ctx, accountID, fileID, newName)
}

func (s *Service) updateRenamedMaintenanceFile(
	ctx context.Context,
	item store.MediaItem,
	file maintenanceCloudFile,
	newPath string,
	season, episode int,
	record store.CloudFile,
	exists bool,
	isVideo bool,
	now time.Time,
) (int64, error) {
	if !exists {
		if !isVideo {
			return 0, nil
		}
		row, _, err := s.upsertMaintenanceCloudFile(
			ctx, item, file.Account.ID, file.Entry, newPath, season, episode, true, now,
		)
		if err != nil {
			return 0, err
		}
		return row.ID, nil
	}
	removeLocalStrm(record)
	updates := map[string]any{
		"remote_path": newPath, "state": "present", "strm_state": "pending",
		"strm_path": nil, "strm_generated_at": nil, "updated_at": now,
	}
	if isVideo {
		updates["media_item_id"] = item.ID
		updates["season_number"] = season
		updates["episode_number"] = episode
	}
	if file.Entry.Size > 0 {
		updates["size"] = file.Entry.Size
	}
	if err := s.Store.DB.WithContext(ctx).Model(&store.CloudFile{}).
		Where("id = ?", record.ID).Updates(updates).Error; err != nil {
		return 0, err
	}
	return record.ID, nil
}
