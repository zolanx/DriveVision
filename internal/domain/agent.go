package domain

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

const (
	AgentMaxSteps                = 12
	SupplementalSearchKeywordMax = 5
)

type AgentModelConfig struct {
	BaseURL string
	APIKey  string
	Model   string
}

type AgentCandidateView struct {
	ID           int64   `json:"id"`
	Title        string  `json:"title"`
	SizeBytes    *int64  `json:"sizeBytes"`
	EpisodeRange *string `json:"episodeRange"`
}

type AgentTargetView struct {
	Title           string   `json:"title"`
	Aliases         []string `json:"aliases"`
	MediaType       string   `json:"mediaType"`
	SeasonNumber    int      `json:"seasonNumber"`
	NumberOfSeasons int      `json:"numberOfSeasons"`
	MissingEpisodes []int    `json:"missingEpisodes"`
}

type AgentTransferView struct {
	OK                bool   `json:"ok"`
	Message           string `json:"message"`
	Obtained          int    `json:"obtained"`
	RemainingEpisodes []int  `json:"remainingEpisodes"`
	StagedFiles       int    `json:"stagedFiles"`
	TargetFiles       int    `json:"targetFiles"`
}

type AgentTransferSnapshot struct {
	StagedFiles int
	TargetFiles int
	Verified    bool
}

type AgentHost struct {
	Target            AgentTargetView
	ListCandidates    func() []AgentCandidateView
	SearchCandidates  func(query string) ([]AgentCandidateView, error)
	TransferCandidate func(candidateID int64) AgentTransferView
	InspectTransfer   func() *AgentTransferSnapshot
	CoverageSatisfied func() bool
	OnStep            func(AgentStepSummary)
}

type AgentRunResult struct {
	UsedModel             bool
	Outcome               string
	Message               string
	AttemptedCandidateIDs []int64
}

type AgentStepSummary struct {
	StepNumber   int
	Text         string
	FinishReason string
	ToolCalls    []map[string]any
	ToolResults  []map[string]any
}

type SearchKeywordBudget struct {
	Remaining int
}

func NewSearchKeywordBudget() *SearchKeywordBudget {
	return &SearchKeywordBudget{Remaining: SupplementalSearchKeywordMax}
}

type chatToolCall struct {
	ID       string       `json:"id"`
	Type     string       `json:"type"`
	Function chatFunction `json:"function"`
}

type chatFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type chatMessage struct {
	Role       string         `json:"role"`
	Content    string         `json:"content,omitempty"`
	ToolCalls  []chatToolCall `json:"tool_calls,omitempty"`
	ToolCallID string         `json:"tool_call_id,omitempty"`
}

type chatToolDefinition struct {
	Type     string `json:"type"`
	Function struct {
		Name        string         `json:"name"`
		Description string         `json:"description"`
		Parameters  map[string]any `json:"parameters"`
	} `json:"function"`
}

type chatCompletionRequest struct {
	Model              string               `json:"model"`
	Messages           []chatMessage        `json:"messages"`
	Tools              []chatToolDefinition `json:"tools,omitempty"`
	ToolChoice         string               `json:"tool_choice,omitempty"`
	Temperature        float64              `json:"temperature"`
	MaxTokens          int                  `json:"max_tokens"`
	ChatTemplateKwargs map[string]any       `json:"chat_template_kwargs,omitempty"`
}

