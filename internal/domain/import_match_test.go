package domain

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func importMatchTestService(t *testing.T) *Service {
	t.Helper()
	service, _, _ := notificationTestService(t)
	if err := service.EnsureDefaults(context.Background()); err != nil {
		t.Fatalf("ensure defaults: %v", err)
	}
	if _, err := service.SaveSettings(context.Background(), map[string]any{"activeModelId": ""}); err != nil {
		t.Fatalf("disable model: %v", err)
	}
	return service
}

func testImportMatchSource(fileName, folderName string) ImportMatchSource {
	return ImportMatchSource{FileName: fileName, FolderName: folderName, FolderPath: folderName}
}

func TestImportMatchFolderPath(t *testing.T) {
	root := "/来自：分享/S.【1998】水獭小宝贝全3季65集"
	file := root + "/Season 1/S01E01.mkv"
	if got := importMatchFolderPath(file, root); got != "S.【1998】水獭小宝贝全3季65集/Season 1" {
		t.Fatalf("relative folder path = %q", got)
	}
	if got := importMatchFolderPath(file, "/"); got != "来自：分享/S.【1998】水獭小宝贝全3季65集/Season 1" {
		t.Fatalf("root folder path = %q", got)
	}
}

func TestDeterministicImportMatch(t *testing.T) {
	service := importMatchTestService(t)
	inception := MetadataSummary{
		Source: "tmdb", ExternalID: "27205", MediaType: "movie",
		Title: "Inception", OriginalTitle: "Inception", Year: intPtr(2010),
	}
	service.ImportSearchMetadata = func(ctx context.Context, query string) ([]MetadataSummary, error) {
		return []MetadataSummary{inception}, nil
	}
	parsed := ParseImportWork("Inception.2010.1080p.mkv", "Inception (2010)")
	result := service.matchImportWork(context.Background(), parsed, testImportMatchSource("Inception.2010.1080p.mkv", "Inception (2010)"))
	if !result.Matched || result.Mode != "deterministic" || result.Candidate == nil || result.Candidate.ExternalID != "27205" {
		t.Fatalf("unexpected deterministic result: %+v", result)
	}

	parsedWrongYear := ParseImportWork("Inception.2011.1080p.mkv", "Inception (2011)")
	result = service.matchImportWork(context.Background(), parsedWrongYear, testImportMatchSource("Inception.2011.1080p.mkv", "Inception (2011)"))
	if result.Matched {
		t.Fatalf("year mismatch should not auto match: %+v", result)
	}

	service.ImportSearchMetadata = func(ctx context.Context, query string) ([]MetadataSummary, error) {
		duplicate := inception
		duplicate.ExternalID = "99999"
		return []MetadataSummary{inception, duplicate}, nil
	}
	result = service.matchImportWork(context.Background(), parsed, testImportMatchSource("Inception.2010.1080p.mkv", "Inception (2010)"))
	if result.Matched || !strings.Contains(result.Reason, "多个同名候选") {
		t.Fatalf("ambiguous candidates should stay pending: %+v", result)
	}
}

func TestDeterministicImportMatchBracketedTitle(t *testing.T) {
	service := importMatchTestService(t)
	fileName := "[黑境].Black.Realm.2026.S01E17.2160p.WEB-DL.60Fps.MAXPLUS.H265.10bit.AAC.mp4"
	work := MetadataSummary{
		Source: "tmdb", ExternalID: "90001", MediaType: "tv",
		Title: "黑境", OriginalTitle: "Black Realm", Year: intPtr(2026),
	}
	var queries []string
	service.ImportSearchMetadata = func(ctx context.Context, query string) ([]MetadataSummary, error) {
		queries = append(queries, query)
		if query != "黑境" {
			return nil, nil
		}
		return []MetadataSummary{work}, nil
	}
	parsed := ParseImportWork(fileName, fileName)
	result := service.matchImportWork(context.Background(), parsed, testImportMatchSource(fileName, fileName))
	if !result.Matched || result.Mode != "deterministic" || result.Candidate == nil || result.Candidate.ExternalID != "90001" {
		t.Fatalf("unexpected bracketed title match: %+v", result)
	}
	if len(queries) != 2 || queries[0] != "Black Realm" || queries[1] != "黑境" {
		t.Fatalf("expected both parsed titles to be searched, got %v", queries)
	}

	wrongType := work
	wrongType.MediaType = "movie"
	service.ImportSearchMetadata = func(ctx context.Context, query string) ([]MetadataSummary, error) {
		return []MetadataSummary{wrongType}, nil
	}
	result = service.matchImportWork(context.Background(), parsed, testImportMatchSource(fileName, fileName))
	if result.Matched {
		t.Fatalf("media type mismatch should not auto match: %+v", result)
	}
}

