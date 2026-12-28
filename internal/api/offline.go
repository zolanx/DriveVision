package api

import (
	"net/http"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/store"
)

type offlineFileView struct {
	ID            int64                         `json:"id"`
	Name          string                        `json:"name"`
	State         string                        `json:"state"`
	ErrorMessage  string                        `json:"errorMessage"`
	Reason        string                        `json:"reason,omitempty"`
	ConfirmToken  string                        `json:"confirmToken,omitempty"`
	Replacements  []string                      `json:"replacements,omitempty"`
	Candidates    []domain.ImportMatchCandidate `json:"candidates,omitempty"`
	SeasonNumber  int                           `json:"seasonNumber"`
	EpisodeNumber int                           `json:"episodeNumber"`
}

type offlineItemView struct {
	ID               int64             `json:"id"`
	Name             string            `json:"name"`
	Size             int64             `json:"size"`
	Protocol         string            `json:"protocol"`
	Status           string            `json:"status"`
	ErrorMessage     string            `json:"errorMessage"`
	Progress         *float64          `json:"progress,omitempty"`
	Speed            *int64            `json:"speed,omitempty"`
	RemainingSeconds *int64            `json:"remainingSeconds,omitempty"`
	SeasonNumber     int               `json:"seasonNumber"`
	EpisodeNumber    int               `json:"episodeNumber"`
	Files            []offlineFileView `json:"files"`
}

type offlineLogView struct {
	ID        int64     `json:"id"`
	ItemID    int64     `json:"itemId"`
	Status    string    `json:"status"`
	Message   string    `json:"message"`
	CreatedAt time.Time `json:"createdAt"`
}

type offlineDetailView struct {
	ID             int64             `json:"id"`
	AccountID      int64             `json:"accountId"`
	AccountName    string            `json:"accountName"`
	SubscriptionID int64             `json:"subscriptionId"`
	InspectionID   int64             `json:"inspectionId"`
	Mode           string            `json:"mode"`
	Status         string            `json:"status"`
	Summary        string            `json:"summary"`
	Page           int               `json:"page"`
	PageSize       int               `json:"pageSize"`
	TotalCount     int               `json:"totalCount"`
	TotalPages     int               `json:"totalPages"`
	Items          []offlineItemView `json:"items"`
	Logs           []offlineLogView  `json:"logs"`
}

func offlineSafeText(value string) string {
	value = strings.TrimSpace(strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' {
			return ' '
		}
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, value))
	for _, prefix := range []string{"ed2k://", "magnet:?", "http://", "https://"} {
		for {
			index := strings.Index(strings.ToLower(value), prefix)
			if index < 0 {
				break
			}
			end := index + len(prefix)
			for end < len(value) && !strings.ContainsRune(" \t\r\n，。；;", rune(value[end])) {
				end++
			}
			value = value[:index] + "[链接已隐藏]" + value[end:]
		}
	}
	if len([]rune(value)) > 500 {
		value = string([]rune(value)[:500]) + "…"
	}
	return value
}

