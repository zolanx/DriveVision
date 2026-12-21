package api

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/netproxy"
	"github.com/zolanx/drivevision/internal/store"
)

func (s *Server) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	settings, err := s.service.GetSettings(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, settings)
}

func (s *Server) handlePutSettings(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input map[string]any
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "设置内容无效。")
		return
	}
	settings, err := s.service.SaveSettings(r.Context(), input)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, settings)
}

func (s *Server) handleTestProxy(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		Scope         string `json:"scope"`
		Mode          string `json:"mode"`
		URL           string `json:"url"`
		Username      string `json:"username"`
		Password      string `json:"password"`
		ClearPassword bool   `json:"clearPassword"`
		Bypass        string `json:"bypass"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "代理参数不合法。")
		return
	}
	scope := strings.ToLower(strings.TrimSpace(input.Scope))
	if scope == "" {
		scope = "github"
	}
	mode := strings.ToLower(strings.TrimSpace(input.Mode))
	if mode == "" {
		mode = netproxy.GitHubModeGlobal
	}
	settings, err := s.service.GetSettings(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	cfg := domain.ProxyConfig(*settings)
	cfg.Bypass = strings.TrimSpace(input.Bypass)
	target := "https://api.github.com/zen"
	password := input.Password
	if scope == "global" {
		target = "https://www.cloudflare.com/cdn-cgi/trace"
		if password == "" && !input.ClearPassword {
			password = settings.ProxyPassword
		}
		cfg.Global = netproxy.Endpoint{URL: strings.TrimSpace(input.URL), Username: strings.TrimSpace(input.Username), Password: password}
	} else {
		switch mode {
		case netproxy.GitHubModeGlobal:
			if password == "" && !input.ClearPassword {
				password = settings.ProxyPassword
			}
			cfg.Global = netproxy.Endpoint{URL: strings.TrimSpace(input.URL), Username: strings.TrimSpace(input.Username), Password: password}
			cfg.GitHubMode = netproxy.GitHubModeGlobal
		case netproxy.GitHubModeCustom:
			if password == "" && !input.ClearPassword {
				password = settings.GitHubProxyPassword
			}
			cfg.GitHub = netproxy.Endpoint{URL: strings.TrimSpace(input.URL), Username: strings.TrimSpace(input.Username), Password: password}
			cfg.GitHubMode = netproxy.GitHubModeCustom
		case netproxy.GitHubModeDirect:
			cfg.GitHubMode = netproxy.GitHubModeDirect
		default:
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "代理测试模式不合法。")
			return
		}
	}
	if cfg.Global.URL != "" {
		if _, err := netproxy.ValidateURL(cfg.Global.URL); err != nil {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "代理地址无效："+err.Error())
			return
		}
	}
	if (cfg.Global.Username == "") != (cfg.Global.Password == "") {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "全局代理的用户名和密码必须同时填写或同时留空。")
		return
	}
	if (cfg.GitHub.Username == "") != (cfg.GitHub.Password == "") {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "GitHub 代理的用户名和密码必须同时填写或同时留空。")
		return
	}
	if cfg.GitHubMode == netproxy.GitHubModeCustom && strings.TrimSpace(cfg.GitHub.URL) == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请填写 GitHub 代理地址。")
		return
	}
	result, err := netproxy.Probe(r.Context(), cfg, target, 12*time.Second)
	if err != nil {
		message := "代理连接失败，请检查代理服务器是否可达。"
		var probeErr *netproxy.ProbeError
		if errors.As(err, &probeErr) && probeErr.Stage == "target" {
			message = "代理已连接，但目标站点访问失败。"
		}
		writeError(w, http.StatusBadGateway, "PROXY_TEST_FAILED", message)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "latencyMs": result.Latency.Milliseconds(), "viaProxy": result.ViaProxy, "route": result.Route,
	})
}

func (s *Server) handleSaveModels(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		ModelConfigs []domain.ModelConfig `json:"modelConfigs"`
	}
	if err := decodeJSON(r, &input); err != nil || len(input.ModelConfigs) == 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "模型配置不合法。")
		return
	}
	settings, err := s.service.SaveSettings(r.Context(), map[string]any{"modelConfigs": input.ModelConfigs})
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"modelConfigs": settings.ModelConfigs, "activeModelId": settings.ActiveModelID,
	})
}

func (s *Server) handleDeleteModel(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id := r.PathValue("id")
	settings, err := s.service.GetSettings(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	filtered := make([]domain.ModelConfig, 0, len(settings.ModelConfigs))
	found := false
	for _, item := range settings.ModelConfigs {
		if item.ID != id {
			filtered = append(filtered, item)
			continue
		}
		found = true
		if item.BuiltIn {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "内置模型不可删除。")
			return
		}
	}
	if !found {
		writeError(w, http.StatusNotFound, "MODEL_NOT_FOUND", "模型不存在。")
		return
	}
	active := settings.ActiveModelID
	if active == id && len(filtered) > 0 {
		active = filtered[0].ID
	}
	updated, err := s.service.SaveSettings(r.Context(), map[string]any{
		"modelConfigs": filtered, "activeModelId": active,
	})
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleTestModel(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		ID      string `json:"id"`
		BaseURL string `json:"baseUrl"`
		ModelID string `json:"modelId"`
		APIKey  string `json:"apiKey"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "模型参数不合法。")
		return
	}
	settings, err := s.service.GetSettings(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	if input.ID != "" {
		for _, item := range settings.ModelConfigs {
			if item.ID == input.ID {
				input.BaseURL = item.BaseURL
				input.ModelID = item.ModelID
				input.APIKey = item.APIKey
				break
			}
		}
	}
	if input.BaseURL == "" || input.ModelID == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请填写模型地址和模型 ID。")
		return
	}
	started := time.Now()
	if err := testOpenAICompatible(r, input.BaseURL, input.ModelID, input.APIKey); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "latencyMs": time.Since(started).Milliseconds(), "model": input.ModelID,
	})
}