func TestAIImportMatchSanitizesAndValidates(t *testing.T) {
	service := importMatchTestService(t)
	var mu sync.Mutex
	var prompts []string
	modelServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		text := string(body)
		mu.Lock()
		prompts = append(prompts, text)
		mu.Unlock()
		content := `{"queries":["Inception"]}`
		if strings.Contains(text, "selectedIndex") {
			content = `{"selectedIndex":0,"certain":true,"reason":"片名与年份一致"}`
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]any{"role": "assistant", "content": content}}},
		})
	}))
	defer modelServer.Close()
	service.HTTPClient = modelServer.Client()
	_, err := service.SaveSettings(context.Background(), map[string]any{
		"modelConfigs": []map[string]any{{
			"id": "test-model", "name": "Test", "baseUrl": modelServer.URL, "modelId": "test-model", "apiKey": "test-key",
		}},
		"activeModelId": "test-model",
	})
	if err != nil {
		t.Fatalf("save model settings: %v", err)
	}
	var queries []string
	service.ImportSearchMetadata = func(ctx context.Context, query string) ([]MetadataSummary, error) {
		queries = append(queries, query)
		if query != "Inception" {
			return nil, nil
		}
		return []MetadataSummary{{
			Source: "tmdb", ExternalID: "27205", MediaType: "movie",
			Title: "Inception", OriginalTitle: "Inception", Year: intPtr(2010), Overview: "Dreams",
		}}, nil
	}
	service.ImportMetadataDetail = func(ctx context.Context, mediaType, externalID string) (*MetadataDetail, error) {
		return &MetadataDetail{
			MetadataSummary: MetadataSummary{
				Source: "tmdb", ExternalID: externalID, MediaType: mediaType,
				Title: "Inception", OriginalTitle: "Inception", Year: intPtr(2010),
			},
		}, nil
	}
	parsed := ParseImportWork("DMLK.2010.1080p.mkv", "DMLK (2010)")
	source := ImportMatchSource{
		FileName: "DMLK.2010.1080p.mkv", FolderName: "DMLK (2010)", FolderPath: "DMLK (2010)/Season 1",
	}
	result := service.matchImportWork(context.Background(), parsed, source)
	if !result.Matched || result.Mode != "ai" || result.Candidate == nil || result.Candidate.ExternalID != "27205" {
		t.Fatalf("unexpected AI result: %+v", result)
	}
	if len(queries) < 2 || queries[0] != "DMLK" {
		t.Fatalf("expected host TMDB query for proposed term, got %v", queries)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(prompts) != 2 {
		t.Fatalf("expected 2 model requests, got %d", len(prompts))
	}
	for _, prompt := range prompts {
		if !strings.Contains(prompt, "DMLK.2010.1080p.mkv") || !strings.Contains(prompt, "DMLK (2010)/Season 1") {
			t.Fatalf("model prompt missing raw file/path: %s", prompt)
		}
		if !strings.Contains(prompt, "enable_thinking") {
			t.Fatalf("model prompt missing thinking disable option: %s", prompt)
		}
		for _, forbidden := range []string{"account-", "file-", "pan115.com", "credential", "/Movies/"} {
			if strings.Contains(prompt, forbidden) {
				t.Fatalf("model prompt leaked %q: %s", forbidden, prompt)
			}
		}
	}
	if !strings.Contains(prompts[0], "DMLK") || !strings.Contains(prompts[0], "2010") {
		t.Fatalf("model prompt missing sanitized file info: %s", prompts[0])
	}
}

