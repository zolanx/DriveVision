package plugins

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
)

const (
	pansouPluginID        = "pansou"
	juyingPluginID        = "juying"
	pansouDefaultBaseURL  = "https://pansou.app"
	juyingDefaultBaseURL  = "https://www.jying.top"
	defaultPanSouPollWait = 2 * time.Second
	defaultPanSouMaxPolls = 4
	defaultJuyingCacheTTL = 5 * time.Minute
)

var (
	juyingSeasonQualifier  = regexp.MustCompile(`(?i)第\s*[0-9一二三四五六七八九十]+\s*季|season\s*\d+|(?:^|\s)S\d{1,2}(?:\s|$)`)
	juyingEpisodeQualifier = regexp.MustCompile(`(?i)第\s*\d{1,4}(?:\s*[-~至]\s*\d{1,4})?\s*集|(?:^|\s)(?:E|EP)\s*\d{1,4}(?:\s*[-~]\s*(?:E|EP)?\s*\d{1,4})?(?:\s|$)`)
	juyingCompactQualifier = regexp.MustCompile(`(?i)(?:^|\s)S\d{1,2}E\d{1,4}(?:\s*[-~]\s*(?:S\d{1,2})?E?\d{1,4})?(?:\s|$)`)
	juyingPackQualifier    = regexp.MustCompile(`(?:全|共)\s*\d{1,4}\s*集`)
	juyingYearQualifier    = regexp.MustCompile(`(?:^|\s)(?:19|20)\d{2}(?:\s|$)`)
	resourceSizePattern    = regexp.MustCompile(`(?i)(\d+(?:\.\d+)?)\s*(TB|TiB|GB|GiB|MB|MiB|KB|KiB)`)
)

type resourceSearchParams struct {
	TMDBID         int64    `json:"tmdbId,omitempty"`
	Year           *int     `json:"year,omitempty"`
	OfflineOnly    bool     `json:"offlineOnly,omitempty"`
	CapabilityID   string   `json:"capabilityId"`
	Query          string   `json:"query"`
	CloudClientIDs []string `json:"cloudClientIds"`
	MediaType      string   `json:"mediaType"`
	SeasonNumber   int      `json:"seasonNumber"`
	EpisodeNumbers []int    `json:"episodeNumbers"`
}

type resourceCandidate struct {
	Deferred      *domain.DeferredResource `json:"deferred,omitempty"`
	Type          string                   `json:"type,omitempty"`
	URL           string                   `json:"url,omitempty"`
	key           string
	CloudClientID string          `json:"cloudClientId"`
	ShareURL      string          `json:"shareUrl"`
	Title         string          `json:"title"`
	Size          string          `json:"size"`
	EpisodeRange  string          `json:"episodeRange"`
	Raw           json.RawMessage `json:"raw,omitempty"`
}

type resourceSearchOutput struct {
	Candidates []resourceCandidate `json:"candidates"`
}

type resourceTestParams struct {
	CapabilityID string            `json:"capabilityId,omitempty"`
	Config       map[string]any    `json:"config,omitempty"`
	Secrets      map[string]string `json:"secrets,omitempty"`
}

type ResourceTestResult struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
	Details any    `json:"details,omitempty"`
}

type resourceSourceRuntime struct {
	client            *http.Client
	juyingClient      *http.Client
	juyingBaseURL     string
	pansouMu          sync.Mutex
	pansouLimiters    map[string]chan struct{}
	pansouPollWait    time.Duration
	pansouMaxPolls    int
	juyingConcurrency chan struct{}
	juyingLimiter     *resourceRateLimiter
	juyingCacheMu     sync.Mutex
	juyingCache       map[string]juyingCacheEntry
	juyingCacheTTL    time.Duration
	now               func() time.Time
	sleep             func(context.Context, time.Duration) error
}

type juyingCacheEntry struct {
	expiresAt  time.Time
	candidates []resourceCandidate
}

type resourceRateLimiter struct {
	mu     sync.Mutex
	limit  int
	window time.Duration
	times  []time.Time
}

func newResourceSourceRuntime() *resourceSourceRuntime {
	return &resourceSourceRuntime{
		client:            &http.Client{},
		juyingClient:      &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		juyingBaseURL:     juyingDefaultBaseURL,
		pansouLimiters:    map[string]chan struct{}{},
		pansouPollWait:    defaultPanSouPollWait,
		pansouMaxPolls:    defaultPanSouMaxPolls,
		juyingConcurrency: make(chan struct{}, 1),
		juyingLimiter:     &resourceRateLimiter{limit: 60, window: time.Minute},
		juyingCache:       map[string]juyingCacheEntry{},
		juyingCacheTTL:    defaultJuyingCacheTTL,
		now:               time.Now,
		sleep:             sleepResourceContext,
	}
}

