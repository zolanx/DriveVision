package domain

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path"
	"strings"
	"time"
)

type ImportMatchCandidate struct {
	MetadataSource string `json:"metadataSource"`
	ExternalID     string `json:"externalId"`
	MediaType      string `json:"mediaType"`
	Title          string `json:"title"`
	OriginalTitle  string `json:"originalTitle"`
	Year           *int   `json:"year"`
	Overview       string `json:"overview,omitempty"`
}

type ImportMatchResult struct {
	Matched    bool
	Mode       string
	Candidate  *ImportMatchCandidate
	Candidates []ImportMatchCandidate
	Reason     string
}

type ImportMatchSource struct {
	FileName   string
	FolderName string
	FolderPath string
}

func (s *Service) importSearchMetadata(ctx context.Context, query string) ([]MetadataSummary, error) {
	if s.ImportSearchMetadata != nil {
		return s.ImportSearchMetadata(ctx, query)
	}
	return s.SearchMetadata(ctx, "tmdb", query, 1)
}

func (s *Service) importMetadataDetail(ctx context.Context, mediaType, externalID string) (*MetadataDetail, error) {
	if s.ImportMetadataDetail != nil {
		return s.ImportMetadataDetail(ctx, mediaType, externalID)
	}
	return s.MetadataDetail(ctx, "tmdb", mediaType, externalID)
}

func (s *Service) importMetadataSeason(ctx context.Context, externalID string, seasonNumber int) ([]MetadataEpisode, error) {
	if s.ImportMetadataSeason != nil {
		return s.ImportMetadataSeason(ctx, externalID, seasonNumber)
	}
	return s.MetadataSeason(ctx, "tmdb", externalID, seasonNumber)
}

func (s *Service) matchImportWork(ctx context.Context, parsed ImportWorkKey, source ImportMatchSource) ImportMatchResult {
	candidates := []ImportMatchCandidate{}
	baseReason := "确定性匹配未命中"
	queries := parsed.titleQueries()
	if len(queries) == 0 {
		baseReason = "文件名未解析出可靠作品名"
	} else {
		var searchErr error
		seen := map[string]bool{}
		for _, query := range queries {
			summaries, err := s.importSearchMetadata(ctx, query)
			if err != nil {
				searchErr = err
				continue
			}
			for _, candidate := range summariesToImportCandidates(summaries) {
				key := candidate.MetadataSource + "|" + candidate.MediaType + "|" + candidate.ExternalID
				if seen[key] {
					continue
				}
				seen[key] = true
				candidates = append(candidates, candidate)
			}
		}
		if len(candidates) == 0 && searchErr != nil {
			return ImportMatchResult{Reason: "TMDB 查询失败：" + searchErr.Error()}
		}
	}
	// AI 优先：模型可用时由模型提出检索词并在宿主查到的真实候选中判定作品。
	result := s.aiImportMatch(ctx, parsed, source, candidates, baseReason)
	if result.Matched {
		return result
	}
	// 模型未配置、调用失败或未确认时退回确定性精确匹配。
	if matched, candidate, reason := deterministicImportMatch(parsed, result.Candidates); matched {
		return ImportMatchResult{Matched: true, Mode: "deterministic", Candidate: candidate, Candidates: result.Candidates, Reason: reason}
	} else if reason != "" && !strings.Contains(result.Reason, reason) {
		if result.Reason == "" {
			result.Reason = reason
		} else {
			result.Reason = reason + "；" + result.Reason
		}
	}
	return result
}

func hasUsableImportTitle(title string) bool {
	return len([]rune(normalizeForMatch(title))) >= 2
}

// titleQueries returns the parsed title plus any alternate titles worth searching, de-duplicated.
func (key ImportWorkKey) titleQueries() []string {
	queries := make([]string, 0, 1+len(key.AltTitles))
	seen := map[string]bool{}
	for _, title := range append([]string{key.Title}, key.AltTitles...) {
		if !hasUsableImportTitle(title) {
			continue
		}
		normalized := normalizeForMatch(title)
		if seen[normalized] {
			continue
		}
		seen[normalized] = true
		queries = append(queries, strings.TrimSpace(title))
	}
	return queries
}

