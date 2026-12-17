package domain

import (
	"context"
	"net/http"
	"os"
	"testing"
	"time"
)

func TestRunAgentCandidateLoopLiveModel(t *testing.T) {
	baseURL := os.Getenv("DV_LIVE_MODEL_BASE_URL")
	modelID := os.Getenv("DV_LIVE_MODEL_ID")
	if baseURL == "" || modelID == "" {
		t.Skip("DV_LIVE_MODEL_BASE_URL and DV_LIVE_MODEL_ID are not set")
	}
	covered := false
	host := AgentHost{
		Target: AgentTargetView{
			Title: "示例剧", Aliases: []string{"示例剧"}, MediaType: "tv",
			SeasonNumber: 1, NumberOfSeasons: 1, MissingEpisodes: []int{3},
		},
		ListCandidates: func() []AgentCandidateView {
			return []AgentCandidateView{{ID: 7, Title: "示例剧 S01E03 1080p 中字"}}
		},
		TransferCandidate: func(candidateID int64) AgentTransferView {
			covered = true
			return AgentTransferView{OK: true, Message: "已验证 1 个文件入库。", Obtained: 1, RemainingEpisodes: []int{}}
		},
		CoverageSatisfied: func() bool { return covered },
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	result := runAgentCandidateLoop(ctx, host,
		AgentModelConfig{BaseURL: baseURL, Model: modelID},
		NewSearchKeywordBudget(), &http.Client{Timeout: 60 * time.Second})
	t.Logf("live model result: outcome=%s usedModel=%t message=%s", result.Outcome, result.UsedModel, result.Message)
	if !result.UsedModel {
		t.Fatal("model was not used")
	}
	if result.Outcome == "error" {
		t.Fatalf("live model run failed: %s", result.Message)
	}
}