func TestAIImportMatchRejectsUncertainOrInvalidCandidate(t *testing.T) {
	service := importMatchTestService(t)
	var judgeContent = `{"selectedIndex":0,"certain":false,"reason":"不确定"}`
	modelServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		content := `{"queries":["Inception"]}`
		if strings.Contains(string(body), "selectedIndex") {
			content = judgeContent
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]any{"role": "assistant", "content": content}}},
		})
	}))
	defer modelServer.Close()
	service.HTTPClient = modelServer.Client()
	if _, err := service.SaveSettings(context.Background(), map[string]any{
		"modelConfigs": []map[string]any{{
			"id": "test-model", "name": "Test", "baseUrl": modelServer.URL, "modelId": "test-model",
		}},
		"activeModelId": "test-model",
	}); err != nil {
		t.Fatalf("save model settings: %v", err)
	}
	service.ImportSearchMetadata = func(ctx context.Context, query string) ([]MetadataSummary, error) {
		return []MetadataSummary{{
			Source: "tmdb", ExternalID: "27205", MediaType: "movie",
			Title: "Inception", OriginalTitle: "Inception", Year: intPtr(2010),
		}}, nil
	}
	service.ImportMetadataDetail = func(ctx context.Context, mediaType, externalID string) (*MetadataDetail, error) {
		return &MetadataDetail{MetadataSummary: MetadataSummary{
			Source: "tmdb", ExternalID: externalID, MediaType: mediaType,
			Title: "Inception", OriginalTitle: "Inception", Year: intPtr(2010),
		}}, nil
	}
	parsed := ParseImportWork("DMLK.2010.1080p.mkv", "DMLK (2010)")
	source := testImportMatchSource("DMLK.2010.1080p.mkv", "DMLK (2010)")
	result := service.matchImportWork(context.Background(), parsed, source)
	if result.Matched || !strings.Contains(result.Reason, "不确定") {
		t.Fatalf("uncertain result must stay pending: %+v", result)
	}

	judgeContent = `{"selectedIndex":0,"certain":true,"reason":"看起来像"}`
	service.ImportMetadataDetail = func(ctx context.Context, mediaType, externalID string) (*MetadataDetail, error) {
		return &MetadataDetail{MetadataSummary: MetadataSummary{
			Source: "tmdb", ExternalID: externalID, MediaType: mediaType,
			Title: "Inception", OriginalTitle: "Inception", Year: intPtr(2012),
		}}, nil
	}
	result = service.matchImportWork(context.Background(), parsed, source)
	if result.Matched || !strings.Contains(result.Reason, "校验") {
		t.Fatalf("failed host validation must stay pending: %+v", result)
	}
}

func TestAIImportMatchUsesRawFileWhenParsedTitleIsWeak(t *testing.T) {
	service := importMatchTestService(t)
	var mu sync.Mutex
	var prompts []string
	modelServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		text := string(body)
		mu.Lock()
		prompts = append(prompts, text)
		mu.Unlock()
		content := `{"queries":["水獭小宝贝"]}`
		if strings.Contains(text, "selectedIndex") {
			content = `{"selectedIndex":0,"certain":true,"reason":"目录名与年份一致"}`
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]any{"role": "assistant", "content": content}}},
		})
	}))
	defer modelServer.Close()
	service.HTTPClient = modelServer.Client()
	if _, err := service.SaveSettings(context.Background(), map[string]any{
		"modelConfigs": []map[string]any{{
			"id": "test-model", "name": "Test", "baseUrl": modelServer.URL, "modelId": "test-model",
		}},
		"activeModelId": "test-model",
	}); err != nil {
		t.Fatalf("save model settings: %v", err)
	}
	var queries []string
	service.ImportSearchMetadata = func(ctx context.Context, query string) ([]MetadataSummary, error) {
		queries = append(queries, query)
		if query != "水獭小宝贝" {
			return nil, nil
		}
		return []MetadataSummary{{
			Source: "tmdb", ExternalID: "4230", MediaType: "tv",
			Title: "水獭小宝贝", OriginalTitle: "PB&J Otter", Year: intPtr(1998),
		}}, nil
	}
	service.ImportMetadataDetail = func(ctx context.Context, mediaType, externalID string) (*MetadataDetail, error) {
		return &MetadataDetail{
			MetadataSummary: MetadataSummary{
				Source: "tmdb", ExternalID: externalID, MediaType: mediaType,
				Title: "水獭小宝贝", OriginalTitle: "PB&J Otter", Year: intPtr(1998),
			},
			NumberOfSeasons: 3,
		}, nil
	}
	service.ImportMetadataSeason = func(ctx context.Context, externalID string, seasonNumber int) ([]MetadataEpisode, error) {
		return []MetadataEpisode{{SeasonNumber: seasonNumber, EpisodeNumber: 1}}, nil
	}
	parsed := ImportWorkKey{
		Title: "S", MediaType: "tv", SeasonNumber: 1, EpisodeNumber: 1, IsEpisode: true,
	}
	source := ImportMatchSource{
		FileName:   "S01E01.再见，小水獭 - 巴布莓节.mkv",
		FolderName: "S.【1998】水獭小宝贝全3季65集.国台粤日英五语中字【60.9G】【720P】",
		FolderPath: "S.【1998】水獭小宝贝全3季65集.国台粤日英五语中字【60.9G】【720P】",
	}
	result := service.matchImportWork(context.Background(), parsed, source)
	if !result.Matched || result.Mode != "ai" || result.Candidate == nil || result.Candidate.ExternalID != "4230" {
		t.Fatalf("unexpected AI result: %+v", result)
	}
	if len(queries) != 1 || queries[0] != "水獭小宝贝" {
		t.Fatalf("weak parsed title must not be searched; queries=%v", queries)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(prompts) != 2 || !strings.Contains(prompts[0], "S01E01.再见，小水獭 - 巴布莓节.mkv") {
		t.Fatalf("expected raw file name in model prompt, got %v", prompts)
	}
}

