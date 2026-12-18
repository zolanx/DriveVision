package domain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/store"
	"gorm.io/gorm"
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
	OriginalTitle  string  `json:"originalTitle"`
	Year           *int    `json:"year"`
	PosterPath     *string `json:"posterPath"`
	Overview       string  `json:"overview"`
}

type SeasonOption struct {
	SeasonNumber int     `json:"seasonNumber"`
	Title        string  `json:"title"`
	EpisodeCount int     `json:"episodeCount"`
	AirDate      *string `json:"airDate"`
}

type IdentityRef struct {
	MetadataSource string `json:"metadataSource"`
	MediaType      string `json:"mediaType"`
	ExternalID     string `json:"externalId"`
}

type MediaLinkConflictView struct {
	ID     int64          `json:"id"`
	Kind   string         `json:"kind"`
	Detail map[string]any `json:"detail"`
}

type MediaLinkStatusView struct {
	IsCanonical       bool                    `json:"isCanonical"`
	LinkStatus        string                  `json:"linkStatus"`
	CanonicalIdentity *IdentityRef            `json:"canonicalIdentity"`
	SeasonMappings    []SeasonMapping         `json:"seasonMappings"`
	Conflicts         []MediaLinkConflictView `json:"conflicts"`
}

func (s *Service) loadStoredMediaLink(ctx context.Context, identity Identity) (*store.MediaExternalLink, []SeasonMapping, error) {
	var link store.MediaExternalLink
	err := s.Store.DB.WithContext(ctx).
		Where("metadata_source = ? AND media_type = ? AND external_id = ?",
			identity.MetadataSource, identity.MediaType, identity.ExternalID).
		First(&link).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, []SeasonMapping{}, nil
		}
		return nil, nil, err
	}
	var rows []store.MediaSeasonLink
	if err := s.Store.DB.WithContext(ctx).
		Where("media_external_link_id = ?", link.ID).
		Order("source_season_number, canonical_season_number").
		Find(&rows).Error; err != nil {
		return nil, nil, err
	}
	grouped := map[int][]int{}
	for _, row := range rows {
		grouped[row.SourceSeasonNumber] = append(grouped[row.SourceSeasonNumber], row.CanonicalSeasonNumber)
	}
	sourceSeasons := make([]int, 0, len(grouped))
	for season := range grouped {
		sourceSeasons = append(sourceSeasons, season)
	}
	sort.Ints(sourceSeasons)
	mappings := make([]SeasonMapping, 0, len(sourceSeasons))
	for _, season := range sourceSeasons {
		mappings = append(mappings, SeasonMapping{
			SourceSeasonNumber:     season,
			CanonicalSeasonNumbers: grouped[season],
		})
	}
	return &link, mappings, nil
}

func (s *Service) openLinkConflicts(ctx context.Context, source Identity, canonical *IdentityRef) ([]MediaLinkConflictView, error) {
	query := `select c.id as id, c.kind as kind, c.detail as detail
		from link_conflict c
		left join media_external_link l on l.id = c.media_external_link_id
		where c.status = 'open' and (
			(l.metadata_source = ? and l.media_type = ? and l.external_id = ?)`
	args := []any{source.MetadataSource, source.MediaType, source.ExternalID}
	if canonical != nil {
		query += ` or (l.canonical_metadata_source = ? and l.media_type = ? and l.canonical_external_id = ?)`
		args = append(args, canonical.MetadataSource, canonical.MediaType, canonical.ExternalID)
	}
	query += `) order by c.created_at asc, c.id asc`
	type conflictRow struct {
		ID     int64  `gorm:"column:id"`
		Kind   string `gorm:"column:kind"`
		Detail string `gorm:"column:detail"`
	}
	var rows []conflictRow
	if err := s.Store.DB.WithContext(ctx).Raw(query, args...).Scan(&rows).Error; err != nil {
		return nil, err
	}
	views := make([]MediaLinkConflictView, 0, len(rows))
	for _, row := range rows {
		detail := map[string]any{}
		if strings.TrimSpace(row.Detail) != "" {
			_ = json.Unmarshal([]byte(row.Detail), &detail)
		}
		views = append(views, MediaLinkConflictView{ID: row.ID, Kind: row.Kind, Detail: detail})
	}
	return views, nil
}

func (s *Service) MediaLinkStatus(ctx context.Context, identity Identity) (MediaLinkStatusView, error) {
	identity, err := s.ResolveIdentity(identity)
	if err != nil {
		return MediaLinkStatusView{}, err
	}
	link, mappings, err := s.loadStoredMediaLink(ctx, identity)
	if err != nil {
		return MediaLinkStatusView{}, err
	}
	linkStatus := "unlinked"
	var canonical *IdentityRef
	if link != nil {
		switch link.LinkStatus {
		case "linked", "conflict":
			linkStatus = link.LinkStatus
		}
	}
	if linkStatus == "linked" && link != nil && link.CanonicalExternalID != nil && strings.TrimSpace(*link.CanonicalExternalID) != "" {
		source := "tmdb"
		if link.CanonicalMetadataSource != nil && strings.TrimSpace(*link.CanonicalMetadataSource) != "" {
			source = strings.TrimSpace(*link.CanonicalMetadataSource)
		}
		canonical = &IdentityRef{
			MetadataSource: source,
			MediaType:      identity.MediaType,
			ExternalID:     strings.TrimSpace(*link.CanonicalExternalID),
		}
	}
	conflicts, err := s.openLinkConflicts(ctx, identity, canonical)
	if err != nil {
		return MediaLinkStatusView{}, err
	}
	return MediaLinkStatusView{
		IsCanonical:       identity.MetadataSource == "tmdb",
		LinkStatus:        linkStatus,
		CanonicalIdentity: canonical,
		SeasonMappings:    mappings,
		Conflicts:         conflicts,
	}, nil
}

