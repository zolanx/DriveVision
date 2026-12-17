package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

func (s *Server) handleStrmPlayback(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		http.Error(w, "invalid media file", http.StatusBadRequest)
		return
	}
	if !s.service.VerifyStrmToken(id, r.URL.Query().Get("token")) {
		http.Error(w, "invalid token", http.StatusForbidden)
		return
	}
	file, account, err := s.service.StrmFile(r.Context(), id)
	if err != nil {
		writeAppError(w, err)
		return
	}
	result, err := s.plugins.Invoke(r.Context(), account.CloudClientID, "cloud.strm", map[string]any{
		"accountId": account.ID, "remoteFileId": file.RemoteFileID, "remotePath": file.RemotePath,
	})
	if err != nil {
		writeError(w, http.StatusBadGateway, "CLOUD_CLIENT_UPSTREAM_ERROR", err.Error())
		return
	}
	var payload any
	_ = json.Unmarshal(result, &payload)
	directURL := ""
	upstreamHeaders := map[string]string{}
	switch value := payload.(type) {
	case string:
		directURL = value
	case map[string]any:
		if item, ok := value["url"].(string); ok {
			directURL = item
		}
		if headers, ok := value["headers"].(map[string]any); ok {
			for key, item := range headers {
				if text, ok := item.(string); ok && text != "" {
					upstreamHeaders[key] = text
				}
			}
		}
	}
	if directURL == "" {
		writeError(w, http.StatusBadGateway, "CLOUD_CLIENT_UPSTREAM_ERROR", "插件未返回播放地址。")
		return
	}
	parsed, err := url.Parse(directURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		writeError(w, http.StatusBadGateway, "CLOUD_CLIENT_UPSTREAM_ERROR", "插件返回的播放地址不合法。")
		return
	}
	s.proxyUpstreamPlayback(w, r, directURL, upstreamHeaders)
}

func (s *Server) proxyUpstreamPlayback(w http.ResponseWriter, r *http.Request, directURL string, upstreamHeaders map[string]string) {
	request, err := http.NewRequestWithContext(r.Context(), http.MethodGet, directURL, nil)
	if err != nil {
		writeError(w, http.StatusBadGateway, "CLOUD_CLIENT_UPSTREAM_ERROR", "无法创建播放请求。")
		return
	}
	for _, header := range []string{"Range", "If-Range", "Accept", "User-Agent"} {
		if value := r.Header.Get(header); value != "" {
			request.Header.Set(header, value)
		}
	}
	for key, value := range upstreamHeaders {
		if strings.EqualFold(key, "User-Agent") && request.Header.Get("User-Agent") != "" {
			continue
		}
		request.Header.Set(key, value)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		if r.Context().Err() != nil {
			return
		}
		writeError(w, http.StatusBadGateway, "CLOUD_CLIENT_UPSTREAM_ERROR", "上游播放请求失败。")
		return
	}
	defer response.Body.Close()
	for _, header := range []string{
		"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified",
	} {
		if value := response.Header.Get(header); value != "" {
			w.Header().Set(header, value)
		}
	}
	if w.Header().Get("Accept-Ranges") == "" {
		w.Header().Set("Accept-Ranges", "bytes")
	}
	if w.Header().Get("Content-Type") == "" {
		w.Header().Set("Content-Type", "application/octet-stream")
	}
	w.WriteHeader(response.StatusCode)
	_, _ = io.Copy(w, response.Body)
}