func (s *Server) handleOfflineParse(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		URLs []string `json:"urls"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": domain.ParseOfflineLinks(input.URLs)})
}

func (s *Server) handleSubmitOffline(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input domain.OfflineSubmitInput
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	id, err := s.service.SubmitOffline(r.Context(), input)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id})
}

func (s *Server) handleOfflineActive(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	var subscriptionID int64
	if value := queryInt64(r, "subscriptionId"); value != nil {
		subscriptionID = *value
	}
	count, err := s.service.OfflineActiveCount(r.Context(), subscriptionID)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"count": count})
}

func (s *Server) handleGetOffline(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	var batch store.OfflineBatch
	if err := s.store.DB.WithContext(r.Context()).First(&batch, id).Error; err != nil {
		writeError(w, http.StatusNotFound, "OFFLINE_NOT_FOUND", "离线任务不存在。")
		return
	}
	page := queryInt(r, "page", 1)
	if page < 1 {
		page = 1
	}
	pageSize := queryInt(r, "pageSize", 100)
	if pageSize <= 0 || pageSize > 200 {
		pageSize = 100
	}
	var total int64
	_ = s.store.DB.WithContext(r.Context()).Model(&store.OfflineItem{}).Where("batch_id = ?", batch.ID).Count(&total).Error
	totalPages := int((total + int64(pageSize) - 1) / int64(pageSize))
	if totalPages < 1 {
		totalPages = 1
	}
	if page > totalPages {
		page = totalPages
	}
	var rows []store.OfflineItem
	if err := s.store.DB.WithContext(r.Context()).Where("batch_id = ?", batch.ID).
		Order("id").Offset((page - 1) * pageSize).Limit(pageSize).Find(&rows).Error; err != nil {
		writeAppError(w, err)
		return
	}
	view := offlineDetailView{
		ID: batch.ID, AccountID: batch.AccountID, SubscriptionID: batch.SubscriptionID,
		InspectionID: batch.InspectionID, Mode: batch.Mode, Status: batch.Status,
		Summary: offlineSafeText(batch.Summary), Page: page, PageSize: pageSize,
		TotalCount: int(total), TotalPages: totalPages,
		Items: []offlineItemView{}, Logs: []offlineLogView{},
	}
	var account store.CloudAccount
	if err := s.store.DB.WithContext(r.Context()).First(&account, batch.AccountID).Error; err == nil {
		view.AccountName = account.DisplayName
		if view.AccountName == "" {
			view.AccountName = account.CloudClientID
		}
	}
	for _, row := range rows {
		itemView := offlineItemView{
			ID: row.ID, Name: offlineSafeText(row.Name), Size: row.Size, Protocol: row.Protocol,
			Status: row.Status, ErrorMessage: offlineSafeText(row.ErrorMessage),
			Progress: row.Progress, Speed: row.Speed, RemainingSeconds: row.RemainingSeconds,
			SeasonNumber: row.SeasonNumber, EpisodeNumber: row.EpisodeNumber, Files: []offlineFileView{},
		}
		var files []store.OfflineFile
		if err := s.store.DB.WithContext(r.Context()).Where("item_id = ?", row.ID).Order("id").Find(&files).Error; err != nil {
			writeAppError(w, err)
			return
		}
		for _, file := range files {
			fileView := offlineFileView{
				ID: file.ID, Name: offlineSafeText(file.Name), State: file.State,
				ErrorMessage: offlineSafeText(file.ErrorMessage),
				SeasonNumber: file.SeasonNumber, EpisodeNumber: file.EpisodeNumber,
			}
			if file.State == "pending" {
				details, detailsErr := s.service.OfflinePendingDetails(r.Context(), row, file)
				if detailsErr != nil {
					writeAppError(w, detailsErr)
					return
				}
				fileView.Reason, fileView.ConfirmToken, fileView.Replacements = details.Reason, details.ConfirmToken, details.Replacements
				fileView.Candidates = details.Candidates
			}
			itemView.Files = append(itemView.Files, fileView)
		}
		view.Items = append(view.Items, itemView)
	}
	var logs []store.OfflineLog
	if err := s.store.DB.WithContext(r.Context()).Where("batch_id = ?", batch.ID).Order("id").Limit(500).Find(&logs).Error; err == nil {
		for _, row := range logs {
			view.Logs = append(view.Logs, offlineLogView{
				ID: row.ID, ItemID: row.ItemID, Status: row.Status, Message: offlineSafeText(row.Message), CreatedAt: row.CreatedAt,
			})
		}
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleOfflineAction(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	var input struct {
		Action    string                       `json:"action"`
		ItemIDs   []int64                      `json:"itemIds"`
		Decisions []domain.OfflineFileDecision `json:"decisions"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	switch strings.ToLower(strings.TrimSpace(input.Action)) {
	case "cancel":
		err = s.service.CancelOffline(r.Context(), id, input.ItemIDs)
	case "retry":
		err = s.service.RetryOffline(r.Context(), id, input.ItemIDs)
	case "recheck":
		err = s.service.RecheckOffline(r.Context(), id, input.ItemIDs)
	case "resume":
		err = s.service.ResumeOffline(r.Context(), id, input.ItemIDs)
	case "decide":
		err = s.service.DecideOfflineFiles(r.Context(), id, input.Decisions)
	default:
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "不支持的离线任务操作。")
		return
	}
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
