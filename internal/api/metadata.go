package api

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/store"
)

func (s *Server) metadataSource(r *http.Request) string {
	source := strings.TrimSpace(r.URL.Query().Get("source"))
	if source != "" {
		return source
	}
	settings, err := s.service.GetSettings(r.Context())
	if err != nil {
		return "tmdb"
	}
	return settings.DefaultMetadataSource
}

func (s *Server) handleMetadataSearch(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("query"))
	if query == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "搜索词不能为空。")
		return
	}
	items, err := s.service.SearchMetadata(r.Context(), s.metadataSource(r), query, queryInt(r, "page", 1))
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleMetadataDiscover(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	groups, err := s.service.DiscoverMetadata(r.Context(), s.metadataSource(r))
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": groups})
}

func (s *Server) handleMetadataDetail(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	source := s.metadataSource(r)
	mediaType := r.URL.Query().Get("mediaType")
	externalID := r.URL.Query().Get("externalId")
	if mediaType == "" || externalID == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "缺少媒体类型或外部 ID。")
		return
	}
	detail, err := s.service.MetadataDetail(r.Context(), source, mediaType, externalID)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleMetadataSeason(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	source := s.metadataSource(r)
	externalID := r.URL.Query().Get("externalId")
	season, _ := strconv.Atoi(r.URL.Query().Get("seasonNumber"))
	if externalID == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "缺少外部 ID。")
		return
	}
	if season <= 0 {
		season = 1
	}
	episodes, err := s.service.MetadataSeason(r.Context(), source, externalID, season)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"episodes": episodes})
}

func (s *Server) handleMetadataImage(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	source := s.metadataSource(r)
	path := r.URL.Query().Get("path")
	if path == "" {
		http.NotFound(w, r)
		return
	}
	imageURL := s.service.ImageURL(r.Context(), source, &path, r.URL.Query().Get("size"))
	if imageURL == nil || *imageURL == "" {
		http.NotFound(w, r)
		return
	}
	http.Redirect(w, r, *imageURL, http.StatusTemporaryRedirect)
}

func (s *Server) handleCalendar(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	settings, err := s.service.GetSettings(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	month := strings.TrimSpace(r.URL.Query().Get("month"))
	if len(month) != 7 {
		month = time.Now().Format("2006-01")
	}
	location, err := time.LoadLocation(settings.TimeZoneName)
	if err != nil {
		location = time.Local
	}
	start, err := time.ParseInLocation("2006-01", month, location)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "月份格式应为 YYYY-MM。")
		return
	}
	end := start.AddDate(0, 1, 0)
	type calendarRow struct {
		MetadataSource string  `json:"metadataSource"`
		ExternalID     string  `json:"externalId"`
		MediaItemID    *int64  `json:"mediaItemId"`
		MediaType      string  `json:"mediaType"`
		Title          string  `json:"title"`
		SeasonNumber   int     `json:"seasonNumber"`
		EpisodeNumber  int     `json:"episodeNumber"`
		EpisodeTitle   string  `json:"episodeTitle"`
		AirDate        *string `json:"airDate"`
	}
	var rows []calendarRow
	err = s.store.DB.WithContext(r.Context()).
		Table("episode e").
		Select(`e.metadata_source, e.external_id, e.media_item_id,
			coalesce(mi.media_type, 'tv') as media_type, coalesce(mi.title, '') as title,
			e.season_number, e.episode_number, e.title as episode_title, e.air_date`).
		Joins("left join media_item mi on mi.id = e.media_item_id").
		Where("e.air_date >= ? AND e.air_date < ?", start.Format("2006-01-02"), end.Format("2006-01-02")).
		Order("e.air_date, e.season_number, e.episode_number").
		Scan(&rows).Error
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"month": month, "items": rows})
}

func (s *Server) handleDashboard(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	var subscriptions, mediaItems, accounts, unread int64
	db := s.store.DB.WithContext(r.Context())
	_ = db.Model(&store.Subscription{}).Where("status IN ?", []string{"active", "completed"}).Count(&subscriptions).Error
	_ = db.Model(&store.MediaItem{}).Count(&mediaItems).Error
	_ = db.Model(&store.CloudAccount{}).Where("status = ?", "connected").Count(&accounts).Error
	_ = db.Model(&store.Notification{}).Where("read_at IS NULL").Count(&unread).Error
	items, _ := s.service.Catalog(r.Context(), domain.CatalogQuery{Limit: 8})
	writeJSON(w, http.StatusOK, map[string]any{
		"subscriptions": subscriptions, "mediaItems": mediaItems,
		"cloudAccounts": accounts, "unreadNotifications": unread, "recent": items,
	})
}