func sleepResourceContext(ctx context.Context, duration time.Duration) error {
	if duration <= 0 {
		return nil
	}
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func acquireResourceSlot(ctx context.Context, slot chan struct{}) error {
	select {
	case slot <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func releaseResourceSlot(slot chan struct{}) {
	<-slot
}

func (r *resourceSourceRuntime) panSouSlot(baseURL string) chan struct{} {
	r.pansouMu.Lock()
	defer r.pansouMu.Unlock()
	slot := r.pansouLimiters[baseURL]
	if slot == nil {
		slot = make(chan struct{}, 2)
		r.pansouLimiters[baseURL] = slot
	}
	return slot
}

func (l *resourceRateLimiter) wait(ctx context.Context, now func() time.Time, sleep func(context.Context, time.Duration) error) error {
	for {
		l.mu.Lock()
		current := now()
		cutoff := current.Add(-l.window)
		kept := l.times[:0]
		for _, item := range l.times {
			if item.After(cutoff) {
				kept = append(kept, item)
			}
		}
		l.times = kept
		if len(l.times) < l.limit {
			l.times = append(l.times, current)
			l.mu.Unlock()
			return nil
		}
		wait := l.times[0].Add(l.window).Sub(current)
		l.mu.Unlock()
		if wait < 0 {
			wait = 0
		}
		if err := sleep(ctx, wait); err != nil {
			return err
		}
	}
}

func (m *Manager) SearchResources(ctx context.Context, request domain.ResourceSearchRequest) (domain.ResourceSearchResponse, error) {
	if request.OfflineOnly {
		request.CloudClientIDs = nil
	}
	domain.RefreshCloudClientDefinitions(ctx, m.store)
	response := domain.ResourceSearchResponse{}
	capabilities, err := m.store.ListPluginCapabilities(ctx, "resource-source")
	if err != nil {
		return response, err
	}
	rows, err := m.store.ListPluginInstallations(ctx)
	if err != nil {
		return response, err
	}
	installations := make(map[string]store.PluginInstallation, len(rows))
	for _, row := range rows {
		installations[row.PluginID] = row
	}

	type sourceEntry struct {
		row        store.PluginInstallation
		manifest   Manifest
		capability store.PluginCapability
	}
	entries := make([]sourceEntry, 0, len(capabilities))
	for _, capability := range capabilities {
		row, ok := installations[capability.PluginID]
		if !ok {
			continue
		}
		manifest, err := m.Manifest(row)
		if err != nil || manifest.Type != "resource-source" ||
			!manifest.Permissions.ResourceSource || !manifest.HasCapability("resource-source") {
			continue
		}
		entries = append(entries, sourceEntry{row: row, manifest: manifest, capability: capability})
	}

	response.Reports = make([]domain.ResourceSourceReport, len(entries))
	tasks := make([]int, 0, len(entries))
	for index, entry := range entries {
		report := domain.ResourceSourceReport{
			PluginID: entry.row.PluginID, CapabilityID: entry.capability.CapabilityID,
		}
		switch {
		case !entry.row.Enabled:
			report.Status = "skipped"
			report.Reason = "插件已禁用"
		case !m.Configured(entry.row, entry.manifest):
			report.Status = "skipped"
			report.Reason = "未配置"
		default:
			tasks = append(tasks, index)
		}
		response.Reports[index] = report
	}
	response.AvailableSources = len(tasks)
	if len(tasks) == 0 {
		return response, nil
	}

	type outcome struct {
		candidates []resourceCandidate
		err        error
		duration   time.Duration
	}
	outcomes := make([]outcome, len(entries))
	var waitGroup sync.WaitGroup
	for _, index := range tasks {
		entry := entries[index]
		waitGroup.Add(1)
		go func(index int, entry sourceEntry) {
			defer waitGroup.Done()
			started := time.Now()
			params := resourceSearchParams{
				TMDBID:         request.TMDBID,
				Year:           request.Year,
				CapabilityID:   entry.capability.CapabilityID,
				Query:          request.Query,
				OfflineOnly:    request.OfflineOnly,
				CloudClientIDs: request.CloudClientIDs,
				MediaType:      request.MediaType,
				SeasonNumber:   request.SeasonNumber,
				EpisodeNumbers: request.EpisodeNumbers,
			}
			candidates, err := m.invokeResourceSearch(ctx, entry.row.PluginID, params)
			outcomes[index] = outcome{candidates: candidates, err: err, duration: time.Since(started)}
		}(index, entry)
	}
	waitGroup.Wait()

	seen := map[string]int{}
	failed := 0
	var firstErr error
	for index, entry := range entries {
		report := &response.Reports[index]
		if report.Status == "skipped" {
			continue
		}
		outcome := outcomes[index]
		report.DurationMs = outcome.duration.Milliseconds()
		if outcome.err != nil {
			normalized := normalizeResourceSearchError(outcome.err)
			failed++
			if firstErr == nil {
				firstErr = normalized
			}
			report.Status = "error"
			report.ErrorCode = resourceErrorCode(normalized)
			report.ErrorMessage = normalized.Error()
			continue
		}
		report.Status = "success"
		report.Count = len(outcome.candidates)
		for _, candidate := range outcome.candidates {
			source := entry.capability.CapabilityID
			if previous, ok := seen[candidate.key]; ok {
				existing := &response.Candidates[previous]
				if !slices.Contains(existing.Sources, source) {
					existing.Sources = append(existing.Sources, source)
				}
				existing.Title = cmp.Or(existing.Title, candidate.Title)
				existing.Size = cmp.Or(existing.Size, candidate.Size)
				existing.EpisodeRange = cmp.Or(existing.EpisodeRange, candidate.EpisodeRange)
				continue
			}
			seen[candidate.key] = len(response.Candidates)
			response.Candidates = append(response.Candidates, domain.ResourceSearchCandidate{
				Deferred:      candidate.Deferred,
				Type:          candidate.Type,
				URL:           candidate.URL,
				Sources:       []string{source},
				CloudClientID: candidate.CloudClientID,
				ShareURL:      candidate.ShareURL,
				Title:         candidate.Title,
				Size:          candidate.Size,
				EpisodeRange:  candidate.EpisodeRange,
				Raw:           candidate.Raw,
				Source:        source,
			})
		}
	}
	if len(response.Candidates) == 0 && failed == len(tasks) && firstErr != nil {
		return response, firstErr
	}
	return response, nil
}

func (m *Manager) invokeResourceSearch(ctx context.Context, pluginID string, params resourceSearchParams) ([]resourceCandidate, error) {
	if pluginID == "re0" && params.TMDBID == 0 && m.service != nil {
		if strings.TrimSpace(params.Query) == "" {
			return nil, nil
		}
		items, err := m.service.SearchMetadata(ctx, "tmdb", params.Query, 1)
		if err != nil {
			return nil, err
		}
		matchedID := int64(0)
		ambiguous := false
		for _, item := range items {
			if item.MediaType != params.MediaType || (params.Year != nil && (item.Year == nil || *item.Year != *params.Year)) {
				continue
			}
			if !strings.EqualFold(item.Title, params.Query) && !strings.EqualFold(item.OriginalTitle, params.Query) {
				continue
			}
			id, err := strconv.ParseInt(item.ExternalID, 10, 64)
			if err != nil || id <= 0 {
				continue
			}
			if matchedID != 0 && matchedID != id {
				ambiguous = true
				break
			}
			matchedID = id
		}
		if !ambiguous {
			params.TMDBID = matchedID
		}
	}
	raw, err := m.Invoke(ctx, pluginID, "resource.search", params)
	if err != nil {
		return nil, err
	}
	var envelope struct {
		Candidates []json.RawMessage `json:"candidates"`
		OK         *bool             `json:"ok"`
		Message    string            `json:"message"`
		Error      json.RawMessage   `json:"error"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return nil, domain.NewError("SEARCH_INVALID_RESPONSE", "资源来源插件返回结构无法解析。")
	}
	if envelope.OK != nil && !*envelope.OK {
		return nil, resourcePluginError(envelope.Error, envelope.Message)
	}
	if len(envelope.Error) > 0 && string(envelope.Error) != "null" {
		return nil, resourcePluginError(envelope.Error, envelope.Message)
	}
	output := make([]resourceCandidate, 0, len(envelope.Candidates))
	for _, item := range envelope.Candidates {
		// 逐条解码，兼容旧来源的大小文本及新契约的整数字节数。
		var input struct {
			resourceCandidate
			Size json.RawMessage `json:"size"`
		}
		if json.Unmarshal(item, &input) != nil {
			continue
		}
		candidate := input.resourceCandidate
		if len(input.Size) > 0 && json.Unmarshal(input.Size, &candidate.Size) != nil {
			size, err := strconv.ParseUint(string(input.Size), 10, 63)
			if err != nil {
				continue
			}
			candidate.Size = strconv.FormatUint(size, 10)
		}
		if deferred := candidate.Deferred; deferred != nil {
			if candidate.Title == "" || deferred.ID == "" || deferred.Points < 0 || deferred.Site == "" {
				continue
			}
			deferred.PluginID = pluginID
			deferred.Title = candidate.Title
			deferred.Episodes = candidate.EpisodeRange
			if deferred.Episodes == "" {
				deferred.Episodes = resourceEpisodeRange(candidate.Title)
			}
			deferred.Season = params.SeasonNumber
			deferred.MediaType = params.MediaType
			deferred.TMDBID = params.TMDBID
			if candidate.Type == "share" {
				if params.OfflineOnly || domain.FindCloudClient(candidate.CloudClientID) == nil ||
					(params.CloudClientIDs != nil && !slices.Contains(params.CloudClientIDs, candidate.CloudClientID)) {
					continue
				}
			} else if !params.OfflineOnly || (candidate.Type != "ed2k" && candidate.Type != "magnet") {
				continue
			}
			candidate.key = deferred.Key()
			deferred.Resolve = func(ctx context.Context) ([]string, error) { return m.resolveResource(ctx, deferred) }
			deferred.Report = func(ctx context.Context, success bool) { m.reportResource(ctx, deferred, success) }
			candidate.ShareURL, candidate.URL = "", ""
			output = append(output, candidate)
			continue
		}
		normalized, ok := normalizePluginResourceCandidate(candidate, params.CloudClientIDs)
		if ok && params.OfflineOnly == (normalized.Type != "share") {
			output = append(output, normalized)
		}
	}
	return output, nil
}

func resourcePluginError(raw json.RawMessage, fallback string) error {
	message := strings.TrimSpace(fallback)
	code := ""
	if len(raw) > 0 && string(raw) != "null" {
		var structured struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		if json.Unmarshal(raw, &structured) == nil {
			code = strings.TrimSpace(structured.Code)
			if strings.TrimSpace(structured.Message) != "" {
				message = strings.TrimSpace(structured.Message)
			}
		} else {
			var text string
			if json.Unmarshal(raw, &text) == nil && strings.TrimSpace(text) != "" {
				message = strings.TrimSpace(text)
			}
		}
	}
	if message == "" {
		message = "资源来源插件搜索失败。"
	}
	switch code {
	case "SEARCH_TIMEOUT", "SEARCH_UPSTREAM_ERROR", "SEARCH_INVALID_RESPONSE", "RATE_LIMITED", "TASK_CANCELLED":
		return domain.NewError(code, message)
	default:
		return domain.NewError("SEARCH_UPSTREAM_ERROR", message)
	}
}

func normalizePluginResourceCandidate(candidate resourceCandidate, allowed []string) (resourceCandidate, bool) {
	candidate.Type = strings.ToLower(strings.TrimSpace(candidate.Type))
	switch candidate.Type {
	case "ed2k", "magnet":
		link, err := offline.ParseLink(candidate.URL)
		if err != nil || link.Protocol != candidate.Type {
			return resourceCandidate{}, false
		}
		return offlineResourceCandidate(link, candidate), true
	case "", "share":
	default:
		return resourceCandidate{}, false
	}
	rawURL := strings.TrimSpace(candidate.ShareURL)
	if candidate.Type == "share" && strings.TrimSpace(candidate.URL) != "" {
		rawURL = strings.TrimSpace(candidate.URL)
	}
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return resourceCandidate{}, false
	}
	scheme := strings.ToLower(parsed.Scheme)
	if parsed.Host == "" || (scheme != "http" && scheme != "https") {
		return resourceCandidate{}, false
	}
	cloudClientID := detectResourceCloudClient(parsed.Hostname())
	if cloudClientID == "" {
		cloudClientID = strings.ToLower(strings.TrimSpace(candidate.CloudClientID))
	}
	if cloudClientID == "" || domain.FindCloudClient(cloudClientID) == nil {
		return resourceCandidate{}, false
	}
	if allowed != nil {
		found := false
		for _, item := range allowed {
			if item == cloudClientID {
				found = true
				break
			}
		}
		if !found {
			return resourceCandidate{}, false
		}
	}
	candidate.key = shareResourceKey(cloudClientID, rawURL)
	candidate.Type = "share"
	candidate.CloudClientID = cloudClientID
	candidate.URL = rawURL
	candidate.ShareURL = rawURL
	candidate.Title = strings.TrimSpace(candidate.Title)
	if candidate.Title == "" {
		candidate.Title = rawURL
	}
	candidate.Size = strings.TrimSpace(candidate.Size)
	candidate.EpisodeRange = strings.TrimSpace(candidate.EpisodeRange)
	if len(candidate.Raw) == 0 || string(candidate.Raw) == "null" || !json.Valid(candidate.Raw) {
		candidate.Raw = nil
	}
	return candidate, true
}

func offlineResourceCandidate(link offline.Link, candidate resourceCandidate) resourceCandidate {
	title := strings.TrimSpace(candidate.Title)
	if title == "" {
		title = link.Name
	}
	size := strings.TrimSpace(candidate.Size)
	if link.Size > 0 {
		size = strconv.FormatInt(link.Size, 10)
	}
	episodes := strings.TrimSpace(candidate.EpisodeRange)
	if episodes == "" {
		episodes = resourceEpisodeRange(title)
	}
	if episodes == "" && title != link.Name {
		episodes = resourceEpisodeRange(link.Name)
	}
	return resourceCandidate{
		Type: link.Protocol, URL: link.URL, key: link.Key,
		Title: title, Size: size, EpisodeRange: episodes,
	}
}

func normalizeResourceSearchError(err error) error {
	if err == nil {
		return nil
	}
	if appErr := domain.AsAppError(err); appErr != nil {
		switch appErr.Code {
		case "SEARCH_TIMEOUT", "SEARCH_UPSTREAM_ERROR", "SEARCH_INVALID_RESPONSE", "RATE_LIMITED", "TASK_CANCELLED":
			return appErr
		case "PLUGIN_WORKER_TIMEOUT":
			return domain.NewError("SEARCH_TIMEOUT", appErr.Message)
		case "PLUGIN_INVALID_REQUEST", "PLUGIN_INVALID_RESPONSE":
			return domain.NewError("SEARCH_INVALID_RESPONSE", appErr.Message)
		default:
			return domain.NewError("SEARCH_UPSTREAM_ERROR", appErr.Message)
		}
	}
	var hostErr *HostError
	if errors.As(err, &hostErr) {
		switch hostErr.Code {
		case "RATE_LIMITED":
			return domain.NewError("RATE_LIMITED", hostErr.Message)
		case "PLUGIN_WORKER_TIMEOUT":
			return domain.NewError("SEARCH_TIMEOUT", hostErr.Message)
		case "PLUGIN_INVALID_REQUEST", "PLUGIN_INVALID_RESPONSE":
			return domain.NewError("SEARCH_INVALID_RESPONSE", hostErr.Message)
		default:
			return domain.NewError("SEARCH_UPSTREAM_ERROR", hostErr.Message)
		}
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return domain.NewError("SEARCH_TIMEOUT", "资源来源搜索超时。")
	}
	if errors.Is(err, context.Canceled) {
		return domain.NewError("TASK_CANCELLED", "任务已停止。")
	}
	message := strings.TrimSpace(err.Error())
	lower := strings.ToLower(message)
	switch {
	case strings.Contains(lower, "timeout"), strings.Contains(lower, "deadline"):
		return domain.NewError("SEARCH_TIMEOUT", "资源来源搜索超时。")
	case strings.Contains(lower, "rate limit"), strings.Contains(lower, "too many request"):
		return domain.NewError("RATE_LIMITED", "资源来源请求过于频繁，请稍后重试。")
	case strings.Contains(lower, "json"), strings.Contains(lower, "unmarshal"), strings.Contains(lower, "decode"):
		return domain.NewError("SEARCH_INVALID_RESPONSE", "资源来源插件返回结构无法解析。")
	default:
		if message == "" {
			message = "资源来源搜索失败。"
		}
		return domain.NewError("SEARCH_UPSTREAM_ERROR", message)
	}
}

func resourceErrorCode(err error) string {
	if appErr := domain.AsAppError(err); appErr != nil {
		return appErr.Code
	}
	return "SEARCH_UPSTREAM_ERROR"
}

func (m *Manager) TestResource(ctx context.Context, pluginID string, params map[string]any) (ResourceTestResult, error) {
	row, err := m.store.GetPluginInstallation(ctx, pluginID)
	if err != nil {
		return ResourceTestResult{}, domain.NewError("PLUGIN_NOT_FOUND", "插件尚未安装。")
	}
	manifest, err := m.Manifest(*row)
	if err != nil {
		return ResourceTestResult{}, err
	}
	if manifest.Type != "resource-source" || !manifest.Permissions.ResourceSource || !manifest.HasCapability("resource-source") {
		return ResourceTestResult{}, domain.NewError("PLUGIN_NOT_SUPPORTED", "该插件没有资源来源能力。")
	}
	encoded, err := json.Marshal(params)
	if err != nil {
		return ResourceTestResult{}, domain.NewError("PLUGIN_INVALID_REQUEST", "测试参数不合法。")
	}
	var input resourceTestParams
	if len(encoded) > 0 && string(encoded) != "null" {
		if err := json.Unmarshal(encoded, &input); err != nil {
			return ResourceTestResult{}, domain.NewError("PLUGIN_INVALID_REQUEST", "测试参数不合法。")
		}
	}
	if isBuiltinPlugin(pluginID) {
		if input.CapabilityID != "" && input.CapabilityID != pluginID {
			return ResourceTestResult{}, domain.NewError("PLUGIN_NOT_SUPPORTED", "内置插件不支持该资源来源能力。")
		}
		return m.builtinResourceTest(ctx, pluginID, encoded)
	}
	raw, err := m.invoke(ctx, pluginID, "resource.test", input, true, input.Config, input.Secrets)
	if err != nil {
		normalized := normalizeResourceSearchError(err)
		return ResourceTestResult{OK: false, Message: normalized.Error()}, nil
	}
	var result ResourceTestResult
	if err := json.Unmarshal(raw, &result); err != nil {
		return ResourceTestResult{OK: false, Message: "插件返回内容无效。"}, nil
	}
	result.Message = strings.TrimSpace(result.Message)
	if result.Message == "" {
		if result.OK {
			result.Message = "连接成功"
		} else {
			result.Message = "连接失败"
		}
	}
	return result, nil
}

func (m *Manager) builtinResourceSearch(ctx context.Context, pluginID string, raw json.RawMessage) (json.RawMessage, error) {
	var params resourceSearchParams
	if len(raw) > 0 && string(raw) != "null" {
		if err := json.Unmarshal(raw, &params); err != nil {
			return nil, failBuiltin("PLUGIN_INVALID_REQUEST", "资源搜索参数不合法。")
		}
	}
	if params.CapabilityID != "" && params.CapabilityID != pluginID {
		return nil, failBuiltin("PLUGIN_NOT_SUPPORTED", "内置插件不支持该资源来源能力。")
	}
	if strings.TrimSpace(params.Query) == "" {
		return nil, failBuiltin("PLUGIN_INVALID_REQUEST", "搜索词不能为空。")
	}
	var candidates []resourceCandidate
	var err error
	switch pluginID {
	case pansouPluginID:
		baseURL, configErr := m.builtinResourceBaseURL(ctx, pluginID, nil)
		if configErr != nil {
			return nil, configErr
		}
		candidates, err = m.resource.searchPanSou(ctx, baseURL, params)
	case juyingPluginID:
		apiKey, secretErr := m.builtinResourceSecret(ctx, pluginID, "apiKey", nil)
		if secretErr != nil {
			return nil, secretErr
		}
		candidates, err = m.resource.searchJuying(ctx, apiKey, params)
	default:
		return nil, failBuiltin("PLUGIN_NOT_SUPPORTED", "内置插件不支持资源搜索。")
	}
	if err != nil {
		return nil, err
	}
	encoded, _ := json.Marshal(resourceSearchOutput{Candidates: candidates})
	return encoded, nil
}

func (m *Manager) builtinResourceTest(ctx context.Context, pluginID string, raw json.RawMessage) (ResourceTestResult, error) {
	var params resourceTestParams
	if len(raw) > 0 && string(raw) != "null" {
		if err := json.Unmarshal(raw, &params); err != nil {
			return ResourceTestResult{}, failBuiltin("PLUGIN_INVALID_REQUEST", "测试参数不合法。")
		}
	}
	switch pluginID {
	case pansouPluginID:
		baseURL, err := m.builtinResourceBaseURL(ctx, pluginID, params.Config)
		if err != nil {
			return ResourceTestResult{OK: false, Message: err.Error()}, nil
		}
		health, latency, err := m.resource.testPanSou(ctx, baseURL)
		if err != nil {
			return ResourceTestResult{OK: false, Message: normalizeResourceSearchError(err).Error()}, nil
		}
		details := map[string]any{
			"latencyMs": latency.Milliseconds(),
			"status":    health.Status,
			"plugins":   len(health.Plugins),
			"channels":  len(health.Channels),
		}
		if health.Status != "" && !strings.EqualFold(health.Status, "ok") {
			return ResourceTestResult{OK: false, Message: fmt.Sprintf("盘搜服务可达，但返回状态：%s。", health.Status), Details: details}, nil
		}
		return ResourceTestResult{OK: true, Message: "连接成功", Details: details}, nil
	case juyingPluginID:
		apiKey, err := m.builtinResourceSecret(ctx, pluginID, "apiKey", params.Secrets)
		if err != nil {
			return ResourceTestResult{OK: false, Message: err.Error()}, nil
		}
		results, latency, err := m.resource.testJuying(ctx, apiKey)
		if err != nil {
			return ResourceTestResult{OK: false, Message: normalizeResourceSearchError(err).Error()}, nil
		}
		return ResourceTestResult{OK: true, Message: "连接成功", Details: map[string]any{
			"latencyMs": latency.Milliseconds(), "results": results,
		}}, nil
	default:
		return ResourceTestResult{}, failBuiltin("PLUGIN_NOT_SUPPORTED", "内置插件不支持资源来源测试。")
	}
}

func (m *Manager) builtinResourceBaseURL(ctx context.Context, pluginID string, overrides map[string]any) (string, error) {
	values, err := m.builtinResourceValues(ctx, pluginID, overrides)
	if err != nil {
		return "", err
	}
	raw, _ := values["baseUrl"].(string)
	baseURL := strings.TrimSpace(raw)
	if baseURL == "" {
		return "", domain.NewError("VALIDATION_ERROR", "请填写盘搜地址。")
	}
	normalized, err := normalizeResourceURL(baseURL)
	if err != nil {
		return "", domain.NewError("VALIDATION_ERROR", "盘搜地址不合法。")
	}
	return normalized, nil
}

func (m *Manager) builtinResourceValues(ctx context.Context, pluginID string, overrides map[string]any) (map[string]any, error) {
	row, err := m.store.GetPluginInstallation(ctx, pluginID)
	if err != nil {
		return nil, failBuiltin("PLUGIN_NOT_INSTALLED", "插件尚未安装。")
	}
	manifest, err := m.Manifest(*row)
	if err != nil {
		return nil, err
	}
	values := map[string]any{}
	_ = json.Unmarshal([]byte(row.Config), &values)
	for _, field := range manifest.ConfigFields {
		if field.Secret {
			continue
		}
		if _, exists := values[field.Key]; !exists && field.DefaultValue != nil {
			values[field.Key] = field.DefaultValue
		}
	}
	for key, value := range overrides {
		values[key] = value
	}
	return values, nil
}

func (m *Manager) builtinResourceSecret(ctx context.Context, pluginID, key string, overrides map[string]string) (string, error) {
	if value, exists := overrides[key]; exists {
		return strings.TrimSpace(value), nil
	}
	encrypted, err := m.store.GetPluginSecret(ctx, pluginID, key)
	if err != nil || encrypted == "" {
		return "", nil
	}
	plain, err := domain.DecryptSecret(encrypted, m.encryptionKey)
	if err != nil {
		return "", nil
	}
	return strings.TrimSpace(plain), nil
}

func normalizeResourceURL(value string) (string, error) {
	text := strings.TrimSpace(value)
	if text == "" {
		return "", errors.New("empty URL")
	}
	if !strings.Contains(text, "://") {
		text = "https://" + text
	}
	parsed, err := url.Parse(text)
	if err != nil {
		return "", errors.New("invalid URL")
	}
	scheme := strings.ToLower(parsed.Scheme)
	if parsed.Host == "" || (scheme != "http" && scheme != "https") {
		return "", errors.New("invalid URL")
	}
	return strings.TrimRight(text, "/"), nil
}

func (r *resourceSourceRuntime) searchPanSou(ctx context.Context, baseURL string, params resourceSearchParams) ([]resourceCandidate, error) {
	baseURL, err := normalizeResourceURL(baseURL)
	if err != nil {
		return nil, domain.NewError("VALIDATION_ERROR", "盘搜地址不合法。")
	}
	if params.CloudClientIDs != nil && len(params.CloudClientIDs) == 0 {
		return []resourceCandidate{}, nil
	}
	slot := r.panSouSlot(baseURL)
	if err := acquireResourceSlot(ctx, slot); err != nil {
		return nil, err
	}
	defer releaseResourceSlot(slot)

	maxPolls := r.pansouMaxPolls
	if maxPolls <= 0 {
		maxPolls = defaultPanSouMaxPolls
	}
	latest := []resourceCandidate{}
	previousFingerprint := ""
	for poll := 0; poll < maxPolls; poll++ {
		items, err := r.panSouRequest(ctx, baseURL, strings.TrimSpace(params.Query))
		if err != nil {
			return nil, err
		}
		current := filterResourceCandidates(normalizePanSouItems(items), params)
		fingerprint := resourceCandidateFingerprint(current)
		if poll > 0 && len(current) > 0 && fingerprint == previousFingerprint {
			latest = current
			break
		}
		previousFingerprint = fingerprint
		latest = current
		if poll < maxPolls-1 {
			if err := r.sleep(ctx, r.pansouPollWait); err != nil {
				return nil, err
			}
		}
	}
	return latest, nil
}

func (r *resourceSourceRuntime) panSouRequest(ctx context.Context, baseURL, query string) ([]panSouItem, error) {
	body, _ := json.Marshal(map[string]any{
		"kw": query, "res": "merged_by_type", "src": "all", "refresh": false,
	})
	requestCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(requestCtx, http.MethodPost, baseURL+"/api/search", strings.NewReader(string(body)))
	if err != nil {
		return nil, domain.NewError("SEARCH_UPSTREAM_ERROR", "盘搜地址不合法。")
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	response, err := r.client.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if requestCtx.Err() != nil {
			return nil, domain.NewError("SEARCH_TIMEOUT", "PanSou 搜索超时。")
		}
		return nil, domain.NewError("SEARCH_UPSTREAM_ERROR", "无法连接 PanSou。")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, domain.NewError("SEARCH_UPSTREAM_ERROR", fmt.Sprintf("PanSou 返回 HTTP %d。", response.StatusCode))
	}
	var payload struct {
		Code    *int   `json:"code"`
		Message string `json:"message"`
		Data    struct {
			MergedByType map[string][]panSouItem `json:"merged_by_type"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 8<<20)).Decode(&payload); err != nil {
		return nil, domain.NewError("SEARCH_INVALID_RESPONSE", "PanSou 返回结构无法解析。")
	}
	if payload.Code != nil && *payload.Code != 0 {
		message := strings.TrimSpace(payload.Message)
		if message == "" {
			message = "PanSou 搜索失败。"
		}
		return nil, domain.NewError("SEARCH_UPSTREAM_ERROR", message)
	}
	items := make([]panSouItem, 0)
	for _, bucket := range payload.Data.MergedByType {
		items = append(items, bucket...)
	}
	return items, nil
}

type panSouItem struct {
	URL      string   `json:"url"`
	Password string   `json:"pwd"`
	Note     string   `json:"note"`
	Datetime string   `json:"datetime"`
	Source   string   `json:"source"`
	Images   []string `json:"images"`
}

func normalizePanSouItems(items []panSouItem) []resourceCandidate {
	output := make([]resourceCandidate, 0, len(items))
	for _, item := range items {
		rawURL := strings.TrimSpace(item.URL)
		if link, err := offline.ParseLink(rawURL); err == nil {
			output = append(output, offlineResourceCandidate(link, resourceCandidate{Title: item.Note}))
			continue
		}
		parsed, err := url.Parse(rawURL)
		if err != nil {
			continue
		}
		scheme := strings.ToLower(parsed.Scheme)
		if parsed.Host == "" || (scheme != "http" && scheme != "https") {
			continue
		}
		cloudClientID := detectResourceCloudClient(parsed.Hostname())
		if cloudClientID == "" {
			continue
		}
		rawURL = attachResourceAccessCode(rawURL, item.Password)
		title := strings.TrimSpace(item.Note)
		if title == "" {
			title = rawURL
		}
		raw, _ := json.Marshal(item)
		output = append(output, resourceCandidate{
			Type: "share", URL: rawURL, key: shareResourceKey(cloudClientID, rawURL),
			CloudClientID: cloudClientID,
			ShareURL:      rawURL,
			Title:         title,
			Size:          resourceSizeText(title),
			EpisodeRange:  resourceEpisodeRange(title),
			Raw:           raw,
		})
	}
	return output
}

func (r *resourceSourceRuntime) testPanSou(ctx context.Context, baseURL string) (panSouHealth, time.Duration, error) {
	started := r.now()
	requestCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(requestCtx, http.MethodGet, baseURL+"/api/health", nil)
	if err != nil {
		return panSouHealth{}, 0, domain.NewError("VALIDATION_ERROR", "盘搜地址不合法。")
	}
	response, err := r.client.Do(request)
	if err != nil {
		if requestCtx.Err() != nil {
			return panSouHealth{}, r.now().Sub(started), domain.NewError("SEARCH_TIMEOUT", "PanSou 健康检查超时。")
		}
		return panSouHealth{}, r.now().Sub(started), domain.NewError("SEARCH_UPSTREAM_ERROR", "PanSou 健康检查失败。")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return panSouHealth{}, r.now().Sub(started), domain.NewError("SEARCH_UPSTREAM_ERROR", fmt.Sprintf("PanSou 健康检查返回 HTTP %d。", response.StatusCode))
	}
	var health panSouHealth
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&health); err != nil {
		return panSouHealth{}, r.now().Sub(started), domain.NewError("SEARCH_INVALID_RESPONSE", "PanSou 健康检查返回结构无法解析。")
	}
	return health, r.now().Sub(started), nil
}

type panSouHealth struct {
	Status   string `json:"status"`
	Plugins  []any  `json:"plugins"`
	Channels []any  `json:"channels"`
}

func (r *resourceSourceRuntime) searchJuying(ctx context.Context, apiKey string, params resourceSearchParams) ([]resourceCandidate, error) {
	if strings.TrimSpace(apiKey) == "" {
		return nil, domain.NewError("SEARCH_UPSTREAM_ERROR", "尚未配置聚影 API Key。")
	}
	if params.CloudClientIDs != nil && len(params.CloudClientIDs) == 0 {
		return []resourceCandidate{}, nil
	}
	query := strings.TrimSpace(params.Query)
	cacheKey := query + "\x00" + params.MediaType + "\x00" + domain.HashString(strings.TrimSpace(apiKey))
	if cached, ok := r.juyingCacheGet(cacheKey); ok {
		return filterResourceCandidates(cached, params), nil
	}
	if err := acquireResourceSlot(ctx, r.juyingConcurrency); err != nil {
		return nil, err
	}
	defer releaseResourceSlot(r.juyingConcurrency)
	if cached, ok := r.juyingCacheGet(cacheKey); ok {
		return filterResourceCandidates(cached, params), nil
	}
	candidates, err := r.fetchJuying(ctx, apiKey, query, params.MediaType)
	if err != nil {
		return nil, err
	}
	r.juyingCacheSet(cacheKey, candidates)
	return filterResourceCandidates(candidates, params), nil
}

func (r *resourceSourceRuntime) fetchJuying(ctx context.Context, apiKey, query, mediaType string) ([]resourceCandidate, error) {
	var moviesPayload juyingMoviesResponse
	values := url.Values{"q": {query}, "page_size": {"20"}}
	if err := r.juyingGet(ctx, apiKey, "/api/read/v1/movies/", values, &moviesPayload); err != nil {
		return nil, err
	}
	if err := juyingPayloadError(moviesPayload.Status, moviesPayload.Code, moviesPayload.Message); err != nil {
		return nil, err
	}
	movies := selectJuyingMovies(moviesPayload.Results, mediaType, query)
	output := make([]resourceCandidate, 0)
	for _, movie := range movies {
		var resourcesPayload juyingResourcesResponse
		values := url.Values{"page_size": {"50"}}
		path := fmt.Sprintf("/api/read/v1/movie/%d/resources/", movie.ID)
		if err := r.juyingGet(ctx, apiKey, path, values, &resourcesPayload); err != nil {
			return nil, err
		}
		if err := juyingPayloadError(resourcesPayload.Status, resourcesPayload.Code, resourcesPayload.Message); err != nil {
			return nil, err
		}
		for _, resource := range resourcesPayload.Resources {
			if candidate, ok := normalizeJuyingResource(movie, resource); ok {
				output = append(output, candidate)
			}
		}
	}
	return dedupeResourceCandidates(output), nil
}

func (r *resourceSourceRuntime) testJuying(ctx context.Context, apiKey string) (int, time.Duration, error) {
	if strings.TrimSpace(apiKey) == "" {
		return 0, 0, domain.NewError("VALIDATION_ERROR", "请填写聚影 API Key。")
	}
	if err := acquireResourceSlot(ctx, r.juyingConcurrency); err != nil {
		return 0, 0, err
	}
	defer releaseResourceSlot(r.juyingConcurrency)
	started := r.now()
	var payload juyingMoviesResponse
	values := url.Values{"q": {"测试"}, "page_size": {"1"}}
	if err := r.juyingGet(ctx, apiKey, "/api/read/v1/movies/", values, &payload); err != nil {
		return 0, r.now().Sub(started), err
	}
	if err := juyingPayloadError(payload.Status, payload.Code, payload.Message); err != nil {
		return 0, r.now().Sub(started), err
	}
	return len(payload.Results), r.now().Sub(started), nil
}

func (r *resourceSourceRuntime) juyingGet(ctx context.Context, apiKey, path string, values url.Values, target any) error {
	if err := r.juyingLimiter.wait(ctx, r.now, r.sleep); err != nil {
		return err
	}
	requestCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	baseURL := strings.TrimRight(strings.TrimSpace(r.juyingBaseURL), "/")
	if baseURL == "" {
		baseURL = juyingDefaultBaseURL
	}
	address := baseURL + path
	if len(values) > 0 {
		address += "?" + values.Encode()
	}
	request, err := http.NewRequestWithContext(requestCtx, http.MethodGet, address, nil)
	if err != nil {
		return domain.NewError("SEARCH_UPSTREAM_ERROR", "聚影地址不合法。")
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("X-API-Key", strings.TrimSpace(apiKey))
	response, err := r.juyingClient.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if requestCtx.Err() != nil {
			return domain.NewError("SEARCH_TIMEOUT", "聚影搜索超时。")
		}
		return domain.NewError("SEARCH_UPSTREAM_ERROR", "无法连接聚影。")
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	if err != nil {
		return domain.NewError("SEARCH_UPSTREAM_ERROR", "读取聚影响应失败。")
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var failure struct {
			Status  string `json:"status"`
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		_ = json.Unmarshal(body, &failure)
		return juyingStatusError(response.StatusCode, failure.Code, failure.Message)
	}
	if err := json.Unmarshal(body, target); err != nil {
		return domain.NewError("SEARCH_INVALID_RESPONSE", "聚影返回结构无法解析。")
	}
	return nil
}

func juyingPayloadError(status, code, message string) error {
	if strings.EqualFold(strings.TrimSpace(status), "error") {
		return juyingStatusError(http.StatusBadGateway, code, message)
	}
	return nil
}

func juyingStatusError(status int, code, message string) error {
	code = strings.ToLower(strings.TrimSpace(code))
	message = strings.TrimSpace(message)
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden || code == "invalid_api_key":
		if message == "" {
			message = "聚影 API Key 无效或已撤销，请更新配置。"
		}
		return domain.NewError("SEARCH_UPSTREAM_ERROR", message)
	case status == http.StatusTooManyRequests:
		if message == "" {
			message = "聚影请求过于频繁，请稍后重试。"
		}
		return domain.NewError("RATE_LIMITED", message)
	default:
		if message == "" {
			message = fmt.Sprintf("聚影返回 HTTP %d。", status)
		}
		return domain.NewError("SEARCH_UPSTREAM_ERROR", message)
	}
}

type juyingMovie struct {
	ID            int64  `json:"id"`
	Title         string `json:"title"`
	MovieType     string `json:"movie_type"`
	TMDBMediaType string `json:"tmdb_media_type"`
	ReleaseYear   *int   `json:"release_year"`
	Year          *int   `json:"year"`
	ResourceCount int    `json:"resource_count"`
}

type juyingResource struct {
	ID             int64    `json:"id"`
	ResourceType   string   `json:"resource_type"`
	ShareLink      string   `json:"share_link"`
	ExtractionCode string   `json:"extraction_code"`
	LinkExposed    *bool    `json:"link_exposed"`
	FileSize       string   `json:"file_size"`
	Resolution     string   `json:"resolution"`
	MatchScore     *float64 `json:"match_score"`
	AddedAt        *string  `json:"added_at"`
}

type juyingMoviesResponse struct {
	Status  string        `json:"status"`
	Code    string        `json:"code"`
	Message string        `json:"message"`
	Results []juyingMovie `json:"results"`
}

type juyingResourcesResponse struct {
	Status    string           `json:"status"`
	Code      string           `json:"code"`
	Message   string           `json:"message"`
	Resources []juyingResource `json:"resources"`
}

func selectJuyingMovies(movies []juyingMovie, mediaType, query string) []juyingMovie {
	matches := make([]juyingMovie, 0, len(movies))
	for _, movie := range movies {
		if movie.ID <= 0 || strings.TrimSpace(movie.Title) == "" {
			continue
		}
		if !juyingMovieTypeMatches(movie, mediaType) {
			continue
		}
		if !juyingTitleMatches(movie.Title, query) {
			continue
		}
		matches = append(matches, movie)
	}
	sort.SliceStable(matches, func(i, j int) bool {
		return juyingMovieScore(matches[i], query) > juyingMovieScore(matches[j], query)
	})
	if len(matches) > 3 {
		matches = matches[:3]
	}
	return matches
}

func juyingMovieScore(movie juyingMovie, query string) int {
	score := 0
	movieTitle := normalizeResourceMatchText(movie.Title)
	for _, candidate := range juyingQueryTitles(query) {
		normalized := normalizeResourceMatchText(candidate)
		if normalized != "" && movieTitle == normalized {
			score += 100
			break
		}
	}
	score += min(movie.ResourceCount, 20)
	return score
}

func juyingMovieTypeMatches(movie juyingMovie, mediaType string) bool {
	mediaType = strings.ToLower(strings.TrimSpace(mediaType))
	if mediaType == "" {
		return true
	}
	tmdbType := strings.ToLower(strings.TrimSpace(movie.TMDBMediaType))
	if tmdbType == "movie" || tmdbType == "tv" {
		return tmdbType == mediaType
	}
	movieType := strings.ToLower(strings.TrimSpace(movie.MovieType))
	if mediaType == "tv" {
		return movieType == "tv" || movieType == "anime"
	}
	return movieType == "movie" || movieType == "doc"
}

func juyingTitleMatches(title, query string) bool {
	movieTitle := normalizeResourceMatchText(title)
	if len([]rune(movieTitle)) < 2 {
		return false
	}
	for _, candidate := range juyingQueryTitles(query) {
		normalized := normalizeResourceMatchText(candidate)
		if len([]rune(normalized)) >= 2 && strings.Contains(movieTitle, normalized) {
			return true
		}
	}
	return false
}

func juyingQueryTitles(query string) []string {
	query = strings.TrimSpace(query)
	if query == "" {
		return nil
	}
	output := []string{query}
	stripped := juyingCompactQualifier.ReplaceAllString(query, " ")
	stripped = juyingSeasonQualifier.ReplaceAllString(stripped, " ")
	stripped = juyingEpisodeQualifier.ReplaceAllString(stripped, " ")
	stripped = juyingPackQualifier.ReplaceAllString(stripped, " ")
	stripped = juyingYearQualifier.ReplaceAllString(stripped, " ")
	stripped = strings.Join(strings.Fields(stripped), " ")
	if stripped != "" && stripped != query {
		output = append(output, stripped)
	}
	return output
}

func normalizeResourceMatchText(value string) string {
	var builder strings.Builder
	for _, r := range strings.ToLower(value) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			builder.WriteRune(r)
		}
	}
	return builder.String()
}

