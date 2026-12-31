package domain

import (
	"context"
	"errors"
	"fmt"
	"path"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
)

func (s *Service) offlineMedia(ctx context.Context, item store.OfflineItem, file *store.OfflineFile) (*store.MediaItem, error) {
	identity, err := s.ResolveIdentity(Identity{MetadataSource: file.MetadataSource, MediaType: file.MediaType, ExternalID: file.ExternalID})
	if err != nil {
		return nil, err
	}
	if media, findErr := s.findMediaItem(ctx, identity); findErr == nil {
		return media, nil
	}
	if detail, detailErr := s.importDetail(ctx, identity.MetadataSource, identity.MediaType, identity.ExternalID); detailErr == nil && detail != nil {
		return s.ensureMediaItem(ctx, identity, detail)
	}
	if item.SubscriptionID > 0 {
		var subscription store.Subscription
		if err := s.Store.DB.WithContext(ctx).First(&subscription, item.SubscriptionID).Error; err == nil {
			return s.ensureSubscriptionMediaItem(ctx, subscription)
		}
	}
	return nil, fmt.Errorf("无法建立媒体条目：%s/%s/%s", identity.MetadataSource, identity.MediaType, identity.ExternalID)
}

func (s *Service) offlineDestination(ctx context.Context, item store.OfflineItem, settings *Settings, file *store.OfflineFile) error {
	media, err := s.offlineMedia(ctx, item, file)
	if err != nil {
		return err
	}
	file.Title = media.Title
	directory := item.TargetPath
	if directory == settings.LibraryRoot || directory == "" {
		directory = workDirectoryForItem(settings, *media, file.SeasonNumber)
	}
	name := s.importRenamedFileName(settings, store.LibraryImportItem{
		Title: media.Title, OriginalTitle: deref(media.OriginalTitle), Year: media.Year,
		FileName: file.Name, MediaType: file.MediaType, SeasonNumber: file.SeasonNumber, EpisodeNumber: file.EpisodeNumber,
	})
	if name == "" {
		name = file.Name
	}
	computed := joinPath(directory, name)
	if file.State == "staged" || file.State == "matched" || file.TargetPath == "" {
		file.TargetPath = computed
	}
	return nil
}

// A subtitle follows the selected video's actual version suffix and naming.
func offlineSubtitleDestination(files []store.OfflineFile, file *store.OfflineFile) error {
	var best *store.OfflineFile
	highest := 0
	for i := range files {
		video := &files[i]
		if video.IsSubtitle {
			continue
		}
		score := importSubtitleScore(file.Name, video.Name)
		if score > 0 && path.Dir(file.SourcePath) == path.Dir(video.SourcePath) {
			score += 10
		}
		if score > highest {
			best, highest = video, score
		}
	}
	if best == nil || best.State == "skipped" {
		file.State = "skipped"
		return nil
	}
	if !best.Registered {
		if best.State == "pending" || best.State == "matched" || best.State == "moving" || best.State == "registered" {
			file.State = "pending"
			file.ErrorMessage = "等待关联视频完成入库"
			file.UpdatedAt = time.Now().UTC()
			return nil
		}
		return errors.New("等待关联视频完成入库")
	}
	stem := strings.TrimSuffix(best.TargetPath, path.Ext(best.TargetPath))
	if language := DetectSubtitleLanguage(file.Name); language != "" {
		stem += "." + language
	}
	file.SeasonNumber, file.EpisodeNumber = best.SeasonNumber, best.EpisodeNumber
	file.MetadataSource, file.MediaType, file.ExternalID = best.MetadataSource, best.MediaType, best.ExternalID
	file.TargetPath = stem + FileExtension(file.Name)
	return nil
}

func (s *Service) registerOfflineVideo(ctx context.Context, item store.OfflineItem, settings *Settings, file *store.OfflineFile) error {
	media, err := s.offlineMedia(ctx, item, file)
	if err != nil {
		return err
	}
	targetFileID := file.TargetFileID
	if targetFileID == "" {
		targetFileID = file.FileID
	}
	err = s.Store.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		now := time.Now().UTC()
		var row store.CloudFile
		err := tx.Where("cloud_account_id = ? AND remote_file_id = ?", item.AccountID, targetFileID).First(&row).Error
		size := file.Size
		switch {
		case err == nil:
			if err := tx.Model(&row).Updates(map[string]any{
				"remote_path": file.TargetPath, "media_item_id": media.ID,
				"season_number": file.SeasonNumber, "episode_number": file.EpisodeNumber,
				"state": "present", "size": size, "updated_at": now,
			}).Error; err != nil {
				return err
			}
		case errors.Is(err, gorm.ErrRecordNotFound):
			row = store.CloudFile{
				CloudAccountID: item.AccountID, RemoteFileID: targetFileID, RemotePath: file.TargetPath,
				MediaItemID: media.ID, SeasonNumber: file.SeasonNumber, EpisodeNumber: file.EpisodeNumber,
				Size: &size, State: "present", StrmState: "pending", CreatedAt: now, UpdatedAt: now,
			}
			if err := tx.Create(&row).Error; err != nil {
				return err
			}
		default:
			return err
		}
		var versions []store.CloudFile
		if err := tx.Where("media_item_id = ? AND season_number = ? AND episode_number = ? AND state = 'present'",
			media.ID, file.SeasonNumber, file.EpisodeNumber).Order("id").Find(&versions).Error; err != nil {
			return err
		}
		best := row
		for _, version := range versions {
			if betterImportVersion(version, best, settings.SourcePreferences) {
				best = version
			}
		}
		var coverage store.CoverageRecord
		err = tx.Where("metadata_source = ? AND media_type = ? AND external_id = ? AND season_number = ? AND episode_number = ?",
			file.MetadataSource, file.MediaType, file.ExternalID, file.SeasonNumber, file.EpisodeNumber).First(&coverage).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			coverage = store.CoverageRecord{
				MetadataSource: file.MetadataSource, MediaType: file.MediaType, ExternalID: file.ExternalID,
				MediaItemID: &media.ID, SeasonNumber: file.SeasonNumber, EpisodeNumber: file.EpisodeNumber,
				CloudAccountID: best.CloudAccountID, CloudFileID: best.ID, State: "present",
				VerifiedAt: now, CreatedAt: now, UpdatedAt: now,
			}
			if err := tx.Create(&coverage).Error; err != nil {
				return err
			}
		} else if err != nil {
			return err
		} else {
			if err := tx.Model(&coverage).Updates(map[string]any{
				"media_item_id": media.ID, "cloud_account_id": best.CloudAccountID, "cloud_file_id": best.ID,
				"state": "present", "verified_at": now, "updated_at": now,
			}).Error; err != nil {
				return err
			}
		}
		file.CloudFileID, file.Registered, file.State = row.ID, true, "registered"
		file.UpdatedAt = now
		return tx.Save(file).Error
	})
	if err != nil {
		return err
	}
	if file.MediaType == "tv" && file.SeasonNumber > 0 {
		var subscription store.Subscription
		if findErr := s.Store.DB.WithContext(ctx).
			Where("metadata_source = ? AND media_type = 'tv' AND external_id = ? AND season_number = ? AND status = 'active'",
				file.MetadataSource, file.ExternalID, file.SeasonNumber).
			First(&subscription).Error; findErr == nil {
			s.completeSubscriptionIfEligible(ctx, subscription)
		}
	}
	return nil
}
