package domain

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

type SeasonMapping struct {
	SourceSeasonNumber     int   `json:"sourceSeasonNumber"`
	CanonicalSeasonNumbers []int `json:"canonicalSeasonNumbers"`
}

type RematchOption struct {
	MetadataSource string  `json:"metadataSource"`
	ExternalID     string  `json:"externalId"`
	MediaType      string  `json:"mediaType"`
	Title          string  `json:"title"`
	Year           *int    `json:"year"`
	PosterPath     *string `json:"posterPath"`
	Overview       string  `json:"overview"`
}

func (s *Service) RematchOptions(ctx context.Context, identity Identity, query string) (map[string]any, error) {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	item, err := s.findMediaItem(ctx, identity)
	if err != nil {
		return nil, err
	}
	searchQuery := strings.TrimSpace(query)
	if searchQuery == "" {
		searchQuery = item.Title
	}
	results, err := s.SearchMetadata(ctx, "tmdb", searchQuery, 1)
	if err != nil {
		return nil, err
	}
	options := make([]RematchOption, 0, len(results))
	for _, result := range results {
		if result.MediaType != identity.MediaType {
			continue
		}
		options = append(options, RematchOption{
			MetadataSource: result.Source, ExternalID: result.ExternalID, MediaType: result.MediaType,
			Title: result.Title, Year: result.Year, PosterPath: result.PosterPath, Overview: result.Overview,
		})
	}
	var links []store.MediaExternalLink
	_ = s.Store.DB.WithContext(ctx).Where(
		"metadata_source = ? AND media_type = ? AND external_id = ?",
		identity.MetadataSource, identity.MediaType, identity.ExternalID,
	).Find(&links).Error
	return map[string]any{
		"current": map[string]any{
			"metadataSource": identity.MetadataSource, "externalId": identity.ExternalID,
			"mediaType": identity.MediaType, "title": item.Title, "year": item.Year,
		},
		"results": options, "links": links,
		"defaultMetadataSource": settings.DefaultMetadataSource,
	}, nil
}

func (s *Service) RematchIdentity(ctx context.Context, identity Identity, canonicalExternalID string, mappings []SeasonMapping, actor string) (map[string]any, error) {
	item, err := s.findMediaItem(ctx, identity)
	if err != nil {
		return nil, err
	}
	detail, err := s.MetadataDetail(ctx, "tmdb", identity.MediaType, canonicalExternalID)
	if err != nil {
		return nil, err
	}
	canonical, err := s.ensureMediaItem(ctx, Identity{
		MetadataSource: "tmdb", ExternalID: canonicalExternalID, MediaType: identity.MediaType,
	}, detail)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	var link store.MediaExternalLink
	err = s.Store.DB.WithContext(ctx).Where(
		"metadata_source = ? AND media_type = ? AND external_id = ?",
		identity.MetadataSource, identity.MediaType, identity.ExternalID,
	).First(&link).Error
	if err != nil {
		link = store.MediaExternalLink{
			MetadataSource: identity.MetadataSource, MediaType: identity.MediaType,
			ExternalID: identity.ExternalID, LinkStatus: "linked", CreatedAt: now, UpdatedAt: now,
		}
	}
	link.CanonicalMetadataSource = stringPtr("tmdb")
	link.CanonicalExternalID = &canonicalExternalID
	link.CanonicalMediaItemID = &canonical.ID
	link.LinkStatus = "linked"
	link.MatchMethod = stringPtr("manual")
	link.UpdatedAt = now
	if link.ID == 0 {
		if err := s.Store.DB.WithContext(ctx).Create(&link).Error; err != nil {
			return nil, err
		}
	} else if err := s.Store.DB.WithContext(ctx).Save(&link).Error; err != nil {
		return nil, err
	}
	if len(mappings) > 0 {
		_ = s.Store.DB.WithContext(ctx).Where("media_external_link_id = ?", link.ID).Delete(&store.MediaSeasonLink{}).Error
		for _, mapping := range mappings {
			for _, canonicalSeason := range mapping.CanonicalSeasonNumbers {
				row := store.MediaSeasonLink{
					MediaExternalLinkID: link.ID, SourceSeasonNumber: mapping.SourceSeasonNumber,
					CanonicalSeasonNumber: canonicalSeason, CreatedAt: now, UpdatedAt: now,
				}
				_ = s.Store.DB.WithContext(ctx).Create(&row).Error
			}
		}
	}
	s.writeAudit(ctx, "media_external_link", fmt.Sprintf("%d", link.ID), "rematch", actor, map[string]any{
		"from": map[string]any{"source": identity.MetadataSource, "externalId": identity.ExternalID},
		"to":   map[string]any{"source": "tmdb", "externalId": canonicalExternalID},
	})
	_ = item
	return map[string]any{
		"linked": true, "canonicalMediaItemId": canonical.ID,
		"canonicalExternalId": canonicalExternalID, "seasonMappings": len(mappings),
	}, nil
}

func (s *Service) ResolveLinkConflict(ctx context.Context, id int64, resolution map[string]any, actor string) (map[string]any, error) {
	var row store.LinkConflict
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		return nil, NewError("MEDIA_NOT_FOUND", "冲突不存在。")
	}
	now := time.Now().UTC()
	body, _ := json.Marshal(resolution)
	status := "resolved"
	if action, _ := resolution["action"].(string); action == "dismiss" {
		status = "dismissed"
	}
	if err := s.Store.DB.WithContext(ctx).Model(&row).Updates(map[string]any{
		"status": status, "resolution": string(body), "resolved_at": now, "updated_at": now,
	}).Error; err != nil {
		return nil, err
	}
	s.writeAudit(ctx, "link_conflict", fmt.Sprintf("%d", id), "resolve", actor, resolution)
	return map[string]any{"id": id, "status": status}, nil
}

func (s *Service) ListLinkConflicts(ctx context.Context, limit int) ([]store.LinkConflict, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	var rows []store.LinkConflict
	err := s.Store.DB.WithContext(ctx).Where("status = 'open'").Order("created_at desc").Limit(limit).Find(&rows).Error
	return rows, err
}
