package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
)

func testOpenAICompatible(r *http.Request, baseURL, modelID, apiKey string) error {
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		return domain.NewError("VALIDATION_ERROR", "模型地址不能为空。")
	}
	body, _ := json.Marshal(map[string]any{
		"model": modelID,
		"messages": []map[string]string{
			{"role": "user", "content": "测试连接。请只回复 OK。"},
		},
		"max_tokens":  8,
		"temperature": 0,
	})
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return domain.NewError("VALIDATION_ERROR", "模型地址不合法。")
	}
	request.Header.Set("Content-Type", "application/json")
	if strings.TrimSpace(apiKey) != "" {
		request.Header.Set("Authorization", "Bearer "+strings.TrimSpace(apiKey))
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return domain.NewError("MODEL_CONNECTION_TIMEOUT", "模型连接超时（90 秒）。免费模型首次响应可能较慢，可重试或切换到更快的免费模型。")
		}
		return domain.NewError("MODEL_CONNECTION_FAILED", "模型连接失败，请检查 Base URL、Model ID 和 API Key。")
	}
	defer response.Body.Close()
	payload, _ := io.ReadAll(io.LimitReader(response.Body, 64<<10))
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		detail := strings.Join(strings.Fields(string(payload)), " ")
		if len(detail) > 300 {
			detail = detail[:300]
		}
		return domain.NewError("MODEL_CONNECTION_FAILED", fmt.Sprintf("模型连接失败：HTTP %d %s", response.StatusCode, detail))
	}
	return nil
}

func panSouHealth(r *http.Request, baseURL string) (map[string]any, error) {
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		return nil, domain.NewError("VALIDATION_ERROR", "请填写盘搜地址。")
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/api/health", nil)
	if err != nil {
		return nil, domain.NewError("VALIDATION_ERROR", "盘搜地址不合法。")
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, domain.NewError("SEARCH_UPSTREAM_ERROR", "PanSou 健康检查失败。")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, domain.NewError("SEARCH_UPSTREAM_ERROR", fmt.Sprintf("PanSou 健康检查返回 HTTP %d。", response.StatusCode))
	}
	var payload map[string]any
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&payload); err != nil {
		return nil, domain.NewError("SEARCH_INVALID_RESPONSE", "PanSou 健康检查返回结构无法解析。")
	}
	return payload, nil
}

func testJyingConnection(r *http.Request, apiKey string) error {
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	query := url.Values{"q": {"测试"}, "page_size": {"1"}}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://www.jying.top/api/read/v1/movies/?"+query.Encode(), nil)
	if err != nil {
		return domain.NewError("VALIDATION_ERROR", "聚影地址不合法。")
	}
	request.Header.Set("Authorization", "Bearer "+strings.TrimSpace(apiKey))
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return domain.NewError("SEARCH_UPSTREAM_ERROR", "无法连接聚影。")
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
		return domain.NewError("VALIDATION_ERROR", "聚影 API Key 无效。")
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return domain.NewError("SEARCH_UPSTREAM_ERROR", fmt.Sprintf("聚影返回 HTTP %d。", response.StatusCode))
	}
	return nil
}
