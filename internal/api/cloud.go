package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	qrcode "github.com/skip2/go-qrcode"

	"github.com/zolanx/drivevision/internal/domain"
)

func (s *Server) handleListCloudClients(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	clients, err := s.service.ListCloudClients(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"clients": clients, "order": s.service.GlobalDriveOrder(r.Context()),
	})
}

func (s *Server) handleUpdateCloudClient(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		Enabled *bool `json:"enabled"`
	}
	if err := decodeJSON(r, &input); err != nil || input.Enabled == nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	id := r.PathValue("id")
	if err := s.service.SetCloudClientEnabled(r.Context(), id, *input.Enabled); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "enabled": *input.Enabled})
}

func (s *Server) handleGetCloudOrder(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	writeJSON(w, http.StatusOK, s.service.GlobalDriveOrder(r.Context()))
}

func (s *Server) handlePutCloudOrder(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		CloudClientOrder []string `json:"cloudClientOrder"`
		AccountOrder     []string `json:"accountOrder"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "排序内容不合法。")
		return
	}
	order, err := s.service.SaveGlobalDriveOrder(r.Context(), input.CloudClientOrder, input.AccountOrder)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, order)
}

func (s *Server) handleListCloudAccounts(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	accounts, err := s.service.ListCloudAccounts(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, accounts)
}

func (s *Server) handleCreateCloudAccount(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		CloudClientID      string `json:"cloudClientId"`
		Credential         string `json:"credential"`
		CredentialType     string `json:"credentialType"`
		DisplayName        string `json:"displayName"`
		ReconnectAccountID *int64 `json:"reconnectAccountId"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	account, err := s.service.SaveCloudAccount(
		r.Context(), input.CloudClientID, input.Credential,
		input.CredentialType, input.DisplayName, input.ReconnectAccountID,
	)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, account)
}

func (s *Server) handleUpdateCloudAccount(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	var input struct {
		DisplayName    *string `json:"displayName"`
		Credential     *string `json:"credential"`
		CredentialType string  `json:"credentialType"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请求参数不合法。")
		return
	}
	account, _, err := s.service.CloudAccountCredential(r.Context(), id)
	if err != nil {
		writeAppError(w, err)
		return
	}
	credential := ""
	if input.Credential != nil {
		credential = *input.Credential
	}
	name := account.DisplayName
	if input.DisplayName != nil {
		name = *input.DisplayName
	}
	if strings.TrimSpace(credential) == "" {
		updated, err := s.service.RefreshCloudAccount(r.Context(), id)
		if err != nil {
			writeAppError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, updated)
		return
	}
	updated, err := s.service.SaveCloudAccount(
		r.Context(), account.CloudClientID, credential,
		input.CredentialType, name, &id,
	)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteCloudAccount(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	if err := s.service.DeleteCloudAccount(r.Context(), id); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": id, "action": "deleted"})
}

func (s *Server) handleRefreshCloudAccount(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	account, err := s.service.RefreshCloudAccount(r.Context(), id)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, account)
}

func (s *Server) handleCloudQRStart(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		CloudClientID      string `json:"cloudClientId"`
		Client             string `json:"client"`
		ReconnectAccountID *int64 `json:"reconnectAccountId"`
	}
	if err := decodeJSON(r, &input); err != nil || strings.TrimSpace(input.CloudClientID) == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请提供网盘客户端。")
		return
	}
	params := map[string]any{}
	if strings.TrimSpace(input.Client) != "" {
		params["client"] = input.Client
	}
	if input.ReconnectAccountID != nil {
		params["reconnectAccountId"] = *input.ReconnectAccountID
	}
	result, err := s.plugins.Invoke(r.Context(), input.CloudClientID, "cloud.login.start", params)
	if err != nil {
		writeAppError(w, err)
		return
	}
	var payload map[string]any
	if err := json.Unmarshal(result, &payload); err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = w.Write(result)
		return
	}
	if address, _ := payload["qrUrl"].(string); strings.TrimSpace(address) != "" {
		if svg, err := renderQRSVG(address); err == nil {
			payload["svg"] = svg
		}
	}
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) handleCloudQRPoll(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		CloudClientID string `json:"cloudClientId"`
		SessionID     string `json:"sessionId"`
	}
	if err := decodeJSON(r, &input); err != nil || input.CloudClientID == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请提供网盘客户端。")
		return
	}
	result, err := s.plugins.Invoke(r.Context(), input.CloudClientID, "cloud.login.poll", map[string]any{
		"sessionId": input.SessionID,
	})
	if err != nil {
		writeAppError(w, err)
		return
	}
	var payload map[string]any
	_ = json.Unmarshal(result, &payload)
	if sessionID, _ := payload["sessionId"].(string); sessionID == "" && input.SessionID != "" {
		payload["sessionId"] = input.SessionID
	}
	writeJSON(w, http.StatusOK, payload)
}

func (s *Server) handleCloudClientsCompat(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	clients, err := s.service.ListCloudClients(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, clients)
}

var _ = domain.CloudClientView{}

func renderQRSVG(content string) (string, error) {
	code, err := qrcode.New(content, qrcode.Medium)
	if err != nil {
		return "", err
	}
	code.DisableBorder = true
	matrix := code.Bitmap()
	quiet := 4
	size := len(matrix)
	total := size + quiet*2
	var path strings.Builder
	for row, cells := range matrix {
		for column, filled := range cells {
			if !filled {
				continue
			}
			fmt.Fprintf(&path, "M%d %dh1v1h-1z", column+quiet, row+quiet)
		}
	}
	return fmt.Sprintf(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" role="img" aria-label="登录二维码">`+
			`<rect width="100%%" height="100%%" fill="#fff"/><path d="%s" fill="#000"/></svg>`,
		total, total, path.String(),
	), nil
}