func TestAIImportMatchPrioritizesQueriesOverBaseCandidates(t *testing.T) {
	service := importMatchTestService(t)
	modelServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		content := `{"queries":["水獭小宝贝"]}`
		if strings.Contains(string(body), "selectedIndex") {
			content = `{"selectedIndex":0,"certain":true,"reason":"匹配"}`
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]any{"role": "assistant", "content": content}}},
		})
	}))
	defer modelServer.Close()
	service.HTTPClient = modelServer.Client()
	if _, err := service.SaveSettings(context.Background(), map[string]any{
		"modelConfigs": []map[string]any{{
			"id": "test-model", "name": "Test", "baseUrl": modelServer.URL, "modelId": "test-model",
		}},
		"activeModelId": "test-model",
	}); err != nil {
		t.Fatalf("save model settings: %v", err)
	}
	service.ImportSearchMetadata = func(ctx context.Context, query string) ([]MetadataSummary, error) {
		if query == "水獭小宝贝" {
			return []MetadataSummary{{
				Source: "tmdb", ExternalID: "4230", MediaType: "tv",
				Title: "水獭小宝贝", OriginalTitle: "PB&J Otter", Year: intPtr(1998),
			}}, nil
		}
		items := make([]MetadataSummary, 0, 12)
		for index := 0; index < 12; index++ {
			items = append(items, MetadataSummary{
				Source: "tmdb", ExternalID: string(rune('a' + index)), MediaType: "tv",
				Title: "无关候选", OriginalTitle: "无关候选", Year: intPtr(1998),
			})
		}
		return items, nil
	}
	service.ImportMetadataDetail = func(ctx context.Context, mediaType, externalID string) (*MetadataDetail, error) {
		return &MetadataDetail{
			MetadataSummary: MetadataSummary{
				Source: "tmdb", ExternalID: externalID, MediaType: mediaType,
				Title: "水獭小宝贝", OriginalTitle: "PB&J Otter", Year: intPtr(1998),
			},
			NumberOfSeasons: 3,
		}, nil
	}
	service.ImportMetadataSeason = func(ctx context.Context, externalID string, seasonNumber int) ([]MetadataEpisode, error) {
		return []MetadataEpisode{{SeasonNumber: seasonNumber, EpisodeNumber: 1}}, nil
	}
	parsed := ImportWorkKey{
		Title: "WATER", MediaType: "tv", SeasonNumber: 1, EpisodeNumber: 1, IsEpisode: true,
	}
	result := service.matchImportWork(context.Background(), parsed, testImportMatchSource("S01E01.mkv", "S.【1998】水獭小宝贝全3季65集"))
	if !result.Matched || result.Candidate == nil || result.Candidate.ExternalID != "4230" {
		t.Fatalf("AI query candidates must be prioritized: %+v", result)
	}
}