func deterministicImportMatch(parsed ImportWorkKey, candidates []ImportMatchCandidate) (bool, *ImportMatchCandidate, string) {
	queries := map[string]bool{}
	for _, title := range parsed.titleQueries() {
		queries[normalizeForMatch(title)] = true
	}
	if len(queries) == 0 {
		return false, nil, "文件名无法解析出作品名"
	}
	matches := make([]ImportMatchCandidate, 0)
	for _, candidate := range candidates {
		if parsed.MediaType != "" && candidate.MediaType != parsed.MediaType {
			continue
		}
		if parsed.Year != nil && (candidate.Year == nil || *candidate.Year != *parsed.Year) {
			continue
		}
		if !queries[normalizeForMatch(candidate.Title)] && !queries[normalizeForMatch(candidate.OriginalTitle)] {
			continue
		}
		matches = append(matches, candidate)
	}
	if len(matches) == 1 {
		selected := matches[0]
		return true, &selected, "标题与 TMDB 精确匹配"
	}
	if len(matches) > 1 {
		return false, nil, "存在多个同名候选，需人工确认"
	}
	return false, nil, ""
}

func summariesToImportCandidates(summaries []MetadataSummary) []ImportMatchCandidate {
	seen := map[string]bool{}
	output := make([]ImportMatchCandidate, 0, len(summaries))
	for _, summary := range summaries {
		source := summary.Source
		if source == "" {
			source = "tmdb"
		}
		key := source + "|" + summary.MediaType + "|" + summary.ExternalID
		if seen[key] {
			continue
		}
		seen[key] = true
		output = append(output, ImportMatchCandidate{
			MetadataSource: source, ExternalID: summary.ExternalID, MediaType: summary.MediaType,
			Title: summary.Title, OriginalTitle: summary.OriginalTitle, Year: summary.Year, Overview: summary.Overview,
		})
	}
	return output
}

func importMatchSourcePayload(parsed ImportWorkKey, source ImportMatchSource) map[string]any {
	fileName := strings.TrimSpace(source.FileName)
	if fileName == "" {
		fileName = parsed.Title
	}
	folderName := strings.TrimSpace(source.FolderName)
	folderPath := strings.TrimSpace(source.FolderPath)
	if folderPath == "" {
		folderPath = folderName
	}
	if folderName == "" {
		folderName = cleanImportFolderTitle(folderPath)
	}
	return map[string]any{
		"fileName":      truncateText(fileName, 240),
		"folderName":    truncateText(folderName, 240),
		"folderPath":    truncateText(folderPath, 480),
		"year":          parsed.Year,
		"mediaType":     parsed.MediaType,
		"seasonNumber":  parsed.SeasonNumber,
		"episodeNumber": parsed.EpisodeNumber,
	}
}

func decodeImportQueries(content string) ([]string, error) {
	var payload struct {
		Queries []string `json:"queries"`
	}
	if err := json.Unmarshal([]byte(content), &payload); err == nil {
		return payload.Queries, nil
	}
	var list []string
	if err := json.Unmarshal([]byte(content), &list); err == nil {
		return list, nil
	}
	return nil, fmt.Errorf("检索词不是有效 JSON")
}

func importMatchFolderPath(filePath, rootPath string) string {
	directory := pathDir(filePath)
	root := strings.Trim(strings.TrimSpace(rootPath), "/")
	current := strings.Trim(strings.TrimSpace(directory), "/")
	if root == "" {
		return current
	}
	if current == root || strings.HasPrefix(current, root+"/") {
		rootName := path.Base("/" + root)
		relative := strings.Trim(strings.TrimPrefix(current, root), "/")
		if relative == "" {
			return rootName
		}
		return rootName + "/" + relative
	}
	return path.Base(directory)
}

