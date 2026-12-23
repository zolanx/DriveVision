package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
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
