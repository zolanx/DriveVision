package domain

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRunAgentCandidateLoopTransfersAndMarksCovered(t *testing.T) {
	step := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/chat/completions" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer test-key" {
			t.Fatalf("unexpected authorization %q", got)
		}
		step++
		w.Header().Set("Content-Type", "application/json")
		if step == 1 {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{{
					"finish_reason": "tool_calls",
					"message": map[string]any{
						"role":    "assistant",
						"content": "",
						"tool_calls": []map[string]any{{
							"id": "call_1", "type": "function",
							"function": map[string]any{"name": "transferCandidate", "arguments": `{"candidateId":7}`},
						}},
					},
				}},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{
				"finish_reason": "tool_calls",
				"message": map[string]any{
					"role":    "assistant",
					"content": "已补齐",
					"tool_calls": []map[string]any{{
						"id": "call_2", "type": "function",
						"function": map[string]any{"name": "markObtained", "arguments": `{"summary":"已入库"}`},
					}},
				},
			}},
		})
	}))
	defer server.Close()

	covered := false
	host := AgentHost{
		Target: AgentTargetView{
			Title: "示例剧", Aliases: []string{"示例剧"}, MediaType: "tv",
			SeasonNumber: 1, NumberOfSeasons: 1, MissingEpisodes: []int{3},
		},
		ListCandidates: func() []AgentCandidateView {
			return []AgentCandidateView{{ID: 7, Title: "示例剧 全12集"}}
		},
		TransferCandidate: func(candidateID int64) AgentTransferView {
			if candidateID != 7 {
				t.Fatalf("unexpected candidate %d", candidateID)
			}
			covered = true
			return AgentTransferView{OK: true, Message: "已验证 1 个文件入库。", Obtained: 1, RemainingEpisodes: []int{}}
		},
		CoverageSatisfied: func() bool { return covered },
	}
	result := runAgentCandidateLoop(context.Background(), host,
		AgentModelConfig{BaseURL: server.URL, APIKey: "test" + "-key", Model: "test-model"},
		NewSearchKeywordBudget(), server.Client())
	if result.Outcome != "covered" {
		t.Fatalf("expected covered, got %q (%s)", result.Outcome, result.Message)
	}
	if len(result.AttemptedCandidateIDs) != 1 || result.AttemptedCandidateIDs[0] != 7 {
		t.Fatalf("unexpected attempted ids %#v", result.AttemptedCandidateIDs)
	}
}

func TestRunAgentCandidateLoopRejectsSeasonQualifierForSingleSeason(t *testing.T) {
	step := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		step++
		w.Header().Set("Content-Type", "application/json")
		if step == 1 {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{{
					"finish_reason": "tool_calls",
					"message": map[string]any{
						"role": "assistant",
						"tool_calls": []map[string]any{{
							"id": "call_1", "type": "function",
							"function": map[string]any{"name": "searchCandidates", "arguments": `{"query":"示例剧 第1季"}`},
						}},
					},
				}},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{
				"finish_reason": "stop",
				"message":       map[string]any{"role": "assistant", "content": "结束"},
			}},
		})
	}))
	defer server.Close()

	searched := false
	host := AgentHost{
		Target: AgentTargetView{
			Title: "示例剧", Aliases: []string{"示例剧"}, MediaType: "tv",
			SeasonNumber: 1, NumberOfSeasons: 1, MissingEpisodes: []int{3},
		},
		ListCandidates: func() []AgentCandidateView { return nil },
		SearchCandidates: func(query string) ([]AgentCandidateView, error) {
			searched = true
			return nil, nil
		},
	}
	result := runAgentCandidateLoop(context.Background(), host,
		AgentModelConfig{BaseURL: server.URL, Model: "test-model"}, nil, server.Client())
	if result.Outcome != "stopped" {
		t.Fatalf("expected stopped, got %q", result.Outcome)
	}
	if searched {
		t.Fatal("season-qualified search must not reach the search host")
	}
}

func TestSearchQuerySeasonWarning(t *testing.T) {
	if got := SearchQuerySeasonWarning("示例剧 第1季", "tv", 1); got == "" {
		t.Fatal("expected warning for single-season qualifier")
	}
	if got := SearchQuerySeasonWarning("示例剧 第1季 第2季", "tv", 3); got == "" {
		t.Fatal("expected warning for multiple season qualifiers")
	}
	if got := SearchQuerySeasonWarning("示例剧 第2季", "tv", 3); got != "" {
		t.Fatalf("unexpected warning %q", got)
	}
}