func (s *Service) aiImportMatch(ctx context.Context, parsed ImportWorkKey, source ImportMatchSource, base []ImportMatchCandidate, baseReason string) ImportMatchResult {
	settings, err := s.GetSettings(ctx)
	if err != nil {
		return ImportMatchResult{Candidates: base, Reason: baseReason + "；读取模型配置失败"}
	}
	model, ok := activeAgentModel(settings)
	if !ok {
		return ImportMatchResult{Candidates: base, Reason: baseReason + "；未配置可用模型，已保留为待处理"}
	}
	client := s.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 60 * time.Second}
	}
	sanitized := importMatchSourcePayload(parsed, source)
	encodedInput, _ := json.Marshal(sanitized)
	queryPrompt := "根据以下脱敏后的原始文件名、所在目录名和目录路径，推断影视作品名，并提出 1 到 4 个用于在 TMDB 检索影视作品的搜索词。文件名可能使用拼音首字母、谐音或规避词；不要只依赖程序解析出的片名。只返回 JSON：{\"queries\":[\"...\"]}。\n" + string(encodedInput)
	content, err := callImportModelJSON(ctx, client, model, queryPrompt)
	if err != nil {
		return ImportMatchResult{Candidates: base, Reason: baseReason + "；AI 提词失败：" + err.Error()}
	}
	queries, err := decodeImportQueries(content)
	if err != nil {
		return ImportMatchResult{Candidates: base, Reason: baseReason + "；AI 返回的检索词无法解析"}
	}
	pool := make([]ImportMatchCandidate, 0, 12)
	seen := map[string]bool{}
	appendCandidates := func(items []ImportMatchCandidate) {
		for _, candidate := range items {
			key := candidate.MetadataSource + "|" + candidate.MediaType + "|" + candidate.ExternalID
			if seen[key] || len(pool) >= 12 {
				continue
			}
			seen[key] = true
			pool = append(pool, candidate)
		}
	}
	validQueries := 0
	for index, query := range queries {
		if index >= 4 {
			break
		}
		query = strings.TrimSpace(query)
		if query == "" || len([]rune(query)) > 80 {
			continue
		}
		validQueries++
		summaries, searchErr := s.importSearchMetadata(ctx, query)
		if searchErr != nil {
			continue
		}
		appendCandidates(summariesToImportCandidates(summaries))
	}
	if validQueries == 0 {
		return ImportMatchResult{Candidates: base, Reason: baseReason + "；AI 未返回可用检索词"}
	}
	appendCandidates(base)
	if len(pool) == 0 {
		return ImportMatchResult{Candidates: pool, Reason: baseReason + "；AI 提词后未找到 TMDB 候选"}
	}
	judgeCandidates := make([]map[string]any, 0, len(pool))
	for index, candidate := range pool {
		overview := truncateText(candidate.Overview, 160)
		judgeCandidates = append(judgeCandidates, map[string]any{
			"index": index, "mediaType": candidate.MediaType, "tmdbId": candidate.ExternalID,
			"title": candidate.Title, "originalTitle": candidate.OriginalTitle, "year": candidate.Year, "overview": overview,
		})
	}
	judgeInput, _ := json.Marshal(map[string]any{"file": sanitized, "candidates": judgeCandidates})
	judgePrompt := "判断原始文件名和目录路径对应哪一部 TMDB 候选作品。只能从给定候选中选择；不确定或没有合适候选时 selectedIndex 填 -1 且 certain 填 false。只返回 JSON：{\"selectedIndex\":0,\"certain\":true,\"reason\":\"简短原因\"}。\n" + string(judgeInput)
	judgeContent, err := callImportModelJSON(ctx, client, model, judgePrompt)
	if err != nil {
		return ImportMatchResult{Candidates: pool, Reason: baseReason + "；AI 判断失败：" + err.Error()}
	}
	var judgment struct {
		SelectedIndex int    `json:"selectedIndex"`
		Certain       bool   `json:"certain"`
		Reason        string `json:"reason"`
	}
	if err := json.Unmarshal([]byte(judgeContent), &judgment); err != nil {
		return ImportMatchResult{Candidates: pool, Reason: baseReason + "；AI 判断结果无法解析"}
	}
	reason := truncateText(judgment.Reason, 120)
	if reason == "" {
		reason = "AI 未给出原因"
	}
	if judgment.SelectedIndex < 0 || judgment.SelectedIndex >= len(pool) {
		return ImportMatchResult{Candidates: pool, Reason: baseReason + "；AI 未选择有效候选：" + reason}
	}
	selected := pool[judgment.SelectedIndex]
	if !judgment.Certain {
		return ImportMatchResult{Candidate: &selected, Candidates: pool, Reason: "AI 不确定：" + reason}
	}
	if err := s.validateImportCandidate(ctx, parsed, selected); err != nil {
		return ImportMatchResult{Candidate: &selected, Candidates: pool, Reason: "宿主校验未通过：" + err.Error()}
	}
	return ImportMatchResult{Matched: true, Mode: "ai", Candidate: &selected, Candidates: pool, Reason: "AI 匹配：" + reason}
}