func TestAIImportMatchDecidesBeforeDeterministicFallback(t *testing.T) {
	service := importMatchTestService(t)
	certain := true
	modelServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		content := `{"queries":["Inception Alternate"]}`
		if strings.Contains(string(body), "selectedIndex") {
			if certain {
				content = `{"selectedIndex":0,"certain":true,"reason":"模型判定"}`
			} else {
				content = `{"selectedIndex":0,"certain":false,"reason":"模型不确定"}`
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]any{"role": "assistant", "content": content}}},
		})
	}))
	defer modelServer.Close()
	service.HTTPClient = modelServer.Client()
	if _, err := service.SaveSettings(context.Background(), map[string]any{
		"modelConfigs": []map[string]any{{
			"id": "test-model", "name": "Test", "baseUrl": modelServer.URL, "modelId": "test-model",
		}},
		"activeModelId": "test-model",
	}); err != nil {
		t.Fatalf("save model settings: %v", err)
	}
	service.ImportSearchMetadata = func(ctx context.Context, query string) ([]MetadataSummary, error) {
		switch query {
		case "Inception":
			return []MetadataSummary{{
				Source: "tmdb", ExternalID: "27205", MediaType: "movie",
				Title: "Inception", OriginalTitle: "Inception", Year: intPtr(2010),
			}}, nil
		case "Inception Alternate":
			return []MetadataSummary{{
				Source: "tmdb", ExternalID: "90002", MediaType: "movie",
				Title: "Inception Alternate", OriginalTitle: "Inception Alternate", Year: intPtr(2010),
			}}, nil
		}
		return nil, nil
	}
	service.ImportMetadataDetail = func(ctx context.Context, mediaType, externalID string) (*MetadataDetail, error) {
		title := "Inception"
		if externalID == "90002" {
			title = "Inception Alternate"
		}
		return &MetadataDetail{MetadataSummary: MetadataSummary{
			Source: "tmdb", ExternalID: externalID, MediaType: mediaType,
			Title: title, OriginalTitle: title, Year: intPtr(2010),
		}}, nil
	}
	parsed := ParseImportWork("Inception.2010.1080p.mkv", "Inception (2010)")
	source := testImportMatchSource("Inception.2010.1080p.mkv", "Inception (2010)")

	result := service.matchImportWork(context.Background(), parsed, source)
	if !result.Matched || result.Mode != "ai" || result.Candidate == nil || result.Candidate.ExternalID != "90002" {
		t.Fatalf("model must decide before deterministic exact match: %+v", result)
	}

	certain = false
	result = service.matchImportWork(context.Background(), parsed, source)
	if !result.Matched || result.Mode != "deterministic" || result.Candidate == nil || result.Candidate.ExternalID != "27205" {
		t.Fatalf("uncertain model must fall back to deterministic exact match: %+v", result)
	}
}

func TestCallImportModelJSONRetriesWithoutThinkingOption(t *testing.T) {
	attempts := 0
	modelServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts++
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(string(body), "chat_template_kwargs") {
			http.Error(w, "unsupported field", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{
				"message": map[string]any{"role": "assistant", "content": `{"queries":["Inception"]}`},
			}},
		})
	}))
	defer modelServer.Close()
	content, err := callImportModelJSON(
		context.Background(), modelServer.Client(),
		AgentModelConfig{BaseURL: modelServer.URL, Model: "test-model"}, "prompt",
	)
	if err != nil {
		t.Fatalf("retry without thinking option: %v", err)
	}
	if attempts != 2 || content != `{"queries":["Inception"]}` {
		t.Fatalf("attempts=%d content=%q", attempts, content)
	}
}

func TestCallImportModelJSONReportsTruncatedOutput(t *testing.T) {
	modelServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{
				"message":       map[string]any{"role": "assistant", "content": nil, "reasoning": "未完成的推理"},
				"finish_reason": "length",
			}},
		})
	}))
	defer modelServer.Close()
	_, err := callImportModelJSON(
		context.Background(), modelServer.Client(),
		AgentModelConfig{BaseURL: modelServer.URL, Model: "test-model"}, "prompt",
	)
	if err == nil || !strings.Contains(err.Error(), "截断") {
		t.Fatalf("expected truncated output error, got %v", err)
	}
}