func normalizeJuyingResource(movie juyingMovie, resource juyingResource) (resourceCandidate, bool) {
	rawURL := strings.TrimSpace(resource.ShareLink)
	if rawURL == "" || (resource.LinkExposed != nil && !*resource.LinkExposed) {
		return resourceCandidate{}, false
	}
	if link, err := offline.ParseLink(rawURL); err == nil {
		declared := strings.ToLower(strings.TrimSpace(resource.ResourceType))
		if (declared == "ed2k" || declared == "magnet") && link.Protocol != declared {
			return resourceCandidate{}, false
		}
		parts := []string{strings.TrimSpace(movie.Title)}
		if resolution := strings.TrimSpace(resource.Resolution); resolution != "" {
			parts = append(parts, strings.ToUpper(resolution))
		}
		if size := strings.TrimSpace(resource.FileSize); size != "" {
			parts = append(parts, size)
		}
		return offlineResourceCandidate(link, resourceCandidate{Title: strings.Join(nonEmptyStrings(parts), " ")}), true
	}
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return resourceCandidate{}, false
	}
	scheme := strings.ToLower(parsed.Scheme)
	if parsed.Host == "" || (scheme != "http" && scheme != "https") {
		return resourceCandidate{}, false
	}
	cloudClientID := detectResourceCloudClient(parsed.Hostname())
	if cloudClientID == "" {
		return resourceCandidate{}, false
	}
	rawURL = attachResourceAccessCode(rawURL, resource.ExtractionCode)
	parts := []string{strings.TrimSpace(movie.Title)}
	if resolution := strings.TrimSpace(resource.Resolution); resolution != "" {
		parts = append(parts, strings.ToUpper(resolution))
	}
	if size := strings.TrimSpace(resource.FileSize); size != "" {
		parts = append(parts, size)
	}
	title := strings.Join(nonEmptyStrings(parts), " ")
	if title == "" {
		return resourceCandidate{}, false
	}
	raw, _ := json.Marshal(map[string]any{
		"source": "juying", "movieId": movie.ID, "resourceId": resource.ID,
		"resourceType": resource.ResourceType, "resolution": resource.Resolution,
		"matchScore": resource.MatchScore, "addedAt": resource.AddedAt,
	})
	return resourceCandidate{
		CloudClientID: cloudClientID,
		ShareURL:      rawURL,
		Title:         title,
		Size:          strings.TrimSpace(resource.FileSize),
		EpisodeRange:  resourceEpisodeRange(title),
		Raw:           raw,
	}, true
}