func (s *Server) handleClearMetadataCache(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	result := s.store.DB.WithContext(r.Context()).Where("1 = 1").Delete(&store.MetadataCache{})
	if result.Error != nil {
		writeAppError(w, result.Error)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": result.RowsAffected})
}

func (s *Server) handleTestPanSou(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		BaseURL string `json:"baseUrl"`
	}
	_ = decodeJSON(r, &input)
	if strings.TrimSpace(input.BaseURL) == "" {
		settings, err := s.service.GetSettings(r.Context())
		if err != nil {
			writeAppError(w, err)
			return
		}
		input.BaseURL = settings.PanSouBaseURL
	}
	started := time.Now()
	health, err := panSouHealth(r, input.BaseURL)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"baseUrl": input.BaseURL, "latencyMs": time.Since(started).Milliseconds(), "health": health,
	})
}

func (s *Server) handleTestJying(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		APIKey string `json:"apiKey"`
	}
	_ = decodeJSON(r, &input)
	if strings.TrimSpace(input.APIKey) == "" {
		settings, err := s.service.GetSettings(r.Context())
		if err != nil {
			writeAppError(w, err)
			return
		}
		input.APIKey = settings.JyingAPIKey
	}
	if strings.TrimSpace(input.APIKey) == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "请填写聚影 API Key。")
		return
	}
	started := time.Now()
	if err := testJyingConnection(r, input.APIKey); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"baseUrl": "https://api.jying.top", "latencyMs": time.Since(started).Milliseconds(), "ok": true,
	})
}

func (s *Server) handleGetNotificationSettings(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	channels, err := s.service.ListNotificationChannels(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"channels":    channels,
		"definitions": domain.NotificationChannelDefinitions(),
		"events":      domain.NotificationEvents(),
		"groups":      domain.NotificationEventGroups(),
	})
}

func (s *Server) handleListNotificationChannels(w http.ResponseWriter, r *http.Request) {
	s.handleGetNotificationSettings(w, r)
}

func (s *Server) handleCreateNotificationChannel(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input domain.ChannelInput
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "通知渠道内容不合法。")
		return
	}
	channel, err := s.service.SaveNotificationChannel(r.Context(), 0, input)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, channel)
}

func (s *Server) handleUpdateNotificationChannel(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	var input domain.ChannelInput
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "通知渠道内容不合法。")
		return
	}
	channel, err := s.service.SaveNotificationChannel(r.Context(), id, input)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, channel)
}

func (s *Server) handleDeleteNotificationChannel(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	if err := s.service.DeleteNotificationChannel(r.Context(), id); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": id})
}

func (s *Server) handleTestNotificationChannel(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	id, err := pathInt64(r, "id")
	if err != nil {
		writeAppError(w, err)
		return
	}
	if err := s.service.TestNotificationChannel(r.Context(), id); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleReorderNotificationChannels(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateMutation(w, r) {
		return
	}
	var input struct {
		ChannelIDs []int64 `json:"channelIds"`
		IDs        []int64 `json:"ids"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "排序内容不合法。")
		return
	}
	ids := input.ChannelIDs
	if len(ids) == 0 {
		ids = input.IDs
	}
	if len(ids) == 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "排序内容不合法。")
		return
	}
	if err := s.service.ReorderNotificationChannels(r.Context(), ids); err != nil {
		writeAppError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"reordered": true})
}
