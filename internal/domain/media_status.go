package domain

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/zolanx/drivevision/internal/store"
)

type CrossSourceSubscription struct {
	ID                   int64   `json:"id"`
	MetadataSource       string  `json:"metadataSource"`
	ExternalID           string  `json:"externalId"`
	MediaType            string  `json:"mediaType"`
	SeasonNumber         int     `json:"seasonNumber"`
	SourceSeasonNumbers  []int   `json:"sourceSeasonNumbers"`
	Title                string  `json:"title"`
	Year                 *int    `json:"year"`
	Status               string  `json:"status"`
	CompletionMode       string  `json:"completionMode"`
	TargetCloudAccountID *int64  `json:"targetCloudAccountId"`
	SubscriberSource     string  `json:"subscriberSource"`
	SubscriberName       *string `json:"subscriberName"`
}

type MediaStatusView struct {
	Identity          IdentityRef               `json:"identity"`
	CanonicalIdentity *IdentityRef              `json:"canonicalIdentity"`
	LinkStatus        string                    `json:"linkStatus"`
	IsCanonical       bool                      `json:"isCanonical"`
	SeasonMappings    []SeasonMapping           `json:"seasonMappings"`
	Subscribed        bool                      `json:"subscribed"`
	SubscribedSeasons []int                     `json:"subscribedSeasons"`
	FullyIngested     bool                      `json:"fullyIngested"`
	InLibrary         bool                      `json:"inLibrary"`
	OpenConflictCount int                       `json:"openConflictCount"`
	Subscriptions     []CrossSourceSubscription `json:"subscriptions"`
	Conflicts         []MediaLinkConflictView   `json:"conflicts"`
}

func (s *Service) MediaStatus(ctx context.Context, identity Identity) (MediaStatusView, error) {
	identity, err := s.ResolveIdentity(identity)
	if err != nil {
		return MediaStatusView{}, err
	}
	linkStatus, err := s.MediaLinkStatus(ctx, identity)
	if err != nil {
		return MediaStatusView{}, err
	}
	isCanonical := identity.MetadataSource == "tmdb"
	canonical := linkStatus.CanonicalIdentity
	if isCanonical {
		canonical = &IdentityRef{
			MetadataSource: identity.MetadataSource,
			MediaType:      identity.MediaType,
			ExternalID:     identity.ExternalID,
		}
		linkStatus.LinkStatus = "linked"
	}
	linked := isCanonical || (linkStatus.LinkStatus == "linked" && canonical != nil)
	dataIdentity := identity
	if linked && canonical != nil {
		dataIdentity = Identity{
			MetadataSource: canonical.MetadataSource,
			MediaType:      canonical.MediaType,
			ExternalID:     canonical.ExternalID,
		}
	}

	var subscriptions []store.Subscription
	if err := s.Store.DB.WithContext(ctx).
		Where(
			"metadata_source = ? AND media_type = ? AND external_id = ? AND status IN ?",
			dataIdentity.MetadataSource, dataIdentity.MediaType, dataIdentity.ExternalID,
			[]string{"active", "completed"},
		).
		Order("created_at asc, id asc").
		Find(&subscriptions).Error; err != nil {
		return MediaStatusView{}, err
	}
	var episodes []store.Episode
	if identity.MediaType == "tv" {
		if err := s.Store.DB.WithContext(ctx).
			Where("metadata_source = ? AND external_id = ?", dataIdentity.MetadataSource, dataIdentity.ExternalID).
			Order("season_number, episode_number").
			Find(&episodes).Error; err != nil {
			return MediaStatusView{}, err
		}
	}
	var coverage []store.CoverageRecord
	if err := s.Store.DB.WithContext(ctx).
		Where(
			"metadata_source = ? AND media_type = ? AND external_id = ?",
			dataIdentity.MetadataSource, dataIdentity.MediaType, dataIdentity.ExternalID,
		).
		Find(&coverage).Error; err != nil {
		return MediaStatusView{}, err
	}
	var mediaItem store.MediaItem
	itemErr := s.Store.DB.WithContext(ctx).
		Where(
			"metadata_source = ? AND media_type = ? AND external_id = ?",
			dataIdentity.MetadataSource, dataIdentity.MediaType, dataIdentity.ExternalID,
		).
		First(&mediaItem).Error
	hasMediaItem := itemErr == nil
	if itemErr != nil && !store.IsNotFound(itemErr) {
		return MediaStatusView{}, itemErr
	}

	canonicalSeasons := make([]int, 0, len(subscriptions))
	for _, row := range subscriptions {
		canonicalSeasons = append(canonicalSeasons, row.SeasonNumber)
	}
	sort.Ints(canonicalSeasons)
	subscribedSeasons := canonicalSeasons
	if !isCanonical && linked {
		if identity.MediaType == "movie" {
			subscribedSeasons = filterMovieSeasons(canonicalSeasons)
		} else {
			subscribedSeasons = sourceSeasonsForCanonicalSeasons(linkStatus.SeasonMappings, canonicalSeasons)
		}
	}
	subscribed := false
	if identity.MediaType == "movie" {
		for _, season := range canonicalSeasons {
			if season == 0 {
				subscribed = true
				break
			}
		}
	} else {
		subscribed = len(subscribedSeasons) > 0
	}

	ignoredSeasons := map[int]bool{}
	sourceSubscriptions := make([]CrossSourceSubscription, 0, len(subscriptions))
	for _, row := range subscriptions {
		if row.Status == "completed" && row.CompletionMode == "manual" {
			ignoredSeasons[row.SeasonNumber] = true
		}
		sourceSeasons := []int{row.SeasonNumber}
		if !isCanonical && linked && identity.MediaType == "tv" {
			sourceSeasons = sourceSeasonsForCanonicalSeason(linkStatus.SeasonMappings, row.SeasonNumber)
			if len(sourceSeasons) == 0 {
				continue
			}
		}
		sourceSubscriptions = append(sourceSubscriptions, CrossSourceSubscription{
			ID:                   row.ID,
			MetadataSource:       row.MetadataSource,
			ExternalID:           row.ExternalID,
			MediaType:            row.MediaType,
			SeasonNumber:         row.SeasonNumber,
			SourceSeasonNumbers:  sourceSeasons,
			Title:                row.Title,
			Year:                 row.Year,
			Status:               row.Status,
			CompletionMode:       row.CompletionMode,
			TargetCloudAccountID: row.TargetCloudAccountID,
			SubscriberSource:     row.SubscriberSource,
			SubscriberName:       row.SubscriberName,
		})
	}

	covered := map[string]bool{}
	for _, row := range coverage {
		if row.State == "present" || row.State == "ingested" || row.State == "ahead" {
			covered[fmt.Sprintf("%d:%d", row.SeasonNumber, row.EpisodeNumber)] = true
		}
	}
	metadataStatus := ""
	if hasMediaItem {
		metadataStatus = mediaItem.MetadataStatus
	}
	if metadataStatus == "" {
		var cached store.MetadataCache
		err := s.Store.DB.WithContext(ctx).
			Where(
				"metadata_source = ? AND media_type = ? AND external_id = ? AND season_number IS NULL",
				dataIdentity.MetadataSource, dataIdentity.MediaType, dataIdentity.ExternalID,
			).
			Order("fetched_at desc").
			First(&cached).Error
		if err == nil {
			var detail MetadataDetail
			if json.Unmarshal([]byte(cached.Payload), &detail) == nil {
				metadataStatus = detail.Status
			}
		}
	}
	fullyIngested := false
	if identity.MediaType == "movie" {
		fullyIngested = covered["0:0"]
	} else if isSeriesFinished(metadataStatus) {
		today := todayInZone(s.Config.TimeZone)
		aired := 0
		fullyIngested = true
		for _, episode := range episodes {
			if episode.SeasonNumber <= 0 || ignoredSeasons[episode.SeasonNumber] {
				continue
			}
			if !isAired(episode.AirDate, today) {
				continue
			}
			aired++
			if !covered[fmt.Sprintf("%d:%d", episode.SeasonNumber, episode.EpisodeNumber)] {
				fullyIngested = false
				break
			}
		}
		if aired == 0 {
			fullyIngested = false
		}
	}
	inLibrary := len(coverage) > 0
	if hasMediaItem && (mediaItem.Status == "in_library" || mediaItem.Status == "available") {
		inLibrary = true
	}

	return MediaStatusView{
		Identity: IdentityRef{
			MetadataSource: identity.MetadataSource,
			MediaType:      identity.MediaType,
			ExternalID:     identity.ExternalID,
		},
		CanonicalIdentity: canonical,
		LinkStatus:        linkStatus.LinkStatus,
		IsCanonical:       isCanonical,
		SeasonMappings:    linkStatus.SeasonMappings,
		Subscribed:        subscribed,
		SubscribedSeasons: subscribedSeasons,
		FullyIngested:     fullyIngested,
		InLibrary:         inLibrary,
		OpenConflictCount: len(linkStatus.Conflicts),
		Subscriptions:     sourceSubscriptions,
		Conflicts:         linkStatus.Conflicts,
	}, nil
}