func nonEmptyStrings(values []string) []string {
	output := make([]string, 0, len(values))
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			output = append(output, value)
		}
	}
	return output
}

func attachResourceAccessCode(rawURL, accessCode string) string {
	accessCode = strings.TrimSpace(accessCode)
	if accessCode == "" {
		return rawURL
	}
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return rawURL
	}
	query := parsed.Query()
	for _, key := range []string{"pwd", "pass" + "word", "code"} {
		if strings.TrimSpace(query.Get(key)) != "" {
			return rawURL
		}
	}
	query.Set("pwd", accessCode)
	parsed.RawQuery = query.Encode()
	return parsed.String()
}

func detectResourceCloudClient(host string) string {
	host = strings.ToLower(strings.TrimSpace(host))
	for _, definition := range domain.CloudClientDefinitions() {
		for _, shareHost := range definition.ShareHosts {
			if host == shareHost || strings.HasSuffix(host, "."+shareHost) {
				return definition.ID
			}
		}
	}
	return ""
}

func shareResourceKey(clientID, rawURL string) string {
	return clientID + "\x00" + canonicalShareKey(rawURL)
}

func canonicalShareKey(rawURL string) string {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return strings.TrimSpace(rawURL)
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	parsed.Host = strings.ToLower(parsed.Host)
	parsed.Fragment = ""
	query := parsed.Query()
	for _, key := range []string{"pwd", "pass" + "word", "code"} {
		query.Del(key)
	}
	parsed.RawQuery = query.Encode()
	parsed.Path = strings.TrimRight(parsed.Path, "/")
	return parsed.String()
}