func (s *Service) RematchOptions(ctx context.Context, identity Identity, query string) (map[string]any, error) {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return nil, err
	}
	detail, err := s.MetadataDetail(ctx, identity.MetadataSource, identity.MediaType, identity.ExternalID)
	if err != nil {
		return nil, err
	}
	searchQuery := strings.TrimSpace(query)
	if searchQuery == "" {
		searchQuery = stripSeasonQualifier(detail.Title)
		if searchQuery == "" {
			searchQuery = stripSeasonQualifier(detail.OriginalTitle)
		}
		if searchQuery == "" {
			searchQuery = strings.TrimSpace(detail.Title)
		}
	}
	results, err := s.SearchMetadata(ctx, "tmdb", searchQuery, 1)
	if err != nil {
		return nil, err
	}
	candidates := make([]RematchOption, 0, len(results))
	for _, result := range results {
		if result.MediaType != identity.MediaType {
			continue
		}
		candidates = append(candidates, RematchOption{
			MetadataSource: result.Source, ExternalID: result.ExternalID, MediaType: result.MediaType,
			Title: result.Title, OriginalTitle: result.OriginalTitle, Year: result.Year,
			PosterPath: result.PosterPath, Overview: result.Overview,
		})
	}
	status, err := s.MediaLinkStatus(ctx, identity)
	if err != nil {
		return nil, err
	}
	sourceSeasons := []SeasonOption{}
	if detail, detailErr := s.MetadataDetail(ctx, identity.MetadataSource, identity.MediaType, identity.ExternalID); detailErr == nil && detail != nil {
		for _, season := range detail.Seasons {
			if season.SeasonNumber <= 0 && identity.MediaType != "movie" {
				continue
			}
			sourceSeasons = append(sourceSeasons, SeasonOption{
				SeasonNumber: season.SeasonNumber,
				Title:        season.Title,
				EpisodeCount: season.EpisodeCount,
				AirDate:      season.AirDate,
			})
		}
	}
	var links []store.MediaExternalLink
	_ = s.Store.DB.WithContext(ctx).Where(
		"metadata_source = ? AND media_type = ? AND external_id = ?",
		identity.MetadataSource, identity.MediaType, identity.ExternalID,
	).Find(&links).Error
	var canonicalExternalID *string
	for _, link := range links {
		if link.CanonicalExternalID != nil && strings.TrimSpace(*link.CanonicalExternalID) != "" {
			value := strings.TrimSpace(*link.CanonicalExternalID)
			canonicalExternalID = &value
			break
		}
	}
	return map[string]any{
		"current": map[string]any{
			"metadataSource": identity.MetadataSource, "externalId": identity.ExternalID,
			"mediaType": identity.MediaType, "title": detail.Title, "year": detail.Year,
		},
		"linkStatus":            status.LinkStatus,
		"canonicalExternalId":   canonicalExternalID,
		"seasonMappings":        status.SeasonMappings,
		"sourceSeasons":         sourceSeasons,
		"candidates":            candidates,
		"results":               candidates,
		"links":                 links,
		"defaultMetadataSource": settings.DefaultMetadataSource,
	}, nil
}

func (s *Service) RematchIdentity(ctx context.Context, identity Identity, canonicalExternalID string, mappings []SeasonMapping, actor string) (map[string]any, error) {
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
	if err := s.Store.DB.WithContext(ctx).Where("media_external_link_id = ?", link.ID).Delete(&store.MediaSeasonLink{}).Error; err != nil {
		return nil, err
	}
	for _, mapping := range mappings {
		for _, canonicalSeason := range mapping.CanonicalSeasonNumbers {
			row := store.MediaSeasonLink{
				MediaExternalLinkID: link.ID, SourceSeasonNumber: mapping.SourceSeasonNumber,
				CanonicalSeasonNumber: canonicalSeason, CreatedAt: now, UpdatedAt: now,
			}
			if err := s.Store.DB.WithContext(ctx).Create(&row).Error; err != nil {
				return nil, err
			}
		}
	}
	s.writeAudit(ctx, "media_external_link", fmt.Sprintf("%d", link.ID), "rematch", actor, map[string]any{
		"from": map[string]any{"source": identity.MetadataSource, "externalId": identity.ExternalID},
		"to":   map[string]any{"source": "tmdb", "externalId": canonicalExternalID},
	})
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