func (s *Service) MediaStatusBatch(ctx context.Context, identities []Identity) ([]MediaStatusView, error) {
	output := make([]MediaStatusView, 0, len(identities))
	for _, identity := range identities {
		status, err := s.MediaStatus(ctx, identity)
		if err != nil {
			return nil, err
		}
		output = append(output, status)
	}
	return output, nil
}

func isSeriesFinished(status string) bool {
	switch strings.TrimSpace(status) {
	case "Ended", "Canceled", "Cancelled", "已完结", "已取消":
		return true
	default:
		return false
	}
}

func filterMovieSeasons(seasons []int) []int {
	output := make([]int, 0, 1)
	for _, season := range seasons {
		if season == 0 {
			output = append(output, season)
		}
	}
	return output
}

func sourceSeasonsForCanonicalSeason(mappings []SeasonMapping, canonical int) []int {
	output := make([]int, 0)
	for _, mapping := range mappings {
		for _, season := range mapping.CanonicalSeasonNumbers {
			if season == canonical {
				output = append(output, mapping.SourceSeasonNumber)
				break
			}
		}
	}
	sort.Ints(output)
	return output
}

func sourceSeasonsForCanonicalSeasons(mappings []SeasonMapping, canonicalSeasons []int) []int {
	wanted := map[int]bool{}
	for _, season := range canonicalSeasons {
		wanted[season] = true
	}
	set := map[int]bool{}
	for _, mapping := range mappings {
		for _, season := range mapping.CanonicalSeasonNumbers {
			if wanted[season] {
				set[mapping.SourceSeasonNumber] = true
				break
			}
		}
	}
	output := make([]int, 0, len(set))
	for season := range set {
		output = append(output, season)
	}
	sort.Ints(output)
	return output
}
