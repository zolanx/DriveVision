package api

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"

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

func (s *Server) handleMetadataExplore(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	query, err := parseExploreQuery(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error())
		return
	}
	page, err := s.service.ExploreMetadata(r.Context(), exploreSource(r), query)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, page)
}

func (s *Server) handleMetadataExploreOptions(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	options, err := s.service.ExploreOptions(
		r.Context(),
		exploreSource(r),
		strings.TrimSpace(r.URL.Query().Get("mediaType")),
	)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, options)
}

func exploreSource(r *http.Request) string {
	source := strings.TrimSpace(r.URL.Query().Get("source"))
	if source != "" {
		return source
	}
	return "tmdb"
}

func parseExploreQuery(r *http.Request) (domain.ExploreQuery, error) {
	values := r.URL.Query()
	query := domain.ExploreQuery{
		MediaType: strings.TrimSpace(values.Get("mediaType")),
		Sort:      strings.TrimSpace(values.Get("sort")),
		Language:  strings.TrimSpace(values.Get("language")),
		MinVotes:  10,
		Page:      1,
	}
	if value := strings.TrimSpace(values.Get("page")); value != "" {
		page, err := strconv.Atoi(value)
		if err != nil {
			return domain.ExploreQuery{}, fmt.Errorf("页码必须是整数。")
		}
		query.Page = page
	}
	if value := strings.TrimSpace(values.Get("minVotes")); value != "" {
		minVotes, err := strconv.Atoi(value)
		if err != nil {
			return domain.ExploreQuery{}, fmt.Errorf("最低评价人数必须是整数。")
		}
		query.MinVotes = minVotes
	}
	if value := strings.TrimSpace(values.Get("minRating")); value != "" {
		minRating, err := strconv.ParseFloat(value, 64)
		if err != nil {
			return domain.ExploreQuery{}, fmt.Errorf("最低评分必须是数字。")
		}
		query.MinRating = minRating
	}
	for _, value := range values["genres"] {
		for _, raw := range strings.Split(value, ",") {
			raw = strings.TrimSpace(raw)
			if raw == "" {
				continue
			}
			id, err := strconv.Atoi(raw)
			if err != nil {
				return domain.ExploreQuery{}, fmt.Errorf("风格 ID 必须是整数。")
			}
			query.GenreIDs = append(query.GenreIDs, id)
		}
	}
	return query, nil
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
	view, err := s.service.SubscriptionCalendar(r.Context(), r.URL.Query().Get("month"))
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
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