type chatCompletionResponse struct {
	Choices []struct {
		Message      chatMessage `json:"message"`
		FinishReason string      `json:"finish_reason"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
		Type    string `json:"type"`
	} `json:"error"`
}

var seasonQueryPattern = regexp.MustCompile(`(?i)第\s*(?:\d{1,2}|[一二三四五六七八九十]{1,2})\s*季|\bseason\s*\d{1,2}\b`)

func SearchQuerySeasonWarning(query, mediaType string, numberOfSeasons int) string {
	if mediaType != "tv" {
		return ""
	}
	mentions := seasonQueryPattern.FindAllString(query, -1)
	if numberOfSeasons <= 1 && len(mentions) > 0 {
		return "该剧只有一季，请直接使用裸剧名搜索，不要加季号。"
	}
	if len(mentions) > 1 {
		return "不要同时拼接多个季号；裸剧名通常能一次召回所有季。"
	}
	return ""
}

func objectSchema(properties map[string]any, required []string) map[string]any {
	schema := map[string]any{"type": "object", "properties": properties}
	if len(required) > 0 {
		schema["required"] = required
	}
	return schema
}

func agentTools() []chatToolDefinition {
	definitions := []struct {
		name        string
		description string
		parameters  map[string]any
	}{
		{"listCandidates", "列出本次巡检任务已搜索到的候选资源。", objectSchema(map[string]any{}, nil)},
		{"searchCandidates", fmt.Sprintf("补充搜索当前已启用的资源来源，最多 %d 个不同关键词。裸剧名已预搜索；多季剧的目标季号也已进入预搜索。优先使用别名；单季剧禁止加季号；多季剧不要重复目标季号，只在只缺 3 集以内时用“第N集”或“第N季 第M集”精确搜索。不要同时拼接多个季号，不要加画质、年份、全集、番剧等词。", SupplementalSearchKeywordMax), objectSchema(map[string]any{
			"query": map[string]any{"type": "string", "minLength": 1, "maxLength": 120},
		}, []string{"query"})},
		{"inspectCandidate", "查看一个已发现候选的标题、大小和集数范围，不返回分享链接。", objectSchema(map[string]any{
			"candidateId": map[string]any{"type": "integer", "minimum": 1},
		}, []string{"candidateId"})},
		{"transferCandidate", "转存一个候选到临时目录，移动目标集到正式目录并验证入库；统一改名在最后执行，失败不影响入库。只能使用注册表中的候选 ID。", objectSchema(map[string]any{
			"candidateId": map[string]any{"type": "integer", "minimum": 1},
		}, []string{"candidateId"})},
		{"inspectStaging", "返回最近一次转存后 staging 的真实文件数量和验证状态。", objectSchema(map[string]any{}, nil)},
		{"inspectTargetDir", "返回最近一次转存后正式目录的真实文件数量和验证状态。", objectSchema(map[string]any{}, nil)},
		{"markObtained", "在覆盖查询确认全部已播缺集都已入库后，标记本次任务完成。", objectSchema(map[string]any{
			"summary": map[string]any{"type": "string", "maxLength": 500},
		}, []string{"summary"})},
		{"reportNoCoverage", "在真实搜索和候选处理完成后仍无法补齐时，报告无可用覆盖。必须先有搜索或转存记录。", objectSchema(map[string]any{
			"reason": map[string]any{"type": "string", "minLength": 1, "maxLength": 500},
		}, []string{"reason"})},
	}
	tools := make([]chatToolDefinition, 0, len(definitions))
	for _, definition := range definitions {
		tool := chatToolDefinition{Type: "function"}
		tool.Function.Name = definition.name
		tool.Function.Description = definition.description
		tool.Function.Parameters = definition.parameters
		tools = append(tools, tool)
	}
	return tools
}

func agentSystemPrompt() string {
	return "你是 DriveVision 的受控入库代理。原始分享 URL、网盘 Cookie 和文件系统凭据对你不可见。你只能转存候选注册表中的候选 ID，不得编造 ID。转存前确认候选标题匹配目标片名。一次只转存一个候选，不要重复尝试同一候选。完成时调用 markObtained；确实无法覆盖时调用 reportNoCoverage。不要输出密钥、链接或完整文件清单。"
}

func agentUserPrompt(target AgentTargetView) string {
	missingText := "电影本身"
	if len(target.MissingEpisodes) > 0 {
		parts := make([]string, 0, len(target.MissingEpisodes))
		for _, episode := range target.MissingEpisodes {
			parts = append(parts, fmt.Sprintf("%d", episode))
		}
		missingText = strings.Join(parts, ", ")
	}
	kind := "电影"
	totalSeasons := "电影"
	if target.MediaType == "tv" {
		kind = fmt.Sprintf("第 %d 季", target.SeasonNumber)
		totalSeasons = "未知"
		if target.NumberOfSeasons > 0 {
			totalSeasons = fmt.Sprintf("%d", target.NumberOfSeasons)
		}
	}
	aliases := "无"
	if len(target.Aliases) > 0 {
		aliases = strings.Join(target.Aliases, "、")
	}
	return strings.Join([]string{
		"目标：" + target.Title,
		"别名：" + aliases,
		"类型：" + kind,
		"总季数：" + totalSeasons,
		"待补：" + missingText,
		fmt.Sprintf("补搜关键词数量上限：%d 个，由后端固定。", SupplementalSearchKeywordMax),
		"流程：先 listCandidates 查看候选；必要时 searchCandidates 补搜；选择最可能匹配的候选调用 transferCandidate；每次转存后可调用 inspectStaging / inspectTargetDir；覆盖满足后调用 markObtained。",
		"搜索纪律：裸剧名已经预搜索过，多季剧的目标季号也已进入预搜索；先看 listCandidates。补搜优先用别名；单季剧禁止加季号；多季剧不要重复目标季号；只缺 3 集以内才按集数精确搜索。不要同时拼接多个季号；不要加画质、年份、全集、番剧、动画、电视剧等词。",
		"候选标题必须包含目标片名或别名。优先完整季包，其次单集；不要只看大小。",
	}, "\n")
}

func runAgentCandidateLoop(ctx context.Context, host AgentHost, config AgentModelConfig, budget *SearchKeywordBudget, client *http.Client) AgentRunResult {
	if budget == nil {
		budget = NewSearchKeywordBudget()
	}
	if client == nil {
		client = &http.Client{Timeout: 120 * time.Second}
	}
	registry := map[int64]AgentCandidateView{}
	if host.ListCandidates != nil {
		for _, candidate := range host.ListCandidates() {
			registry[candidate.ID] = candidate
		}
	}
	attempted := map[int64]bool{}
	searched := map[string]bool{}
	transferCount := 0
	transferInProgress := false
	outcome := ""
	var lastTransfer *AgentTransferSnapshot
	target := host.Target

	summaries := func(candidates []AgentCandidateView) []map[string]any {
		output := make([]map[string]any, 0, len(candidates))
		for _, candidate := range candidates {
			output = append(output, map[string]any{
				"id": candidate.ID, "title": candidate.Title,
				"sizeBytes": candidate.SizeBytes, "episodeRange": candidate.EpisodeRange,
			})
		}
		return output
	}
	registered := func() []AgentCandidateView {
		candidates := make([]AgentCandidateView, 0, len(registry))
		for _, candidate := range registry {
			candidates = append(candidates, candidate)
		}
		return candidates
	}
	appendMissing := func(result AgentTransferView) AgentTransferView {
		target.MissingEpisodes = result.RemainingEpisodes
		return result
	}
	executeTool := func(name, rawArguments string) map[string]any {
		switch name {
		case "listCandidates":
			return map[string]any{"candidates": summaries(registered()), "missingEpisodes": target.MissingEpisodes}
		case "searchCandidates":
			var input struct {
				Query string `json:"query"`
			}
			if err := json.Unmarshal([]byte(rawArguments), &input); err != nil {
				return map[string]any{"error": "搜索参数不合法。"}
			}
			query := strings.TrimSpace(input.Query)
			if query == "" {
				return map[string]any{"error": "搜索词不能为空。"}
			}
			if !CandidateTitleMatches(query, target.Aliases) {
				return map[string]any{"error": "搜索词必须包含目标片名或别名。"}
			}
			if warning := SearchQuerySeasonWarning(query, target.MediaType, target.NumberOfSeasons); warning != "" {
				return map[string]any{"error": warning}
			}
			normalized := strings.ToLower(strings.Join(strings.Fields(query), " "))
			if searched[normalized] {
				return map[string]any{"error": "该关键词已补搜过，请直接使用已有候选。"}
			}
			if budget.Remaining <= 0 {
				return map[string]any{"error": fmt.Sprintf("补搜关键词数量已用完（最多 %d 个），请基于已有候选收尾。", SupplementalSearchKeywordMax)}
			}
			if host.SearchCandidates == nil {
				return map[string]any{"error": "当前没有可用的补搜实现。"}
			}
			searched[normalized] = true
			budget.Remaining--
			found, err := host.SearchCandidates(query)
			if err != nil {
				return map[string]any{"error": err.Error()}
			}
			for _, candidate := range found {
				registry[candidate.ID] = candidate
			}
			return map[string]any{"found": len(found), "candidates": summaries(found), "remainingSearches": budget.Remaining}
		case "inspectCandidate":
			var input struct {
				CandidateID int64 `json:"candidateId"`
			}
			if err := json.Unmarshal([]byte(rawArguments), &input); err != nil {
				return map[string]any{"error": "候选参数不合法。"}
			}
			candidate, ok := registry[input.CandidateID]
			if !ok {
				return map[string]any{"error": "候选不存在或不属于本次任务。"}
			}
			return summaries([]AgentCandidateView{candidate})[0]
		case "transferCandidate":
			var input struct {
				CandidateID int64 `json:"candidateId"`
			}
			if err := json.Unmarshal([]byte(rawArguments), &input); err != nil {
				return map[string]any{"error": "候选参数不合法。"}
			}
			if _, ok := registry[input.CandidateID]; !ok {
				return map[string]any{"error": "候选不存在或不属于本次任务。"}
			}
			if attempted[input.CandidateID] {
				return map[string]any{"error": "该候选已尝试过，请选择其他候选。"}
			}
			if transferInProgress {
				return map[string]any{"error": "已有转存正在进行，请等待结果。"}
			}
			if host.CoverageSatisfied != nil && host.CoverageSatisfied() {
				return map[string]any{"error": "覆盖已满足，请调用 markObtained。"}
			}
			if host.TransferCandidate == nil {
				return map[string]any{"error": "当前没有可用的转存实现。"}
			}
			transferInProgress = true
			attempted[input.CandidateID] = true
			defer func() { transferInProgress = false }()
			result := appendMissing(host.TransferCandidate(input.CandidateID))
			if host.InspectTransfer != nil {
				lastTransfer = host.InspectTransfer()
			}
			transferCount++
			return map[string]any{
				"ok": result.OK, "message": result.Message, "obtained": result.Obtained,
				"remainingEpisodes": result.RemainingEpisodes, "stagedFiles": result.StagedFiles,
				"targetFiles": result.TargetFiles,
			}
		case "inspectStaging":
			if lastTransfer == nil {
				return map[string]any{"error": "还没有执行过转存。"}
			}
			return map[string]any{"stagedFiles": lastTransfer.StagedFiles, "verified": lastTransfer.Verified, "note": "文件数量来自转存后实际列盘。"}
		case "inspectTargetDir":
			if lastTransfer == nil {
				return map[string]any{"error": "还没有执行过转存。"}
			}
			return map[string]any{"targetFiles": lastTransfer.TargetFiles, "verified": lastTransfer.Verified, "note": "文件数量来自移动后再次列盘。"}
		case "markObtained":
			var input struct {
				Summary string `json:"summary"`
			}
			_ = json.Unmarshal([]byte(rawArguments), &input)
			if host.CoverageSatisfied == nil || !host.CoverageSatisfied() {
				return map[string]any{"error": "覆盖尚未满足，不能标记完成。"}
			}
			outcome = "covered"
			return map[string]any{"ok": true, "summary": input.Summary}
		case "reportNoCoverage":
			var input struct {
				Reason string `json:"reason"`
			}
			_ = json.Unmarshal([]byte(rawArguments), &input)
			if len(searched) == 0 && transferCount == 0 {
				return map[string]any{"error": "尚未真实搜索或转存，不能报告无覆盖。"}
			}
			if host.CoverageSatisfied != nil && host.CoverageSatisfied() {
				return map[string]any{"error": "覆盖已满足，请调用 markObtained。"}
			}
			outcome = "no_coverage"
			return map[string]any{"ok": true, "reason": input.Reason}
		default:
			return map[string]any{"error": "未知工具：" + name}
		}
	}
	attemptedIDs := func() []int64 {
		output := make([]int64, 0, len(attempted))
		for id := range attempted {
			output = append(output, id)
		}
		return output
	}

	messages := []chatMessage{
		{Role: "system", Content: agentSystemPrompt()},
		{Role: "user", Content: agentUserPrompt(target)},
	}
	tools := agentTools()
	for step := 1; step <= AgentMaxSteps; step++ {
		if err := ctx.Err(); err != nil {
			return AgentRunResult{UsedModel: true, Outcome: "error", Message: err.Error(), AttemptedCandidateIDs: attemptedIDs()}
		}
		payload, err := json.Marshal(chatCompletionRequest{
			Model: config.Model, Messages: messages, Tools: tools,
			ToolChoice: "auto", Temperature: 0.1, MaxTokens: 900,
		})
		if err != nil {
			return AgentRunResult{UsedModel: true, Outcome: "error", Message: err.Error(), AttemptedCandidateIDs: attemptedIDs()}
		}
		endpoint := strings.TrimRight(config.BaseURL, "/") + "/chat/completions"
		request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
		if err != nil {
			return AgentRunResult{UsedModel: true, Outcome: "error", Message: "模型地址不合法。", AttemptedCandidateIDs: attemptedIDs()}
		}
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Accept", "application/json")
		if config.APIKey != "" {
			request.Header.Set("Authorization", "Bearer "+config.APIKey)
		}
		response, err := client.Do(request)
		if err != nil {
			return AgentRunResult{UsedModel: true, Outcome: "error", Message: "模型请求失败：" + err.Error(), AttemptedCandidateIDs: attemptedIDs()}
		}
		body, readErr := io.ReadAll(io.LimitReader(response.Body, 4<<20))
		response.Body.Close()
		if readErr != nil {
			return AgentRunResult{UsedModel: true, Outcome: "error", Message: "模型响应读取失败。", AttemptedCandidateIDs: attemptedIDs()}
		}
		if response.StatusCode < 200 || response.StatusCode >= 300 {
			return AgentRunResult{UsedModel: true, Outcome: "error",
				Message:               fmt.Sprintf("模型接口返回 HTTP %d：%s", response.StatusCode, truncateText(string(body), 300)),
				AttemptedCandidateIDs: attemptedIDs()}
		}
		var completion chatCompletionResponse
		if err := json.Unmarshal(body, &completion); err != nil {
			return AgentRunResult{UsedModel: true, Outcome: "error", Message: "模型响应结构无法解析。", AttemptedCandidateIDs: attemptedIDs()}
		}
		if completion.Error != nil {
			return AgentRunResult{UsedModel: true, Outcome: "error", Message: completion.Error.Message, AttemptedCandidateIDs: attemptedIDs()}
		}
		if len(completion.Choices) == 0 {
			return AgentRunResult{UsedModel: true, Outcome: "error", Message: "模型没有返回候选步骤。", AttemptedCandidateIDs: attemptedIDs()}
		}
		choice := completion.Choices[0]
		stepSummary := AgentStepSummary{
			StepNumber: step, Text: truncateText(choice.Message.Content, 500), FinishReason: choice.FinishReason,
		}
		messages = append(messages, chatMessage{
			Role: "assistant", Content: choice.Message.Content, ToolCalls: choice.Message.ToolCalls,
		})
		for _, call := range choice.Message.ToolCalls {
			var arguments any
			if strings.TrimSpace(call.Function.Arguments) != "" {
				_ = json.Unmarshal([]byte(call.Function.Arguments), &arguments)
			}
			stepSummary.ToolCalls = append(stepSummary.ToolCalls, map[string]any{
				"toolName": call.Function.Name, "input": arguments,
			})
			output := executeTool(call.Function.Name, call.Function.Arguments)
			stepSummary.ToolResults = append(stepSummary.ToolResults, map[string]any{
				"toolName": call.Function.Name, "output": output,
			})
			content, _ := json.Marshal(output)
			messages = append(messages, chatMessage{
				Role: "tool", ToolCallID: call.ID, Content: string(content),
			})
		}
		if host.OnStep != nil {
			host.OnStep(stepSummary)
		}
		if outcome != "" {
			return AgentRunResult{UsedModel: true, Outcome: outcome, AttemptedCandidateIDs: attemptedIDs()}
		}
		if len(choice.Message.ToolCalls) == 0 {
			return AgentRunResult{
				UsedModel: true, Outcome: "stopped", Message: truncateText(choice.Message.Content, 500),
				AttemptedCandidateIDs: attemptedIDs(),
			}
		}
	}
	return AgentRunResult{UsedModel: true, Outcome: "stopped", Message: "模型步骤已达到上限。", AttemptedCandidateIDs: attemptedIDs()}
}

func truncateText(value string, limit int) string {
	runes := []rune(strings.TrimSpace(value))
	if len(runes) <= limit {
		return string(runes)
	}
	return string(runes[:limit])
}