func (s *Service) validateImportCandidate(ctx context.Context, parsed ImportWorkKey, candidate ImportMatchCandidate) error {
	if candidate.ExternalID == "" || (candidate.MediaType != "movie" && candidate.MediaType != "tv") {
		return fmt.Errorf("候选身份不合法")
	}
	if parsed.MediaType != "" && candidate.MediaType != parsed.MediaType {
		return fmt.Errorf("媒体类型不一致")
	}
	if parsed.Year != nil && (candidate.Year == nil || *candidate.Year != *parsed.Year) {
		return fmt.Errorf("年份不一致")
	}
	detail, err := s.importMetadataDetail(ctx, candidate.MediaType, candidate.ExternalID)
	if err != nil || detail == nil {
		return fmt.Errorf("TMDB 条目不可用")
	}
	if detail.MediaType != "" && detail.MediaType != candidate.MediaType {
		return fmt.Errorf("详情媒体类型不一致")
	}
	if detail.ExternalID != "" && detail.ExternalID != candidate.ExternalID {
		return fmt.Errorf("详情条目不一致")
	}
	if parsed.Year != nil && (detail.Year == nil || *detail.Year != *parsed.Year) {
		return fmt.Errorf("详情年份不一致")
	}
	if candidate.MediaType == "tv" && (parsed.SeasonNumber > 0 || parsed.EpisodeNumber > 0) {
		seasonNumber := parsed.SeasonNumber
		if seasonNumber <= 0 {
			seasonNumber = 1
		}
		if detail.NumberOfSeasons > 0 && seasonNumber > detail.NumberOfSeasons {
			return fmt.Errorf("季号不存在")
		}
		if parsed.EpisodeNumber > 0 {
			episodes, seasonErr := s.importMetadataSeason(ctx, candidate.ExternalID, seasonNumber)
			if seasonErr != nil {
				return fmt.Errorf("无法校验季集")
			}
			if len(episodes) > 0 {
				found := false
				for _, episode := range episodes {
					if episode.SeasonNumber == seasonNumber && episode.EpisodeNumber == parsed.EpisodeNumber {
						found = true
						break
					}
				}
				if !found {
					return fmt.Errorf("集号不存在")
				}
			}
		}
	}
	return nil
}

func callImportModelJSON(ctx context.Context, client *http.Client, config AgentModelConfig, prompt string) (string, error) {
	content, status, err := callImportModelJSONOnce(ctx, client, config, prompt, true)
	if err != nil && (status == http.StatusBadRequest || status == http.StatusUnprocessableEntity) {
		content, _, err = callImportModelJSONOnce(ctx, client, config, prompt, false)
	}
	if err != nil {
		return "", err
	}
	return content, nil
}

func callImportModelJSONOnce(ctx context.Context, client *http.Client, config AgentModelConfig, prompt string, disableThinking bool) (string, int, error) {
	requestBody := chatCompletionRequest{
		Model: config.Model,
		Messages: []chatMessage{
			{Role: "system", Content: "你是 DriveVision 的影视文件匹配助手。你只处理脱敏后的文件名和目录路径并返回 JSON，不执行任何写操作，不访问网络，不编造 TMDB 条目。"},
			{Role: "user", Content: prompt},
		},
		Temperature: 0.1, MaxTokens: 1024,
	}
	if disableThinking {
		requestBody.ChatTemplateKwargs = map[string]any{"enable_thinking": false}
	}
	payload, err := json.Marshal(requestBody)
	if err != nil {
		return "", 0, err
	}
	endpoint := strings.TrimRight(config.BaseURL, "/") + "/chat/completions"
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return "", 0, fmt.Errorf("模型地址不合法")
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	if config.APIKey != "" {
		request.Header.Set("Authorization", "Bearer "+config.APIKey)
	}
	response, err := client.Do(request)
	if err != nil {
		return "", 0, fmt.Errorf("模型请求失败")
	}
	body, readErr := io.ReadAll(io.LimitReader(response.Body, 2<<20))
	response.Body.Close()
	if readErr != nil {
		return "", response.StatusCode, fmt.Errorf("模型响应读取失败")
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", response.StatusCode, fmt.Errorf("模型接口返回 HTTP %d", response.StatusCode)
	}
	var completion chatCompletionResponse
	if err := json.Unmarshal(body, &completion); err != nil {
		return "", response.StatusCode, fmt.Errorf("模型响应无法解析")
	}
	if completion.Error != nil {
		return "", response.StatusCode, fmt.Errorf("%s", truncateText(completion.Error.Message, 120))
	}
	if len(completion.Choices) == 0 {
		return "", response.StatusCode, fmt.Errorf("模型没有返回内容")
	}
	content := strings.TrimSpace(completion.Choices[0].Message.Content)
	if content == "" {
		if completion.Choices[0].FinishReason == "length" {
			return "", response.StatusCode, fmt.Errorf("模型输出被截断，未返回最终 JSON")
		}
		return "", response.StatusCode, fmt.Errorf("模型未返回最终 JSON")
	}
	return extractJSONObject(content), response.StatusCode, nil
}

func extractJSONObject(content string) string {
	content = strings.TrimSpace(content)
	content = strings.TrimPrefix(content, "```json")
	content = strings.TrimPrefix(content, "```JSON")
	content = strings.TrimPrefix(content, "```")
	content = strings.TrimSuffix(content, "```")
	content = strings.TrimSpace(content)
	start := strings.Index(content, "{")
	end := strings.LastIndex(content, "}")
	if start >= 0 && end > start {
		return content[start : end+1]
	}
	return content
}