func resourceCandidateFingerprint(candidates []resourceCandidate) string {
	keys := make([]string, 0, len(candidates))
	for _, candidate := range candidates {
		keys = append(keys, candidate.key)
	}
	sort.Strings(keys)
	return strings.Join(keys, "|")
}

func filterResourceCandidates(candidates []resourceCandidate, params resourceSearchParams) []resourceCandidate {
	output := make([]resourceCandidate, 0, len(candidates))
	for _, candidate := range candidates {
		if candidate.Type == "ed2k" || candidate.Type == "magnet" {
			if params.OfflineOnly {
				output = append(output, candidate)
			}
		} else if !params.OfflineOnly && (params.CloudClientIDs == nil || slices.Contains(params.CloudClientIDs, candidate.CloudClientID)) {
			output = append(output, candidate)
		}
	}
	return output
}

func dedupeResourceCandidates(candidates []resourceCandidate) []resourceCandidate {
	seen := map[string]bool{}
	output := make([]resourceCandidate, 0, len(candidates))
	for _, candidate := range candidates {
		key := candidate.key
		if key == "" {
			key = shareResourceKey(candidate.CloudClientID, candidate.ShareURL)
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		output = append(output, candidate)
	}
	return output
}

func resourceSizeText(value string) string {
	match := resourceSizePattern.FindStringSubmatch(value)
	if match == nil {
		return ""
	}
	return strings.TrimSpace(match[0])
}

func resourceEpisodeRange(value string) string {
	if parsed := domain.ParseEpisodeRange(value); parsed != nil {
		return *parsed
	}
	return ""
}

func (r *resourceSourceRuntime) juyingCacheGet(key string) ([]resourceCandidate, bool) {
	r.juyingCacheMu.Lock()
	defer r.juyingCacheMu.Unlock()
	entry, ok := r.juyingCache[key]
	if !ok {
		return nil, false
	}
	if !entry.expiresAt.After(r.now()) {
		delete(r.juyingCache, key)
		return nil, false
	}
	return entry.candidates, true
}

func (r *resourceSourceRuntime) juyingCacheSet(key string, candidates []resourceCandidate) {
	if r.juyingCacheTTL <= 0 {
		return
	}
	r.juyingCacheMu.Lock()
	defer r.juyingCacheMu.Unlock()
	if len(r.juyingCache) >= 50 {
		for existing := range r.juyingCache {
			delete(r.juyingCache, existing)
			break
		}
	}
	copied := append([]resourceCandidate(nil), candidates...)
	r.juyingCache[key] = juyingCacheEntry{
		expiresAt: r.now().Add(r.juyingCacheTTL), candidates: copied,
	}
}
