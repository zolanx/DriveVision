package plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/store"
)

func TestResourceSourceManifestValidation(t *testing.T) {
	valid := validTypedManifest()
	valid.Type = "resource-source"
	valid.Capabilities = []string{"resource-source"}
	valid.Permissions.ResourceSource = true
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid resource-source manifest rejected: %v", err)
	}

	missingPermission := valid
	missingPermission.Permissions.ResourceSource = false
	if err := missingPermission.Validate(); err == nil || !strings.Contains(err.Error(), "permissions.resourceSource") {
		t.Fatalf("missing resourceSource permission error = %v", err)
	}

	missingCapability := valid
	missingCapability.Capabilities = []string{"task"}
	if err := missingCapability.Validate(); err == nil || !strings.Contains(err.Error(), "requires capability resource-source") {
		t.Fatalf("missing resource-source capability error = %v", err)
	}

	mismatchedType := valid
	mismatchedType.Type = "task"
	if err := mismatchedType.Validate(); err == nil || !strings.Contains(err.Error(), "requires type resource-source") {
		t.Fatalf("mismatched resource-source type error = %v", err)
	}
}

func TestBuiltinResourceSourcePluginsAndConfigState(t *testing.T) {
	var pansouItem, juyingItem builtinPlugin
	for _, item := range builtinPlugins {
		switch item.id {
		case pansouPluginID:
			pansouItem = item
		case juyingPluginID:
			juyingItem = item
		}
	}
	if pansouItem.id == "" || juyingItem.id == "" {
		t.Fatal("builtin resource source plugins are missing")
	}
	pansouManifest := builtinManifest(pansouItem)
	juyingManifest := builtinManifest(juyingItem)
	for _, manifest := range []Manifest{pansouManifest, juyingManifest} {
		if manifest.Type != "resource-source" || !manifest.HasCapability("resource-source") || !manifest.Permissions.ResourceSource {
			t.Fatalf("manifest is not a resource source: %+v", manifest)
		}
		if manifest.Activation != "toggle" || !manifest.Reset || manifest.DataView || manifest.Purge || manifest.Homepage != "" {
			t.Fatalf("unexpected resource source lifecycle flags: %+v", manifest)
		}
		if manifest.UI.Entry != "" || len(manifest.UI.Pages) != 0 {
			t.Fatalf("resource source should not expose a UI: %+v", manifest.UI)
		}
	}
	pansouField := findConfigField(t, pansouManifest, "baseUrl")
	if !pansouField.Required || pansouField.Type != "url" || pansouField.Secret || pansouField.DefaultValue != pansouDefaultBaseURL {
		t.Fatalf("unexpected pansou baseUrl field: %+v", pansouField)
	}
	juyingField := findConfigField(t, juyingManifest, "apiKey")
	if !juyingField.Required || !juyingField.Secret || juyingField.DefaultValue != nil {
		t.Fatalf("unexpected juying apiKey field: %+v", juyingField)
	}

	manager, db, _ := testManager(t)
	ctx := context.Background()
	if err := manager.SeedBuiltins(ctx); err != nil {
		t.Fatalf("seed builtins: %v", err)
	}
	pansouRow, err := manager.Get(ctx, pansouPluginID)
	if err != nil {
		t.Fatalf("get pansou: %v", err)
	}
	juyingRow, err := manager.Get(ctx, juyingPluginID)
	if err != nil {
		t.Fatalf("get juying: %v", err)
	}
	if !pansouRow.Enabled || juyingRow.Enabled {
		t.Fatalf("default enabled states: pansou=%t juying=%t", pansouRow.Enabled, juyingRow.Enabled)
	}
	if !manager.Configured(*pansouRow, pansouManifest) {
		t.Fatal("pansou should be configured through its default base URL")
	}
	if manager.Configured(*juyingRow, juyingManifest) {
		t.Fatal("juying should be unconfigured without an API key")
	}
	capabilities, err := db.ListPluginCapabilities(ctx, "resource-source")
	if err != nil {
		t.Fatalf("list resource source capabilities: %v", err)
	}
	registered := map[string]bool{}
	for _, capability := range capabilities {
		registered[capability.PluginID+"/"+capability.CapabilityID] = true
	}
	if !registered[pansouPluginID+"/"+pansouPluginID] || !registered[juyingPluginID+"/"+juyingPluginID] {
		t.Fatalf("builtin resource capabilities = %+v", capabilities)
	}

	if err := manager.SetEnabled(ctx, juyingPluginID, true); err != nil {
		t.Fatalf("enable juying: %v", err)
	}
	juyingRow, err = manager.UpdateConfigWithClear(ctx, juyingPluginID, map[string]any{"apiKey": "saved-key"}, nil)
	if err != nil {
		t.Fatalf("save juying key: %v", err)
	}
	if !manager.Configured(*juyingRow, juyingManifest) {
		t.Fatal("juying should be configured after saving an API key")
	}
	if err := manager.ResetConfig(ctx, juyingPluginID); err != nil {
		t.Fatalf("reset juying: %v", err)
	}
	juyingRow, _ = manager.Get(ctx, juyingPluginID)
	if !juyingRow.Enabled {
		t.Fatal("reset must not change the enabled state")
	}
	if manager.Configured(*juyingRow, juyingManifest) {
		t.Fatal("reset should clear the juying API key")
	}
	juyingView := manager.ConfigView(*juyingRow, juyingManifest)
	if configured, _ := juyingView["secretConfigured"].(map[string]bool); configured["apiKey"] {
		t.Fatalf("reset left the API key configured: %+v", juyingView)
	}

	if _, err := manager.UpdateConfig(ctx, pansouPluginID, map[string]any{"baseUrl": "https://custom.example"}); err != nil {
		t.Fatalf("update pansou URL: %v", err)
	}
	if err := manager.ResetConfig(ctx, pansouPluginID); err != nil {
		t.Fatalf("reset pansou: %v", err)
	}
	pansouRow, _ = manager.Get(ctx, pansouPluginID)
	pansouView := manager.ConfigView(*pansouRow, pansouManifest)
	pansouValues, _ := pansouView["values"].(map[string]any)
	if pansouValues["baseUrl"] != pansouDefaultBaseURL {
		t.Fatalf("reset pansou baseUrl = %#v, want %s", pansouValues["baseUrl"], pansouDefaultBaseURL)
	}
	if !manager.Configured(*pansouRow, pansouManifest) {
		t.Fatal("pansou should be configured after reset")
	}
}

func TestSearchPanSouPollsUntilStableAndStopsAtMax(t *testing.T) {
	ctx := context.Background()
	t.Run("stable", func(t *testing.T) {
		var calls atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			call := calls.Add(1)
			items := []map[string]any{{"url": "https://pan.quark.cn/s/one", "pwd": "1111", "note": "Test 1 GB"}}
			if call >= 2 {
				items = append(items, map[string]any{"url": "https://pan.quark.cn/s/two", "pwd": "2222", "note": "Test 2 GB"})
			}
			writePanSouSearchResponse(w, items)
		}))
		defer server.Close()
		runtime := newResourceSourceRuntime()
		runtime.pansouMaxPolls = 4
		runtime.pansouPollWait = 0
		runtime.sleep = func(context.Context, time.Duration) error { return nil }
		candidates, err := runtime.searchPanSou(ctx, server.URL, resourceSearchParams{
			Query: "Test", CloudClientIDs: []string{"quark"},
		})
		if err != nil {
			t.Fatalf("search pansou: %v", err)
		}
		if len(candidates) != 2 {
			t.Fatalf("candidate count = %d, want 2", len(candidates))
		}
		if got := calls.Load(); got != 3 {
			t.Fatalf("poll count = %d, want 3", got)
		}
	})
	t.Run("max", func(t *testing.T) {
		var calls atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			call := calls.Add(1)
			writePanSouSearchResponse(w, []map[string]any{{
				"url": fmt.Sprintf("https://pan.quark.cn/s/%d", call), "note": "Test",
			}})
		}))
		defer server.Close()
		runtime := newResourceSourceRuntime()
		runtime.pansouMaxPolls = 4
		runtime.pansouPollWait = 0
		runtime.sleep = func(context.Context, time.Duration) error { return nil }
		if _, err := runtime.searchPanSou(ctx, server.URL, resourceSearchParams{
			Query: "Test", CloudClientIDs: []string{"quark"},
		}); err != nil {
			t.Fatalf("search pansou: %v", err)
		}
		if got := calls.Load(); got != 4 {
			t.Fatalf("poll count = %d, want 4", got)
		}
	})
}

func TestNormalizePluginResourceCandidateAcceptsDeclaredCloudClient(t *testing.T) {
	candidate, ok := normalizePluginResourceCandidate(resourceCandidate{
		CloudClientID: "QUARK",
		ShareURL:      "https://example.com/s/shared",
		Title:         "Example",
	}, []string{"quark"})
	if !ok || candidate.CloudClientID != "quark" || candidate.ShareURL != "https://example.com/s/shared" {
		t.Fatalf("declared cloud candidate = %+v, ok=%t", candidate, ok)
	}

	hostMatched, ok := normalizePluginResourceCandidate(resourceCandidate{
		CloudClientID: "uc",
		ShareURL:      "https://pan.quark.cn/s/shared",
	}, []string{"quark"})
	if !ok || hostMatched.CloudClientID != "quark" {
		t.Fatalf("host-matched candidate = %+v, ok=%t", hostMatched, ok)
	}
	if _, ok := normalizePluginResourceCandidate(resourceCandidate{
		CloudClientID: "quark",
		ShareURL:      "https://pan.quark.cn/s/shared",
	}, []string{"uc"}); ok {
		t.Fatal("candidate was accepted for a cloud client that is not enabled")
	}
	if _, ok := normalizePluginResourceCandidate(resourceCandidate{
		CloudClientID: "unknown",
		ShareURL:      "https://example.com/s/shared",
	}, nil); ok {
		t.Fatal("unknown declared cloud client was accepted")
	}
}

func TestSearchPanSouLimitsConcurrencyPerInstance(t *testing.T) {
	var active, maximum atomic.Int32
	started := make(chan struct{}, 8)
	release := make(chan struct{})
	var releaseOnce sync.Once
	releaseAll := func() { releaseOnce.Do(func() { close(release) }) }
	defer releaseAll()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		current := active.Add(1)
		for {
			previous := maximum.Load()
			if current <= previous || maximum.CompareAndSwap(previous, current) {
				break
			}
		}
		started <- struct{}{}
		<-release
		active.Add(-1)
		writePanSouSearchResponse(w, []map[string]any{{"url": "https://pan.quark.cn/s/one", "note": "Test"}})
	}))
	defer server.Close()
	runtime := newResourceSourceRuntime()
	runtime.pansouMaxPolls = 1
	runtime.pansouPollWait = 0
	runtime.sleep = func(context.Context, time.Duration) error { return nil }

	var waitGroup sync.WaitGroup
	errs := make(chan error, 4)
	for index := 0; index < 4; index++ {
		waitGroup.Add(1)
		go func() {
			defer waitGroup.Done()
			_, err := runtime.searchPanSou(context.Background(), server.URL, resourceSearchParams{
				Query: "Test", CloudClientIDs: []string{"quark"},
			})
			errs <- err
		}()
	}
	for index := 0; index < 2; index++ {
		select {
		case <-started:
		case <-time.After(time.Second):
			t.Fatal("two concurrent PanSou searches did not start")
		}
	}
	select {
	case <-started:
		t.Fatal("PanSou allowed more than two concurrent searches")
	case <-time.After(100 * time.Millisecond):
	}
	releaseAll()
	waitGroup.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("search pansou: %v", err)
		}
	}
	if got := maximum.Load(); got != 2 {
		t.Fatalf("maximum PanSou concurrency = %d, want 2", got)
	}
}

func TestResourceSourceRuntimeDefaultsAndRateLimit(t *testing.T) {
	runtime := newResourceSourceRuntime()
	if cap(runtime.juyingConcurrency) != 1 {
		t.Fatalf("juying concurrency = %d, want 1", cap(runtime.juyingConcurrency))
	}
	if runtime.juyingLimiter == nil || runtime.juyingLimiter.limit != 60 || runtime.juyingLimiter.window != time.Minute {
		t.Fatalf("unexpected juying rate limiter: %+v", runtime.juyingLimiter)
	}
	if runtime.juyingCacheTTL != 5*time.Minute {
		t.Fatalf("juying cache TTL = %s, want 5m", runtime.juyingCacheTTL)
	}
	if runtime.pansouMaxPolls != 4 {
		t.Fatalf("pansou max polls = %d, want 4", runtime.pansouMaxPolls)
	}

	now := time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)
	sleeps := 0
	limiter := &resourceRateLimiter{limit: 2, window: time.Minute}
	nowFunc := func() time.Time { return now }
	sleep := func(_ context.Context, duration time.Duration) error {
		sleeps++
		now = now.Add(duration)
		return nil
	}
	for index := 0; index < 2; index++ {
		if err := limiter.wait(context.Background(), nowFunc, sleep); err != nil {
			t.Fatalf("limiter wait: %v", err)
		}
	}
	if sleeps != 0 {
		t.Fatalf("limiter slept before reaching its limit: %d", sleeps)
	}
	if err := limiter.wait(context.Background(), nowFunc, sleep); err != nil {
		t.Fatalf("limiter wait at limit: %v", err)
	}
	if sleeps != 1 || !now.Equal(time.Date(2026, 12, 22, 0, 1, 0, 0, time.UTC)) {
		t.Fatalf("limiter sleeps=%d now=%s", sleeps, now)
	}
}

func TestSearchJuyingFiltersCachesAndSendsAPIKey(t *testing.T) {
	now := time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)
	var movieCalls, resourceCalls atomic.Int32
	var authorized atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-API-Key") != "secret-key" {
			http.Error(w, `{"code":"invalid_api_key"}`, http.StatusUnauthorized)
			return
		}
		authorized.Store(true)
		switch r.URL.Path {
		case "/api/read/v1/movies/":
			movieCalls.Add(1)
			_, _ = w.Write([]byte(`{"status":"ok","results":[{"id":1,"title":"示例剧","tmdb_media_type":"tv","resource_count":2}]}`))
		case "/api/read/v1/movie/1/resources/":
			resourceCalls.Add(1)
			_, _ = w.Write([]byte(`{"status":"ok","resources":[{"id":10,"resource_type":"quark","share_link":"https://pan.quark.cn/s/abc","extraction_code":"1234","file_size":"12 GiB","resolution":"4K"},{"id":11,"resource_type":"baidu","share_link":"https://pan.baidu.com/s/ignored"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	runtime := newResourceSourceRuntime()
	runtime.juyingBaseURL = server.URL
	runtime.now = func() time.Time { return now }
	runtime.sleep = func(context.Context, time.Duration) error { return nil }
	params := resourceSearchParams{
		Query: "示例剧 第2季", MediaType: "tv", CloudClientIDs: []string{"quark"},
	}
	candidates, err := runtime.searchJuying(context.Background(), "secret-key", params)
	if err != nil {
		t.Fatalf("search juying: %v", err)
	}
	if len(candidates) != 1 {
		t.Fatalf("candidate count = %d, want 1", len(candidates))
	}
	if candidates[0].CloudClientID != "quark" || !strings.Contains(candidates[0].ShareURL, "pwd=1234") {
		t.Fatalf("unexpected candidate: %+v", candidates[0])
	}
	if candidates[0].Size != "12 GiB" || !strings.Contains(candidates[0].Title, "4K") {
		t.Fatalf("unexpected candidate metadata: %+v", candidates[0])
	}
	if !authorized.Load() {
		t.Fatal("juying request did not send X-API-Key")
	}

	filtered, err := runtime.searchJuying(context.Background(), "secret-key", resourceSearchParams{
		Query: "示例剧 第2季", MediaType: "tv", CloudClientIDs: []string{"uc"},
	})
	if err != nil {
		t.Fatalf("filtered juying search: %v", err)
	}
	if len(filtered) != 0 || movieCalls.Load() != 1 || resourceCalls.Load() != 1 {
		t.Fatalf("cached filter calls movies=%d resources=%d filtered=%d", movieCalls.Load(), resourceCalls.Load(), len(filtered))
	}

	now = now.Add(5*time.Minute + time.Second)
	if _, err := runtime.searchJuying(context.Background(), "secret-key", params); err != nil {
		t.Fatalf("expired cache search: %v", err)
	}
	if movieCalls.Load() != 2 || resourceCalls.Load() != 2 {
		t.Fatalf("expired cache calls movies=%d resources=%d", movieCalls.Load(), resourceCalls.Load())
	}
}

func TestJuyingQueryTitlesStripSeasonEpisodeAndYearQualifiers(t *testing.T) {
	for _, query := range []string{
		"示例剧 第2季 第1集",
		"示例剧 S02E01",
		"示例剧 S02E01-E12",
		"示例剧 S02E01-S03E05",
		"示例电影 2024",
	} {
		titles := juyingQueryTitles(query)
		if len(titles) < 2 {
			t.Fatalf("query %q did not produce a stripped title: %#v", query, titles)
		}
		if titles[1] != "示例剧" && titles[1] != "示例电影" {
			t.Fatalf("query %q stripped title = %q", query, titles[1])
		}
	}
	if !juyingTitleMatches("示例剧", "示例剧 S02E01") {
		t.Fatal("compact season/episode query did not match movie title")
	}
	if !juyingTitleMatches("示例电影", "示例电影 2024") {
		t.Fatal("year-qualified query did not match movie title")
	}
}

func TestSearchJuyingSerializesRequests(t *testing.T) {
	var active, maximum atomic.Int32
	started := make(chan struct{}, 4)
	release := make(chan struct{})
	var releaseOnce sync.Once
	releaseAll := func() { releaseOnce.Do(func() { close(release) }) }
	defer releaseAll()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/read/v1/movies/" {
			http.NotFound(w, r)
			return
		}
		current := active.Add(1)
		for {
			previous := maximum.Load()
			if current <= previous || maximum.CompareAndSwap(previous, current) {
				break
			}
		}
		started <- struct{}{}
		<-release
		active.Add(-1)
		_, _ = w.Write([]byte(`{"status":"ok","results":[]}`))
	}))
	defer server.Close()
	runtime := newResourceSourceRuntime()
	runtime.juyingBaseURL = server.URL
	runtime.sleep = func(context.Context, time.Duration) error { return nil }

	var waitGroup sync.WaitGroup
	for _, query := range []string{"第一季", "第二季"} {
		waitGroup.Add(1)
		go func(query string) {
			defer waitGroup.Done()
			_, _ = runtime.searchJuying(context.Background(), "secret-key", resourceSearchParams{
				Query: query, MediaType: "tv", CloudClientIDs: []string{"quark"},
			})
		}(query)
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("first juying request did not start")
	}
	select {
	case <-started:
		t.Fatal("juying allowed concurrent requests")
	case <-time.After(100 * time.Millisecond):
	}
	releaseAll()
	waitGroup.Wait()
	if got := maximum.Load(); got != 1 {
		t.Fatalf("maximum juying concurrency = %d, want 1", got)
	}
}

func TestSearchResourcesParallelDeduplicatesAndReports(t *testing.T) {
	manager, _ := seedResourceManager(t)
	ctx := context.Background()
	var barrierStarted atomic.Int32
	bothStarted := make(chan struct{})
	var barrierOnce sync.Once
	waitForBoth := func(w http.ResponseWriter, r *http.Request) bool {
		if barrierStarted.Add(1) == 2 {
			barrierOnce.Do(func() { close(bothStarted) })
		}
		select {
		case <-bothStarted:
			return true
		case <-time.After(2 * time.Second):
			http.Error(w, "sources were not called in parallel", http.StatusGatewayTimeout)
			return false
		}
	}
	pansouServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/search" || !waitForBoth(w, r) {
			return
		}
		writePanSouSearchResponse(w, []map[string]any{{
			"url": "https://pan.quark.cn/s/shared", "pwd": "111", "note": "Shared 8 GiB",
		}})
	}))
	defer pansouServer.Close()
	juyingServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/read/v1/movies/":
			if !waitForBoth(w, r) {
				return
			}
			_, _ = w.Write([]byte(`{"status":"ok","results":[{"id":1,"title":"Shared","tmdb_media_type":"tv","resource_count":2}]}`))
		case "/api/read/v1/movie/1/resources/":
			_, _ = w.Write([]byte(`{"status":"ok","resources":[{"id":10,"resource_type":"quark","share_link":"https://pan.quark.cn/s/shared","extraction_code":"222","file_size":"8 GiB"},{"id":11,"resource_type":"quark","share_link":"https://pan.quark.cn/s/only-juying","extraction_code":"333","file_size":"4 GiB"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer juyingServer.Close()
	configurePanSouForTest(t, manager, pansouServer.URL)
	enableJuyingForTest(t, manager, "secret-key")
	manager.resource.juyingBaseURL = juyingServer.URL

	response, err := manager.SearchResources(ctx, domain.ResourceSearchRequest{
		Query: "Shared", CloudClientIDs: []string{"quark"}, MediaType: "tv", SeasonNumber: 1,
	})
	if err != nil {
		t.Fatalf("search resources: %v", err)
	}
	if response.AvailableSources != 2 || len(response.Candidates) != 2 || len(response.Reports) != 2 {
		t.Fatalf("unexpected response: %+v", response)
	}
	sharedCount := 0
	for _, candidate := range response.Candidates {
		if strings.Contains(candidate.ShareURL, "/s/shared") {
			sharedCount++
		}
	}
	if sharedCount != 1 {
		t.Fatalf("shared candidate count = %d, want 1; candidates=%+v", sharedCount, response.Candidates)
	}
	for _, report := range response.Reports {
		if report.Status != "success" {
			t.Fatalf("report = %+v", report)
		}
	}
}

func TestSearchResourcesOfflineMergesSourcesDespiteOneFailure(t *testing.T) {
	manager, _ := seedResourceManager(t)
	ctx := context.Background()
	body := buildResourceSourcePackage(t)
	if _, err := manager.Install(ctx, bytes.NewReader(body), int64(len(body)), "upload"); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.UpdateConfigWithClear(ctx, "third-source", map[string]any{"apiKey":"test-key"}, nil); err != nil {
		t.Fatal(err)
	}

	var panCalls, juyingCalls atomic.Int32
	const magnet = "magnet:?xt=urn:btih:AAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQT&dn=Mixed.S02E05&tr=one"
	pan := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		panCalls.Add(1)
		writePanSouSearchResponse(w, []map[string]any{
			{"url":"https://pan.quark.cn/s/mixed"},
			{"url":"ed2k://|file|Renamed.mkv|2986344448|0123456789ABCDEF0123456789ABCDEF|/"},
			{"url":magnet},
			{"url":magnet+"&tr=two"},
			{"url":"magnet:?dn=invalid"},
		})
	}))
	defer pan.Close()
	configurePanSouForTest(t, manager, pan.URL)
	juying := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		juyingCalls.Add(1)
		http.Error(w, "upstream down", http.StatusBadGateway)
	}))
	defer juying.Close()
	enableJuyingForTest(t, manager, "test-key")
	manager.resource.juyingBaseURL = juying.URL

	response, err := manager.SearchResources(ctx, domain.ResourceSearchRequest{
		Query:"Mixed", MediaType:"tv", CloudClientIDs:[]string{}, OfflineOnly:true,
	})
	if err != nil || response.AvailableSources != 3 || len(response.Candidates) != 2 || len(response.Reports) != 3 {
		t.Fatalf("search = %+v, err = %v", response, err)
	}
	if panCalls.Load() != 1 || juyingCalls.Load() != 1 {
		t.Fatalf("search rounds: pansou=%d, juying=%d",panCalls.Load(), juyingCalls.Load())
	}
	for _, report := range response.Reports {
		if (report.Status == "error") != (report.PluginID == "juying") {
			t.Fatalf("unexpected source report: %+v",report)
		}
	}
	for _, item := range response.Candidates {
		if len(item.Sources) != 2 || item.Source != item.Sources[0] ||
			!slices.Contains(item.Sources,"pansou") || !slices.Contains(item.Sources,"third-source.resource") {
			t.Fatalf("unexpected sources: %+v", item)
		}
		if item.Type == "magnet" && (item.Title != "Mixed.S02E05" || item.Size != "2986344448") {
			t.Fatalf("incomplete metadata: %+v",item)
		}
	}
}

func TestSearchResourcesReusesMixedJuyingResultsAcrossBrands(t *testing.T) {
	manager, _ := seedResourceManager(t)
	ctx := context.Background()
	if err := manager.SetEnabled(ctx, pansouPluginID, false); err != nil {
		t.Fatal(err)
	}
	var movieCalls, resourceCalls atomic.Int32
	juying := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/read/v1/movies/":
			movieCalls.Add(1)
			_, _ = w.Write([]byte(`{"status":"ok","results":[{"id":1,"title":"Mixed","tmdb_media_type":"tv","resource_count":6}]}`))
		case "/api/read/v1/movie/1/resources/":
			resourceCalls.Add(1)
			_, _ = w.Write([]byte(`{"status":"ok","resources":[
				{"resource_type":"quark","share_link":"https://pan.quark.cn/s/shared","extraction_code":"1234"},
				{"resource_type":"uc","share_link":"https://drive.uc.cn/s/other"},
				{"resource_type":"ed2k","share_link":"ed2k://|file|Mixed.S02E05.mkv|321|0123456789abcdef0123456789abcdef|/","resolution":"4K"},
				{"resource_type":"magnet","share_link":"magnet:?xt=urn:btih:000102030405060708090a0b0c0d0e0f10111213"},
				{"resource_type":"magnet","share_link":"magnet:?xt=urn:btih:000102030405060708090a0b0c0d0e0f10111214","link_exposed":false},
				{"resource_type":"magnet","share_link":"ed2k://|file|wrong.mkv|123|0123456789abcdef0123456789abcdef|/"}
			]}`))
		default:
			http.NotFound(w,r)
		}
	}))
	defer juying.Close()
	enableJuyingForTest(t,manager,"test-key")
	manager.resource.juyingBaseURL = juying.URL
	req := domain.ResourceSearchRequest{Query:"Mixed", MediaType:"tv", CloudClientIDs:[]string{"quark"}}
	shares, err := manager.SearchResources(ctx,req)
	if err != nil || len(shares.Candidates) != 1 || shares.Candidates[0].ShareURL != "https://pan.quark.cn/s/shared?pwd=1234" {
		t.Fatalf("quark shares = %+v, err = %v", shares,err)
	}
	req.OfflineOnly = true
	for _, brand := range []string{"pan115","pan123"} {
		req.CloudClientIDs = []string{brand}
		links, err := manager.SearchResources(ctx,req)
		if err != nil || len(links.Candidates) != 2 {
			t.Fatalf("offline results for %s = %+v, err = %v",brand,links,err)
		}
		file, magnet := links.Candidates[0], links.Candidates[1]
		if file.Type != "ed2k" || file.Size != "321" || file.EpisodeRange != "S2E5" || !strings.Contains(file.Title,"4K") || magnet.Type != "magnet" {
			t.Fatalf("offline metadata = %+v",links.Candidates)
		}
	}
	if movieCalls.Load() != 1 || resourceCalls.Load() != 1 {
		t.Fatalf("juying calls: movies=%d, resources=%d", movieCalls.Load(),resourceCalls.Load())
	}
}

func TestSearchResourcesSkipsDisabledAndUnconfigured(t *testing.T) {
	manager, _ := seedResourceManager(t)
	ctx := context.Background()
	if err := manager.SetEnabled(ctx, pansouPluginID, false); err != nil {
		t.Fatalf("disable pansou: %v", err)
	}
	response, err := manager.SearchResources(ctx, domain.ResourceSearchRequest{Query: "Test"})
	if err != nil {
		t.Fatalf("search with all disabled: %v", err)
	}
	if response.AvailableSources != 0 || len(response.Candidates) != 0 || len(response.Reports) != 2 {
		t.Fatalf("all disabled response = %+v", response)
	}
	for _, report := range response.Reports {
		if report.Status != "skipped" || report.Reason != "插件已禁用" {
			t.Fatalf("disabled report = %+v", report)
		}
	}

	if err := manager.SetEnabled(ctx, juyingPluginID, true); err != nil {
		t.Fatalf("enable juying: %v", err)
	}
	response, err = manager.SearchResources(ctx, domain.ResourceSearchRequest{Query: "Test"})
	if err != nil {
		t.Fatalf("search with unconfigured juying: %v", err)
	}
	if response.AvailableSources != 0 || len(response.Candidates) != 0 {
		t.Fatalf("unconfigured response = %+v", response)
	}
	reasons := map[string]string{}
	for _, report := range response.Reports {
		reasons[report.PluginID] = report.Reason
	}
	if reasons[pansouPluginID] != "插件已禁用" || reasons[juyingPluginID] != "未配置" {
		t.Fatalf("skip reasons = %+v", reasons)
	}
}

func TestSearchResourcesIsolatesSingleSourceFailure(t *testing.T) {
	manager, _ := seedResourceManager(t)
	ctx := context.Background()
	pansouServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "upstream down", http.StatusBadGateway)
	}))
	defer pansouServer.Close()
	juyingServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/read/v1/movies/":
			_, _ = w.Write([]byte(`{"status":"ok","results":[{"id":1,"title":"Shared","tmdb_media_type":"tv","resource_count":1}]}`))
		case "/api/read/v1/movie/1/resources/":
			_, _ = w.Write([]byte(`{"status":"ok","resources":[{"id":10,"resource_type":"quark","share_link":"https://pan.quark.cn/s/only-juying","file_size":"4 GiB"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer juyingServer.Close()
	configurePanSouForTest(t, manager, pansouServer.URL)
	enableJuyingForTest(t, manager, "secret-key")
	manager.resource.juyingBaseURL = juyingServer.URL

	response, err := manager.SearchResources(ctx, domain.ResourceSearchRequest{
		Query: "Shared", CloudClientIDs: []string{"quark"}, MediaType: "tv",
	})
	if err != nil {
		t.Fatalf("single source failure should be isolated: %v", err)
	}
	if len(response.Candidates) != 1 || response.AvailableSources != 2 {
		t.Fatalf("unexpected response: %+v", response)
	}
	statuses := map[string]string{}
	for _, report := range response.Reports {
		statuses[report.PluginID] = report.Status
	}
	if statuses[pansouPluginID] != "error" || statuses[juyingPluginID] != "success" {
		t.Fatalf("report statuses = %+v", statuses)
	}
}

func TestSearchResourcesAllSourcesFailKeepsConfiguration(t *testing.T) {
	manager, _ := seedResourceManager(t)
	ctx := context.Background()
	pansouServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "upstream down", http.StatusBadGateway)
	}))
	defer pansouServer.Close()
	juyingServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "upstream down", http.StatusBadGateway)
	}))
	defer juyingServer.Close()
	configurePanSouForTest(t, manager, pansouServer.URL)
	enableJuyingForTest(t, manager, "saved-key")
	manager.resource.juyingBaseURL = juyingServer.URL

	response, err := manager.SearchResources(ctx, domain.ResourceSearchRequest{
		Query: "Shared", CloudClientIDs: []string{"quark"}, MediaType: "tv",
	})
	if err == nil {
		t.Fatal("all resource sources failing should return an error")
	}
	appErr := domain.AsAppError(err)
	if appErr == nil || appErr.Code != "SEARCH_UPSTREAM_ERROR" {
		t.Fatalf("search error = %#v", err)
	}
	if len(response.Candidates) != 0 || len(response.Reports) != 2 {
		t.Fatalf("unexpected response: %+v", response)
	}
	for _, report := range response.Reports {
		if report.Status != "error" || report.ErrorCode == "" {
			t.Fatalf("failed report = %+v", report)
		}
	}
	row, err := manager.Get(ctx, juyingPluginID)
	if err != nil {
		t.Fatalf("get juying: %v", err)
	}
	manifest, _ := manager.Manifest(*row)
	if !row.Enabled || !manager.Configured(*row, manifest) {
		t.Fatalf("failure changed juying state: enabled=%t configured=%t", row.Enabled, manager.Configured(*row, manifest))
	}
	encrypted, err := manager.store.GetPluginSecret(ctx, juyingPluginID, "apiKey")
	if err != nil {
		t.Fatalf("read juying secret: %v", err)
	}
	plain, err := domain.DecryptSecret(encrypted, manager.encryptionKey)
	if err != nil || plain != "saved-key" {
		t.Fatalf("juying secret changed: plain=%q err=%v", plain, err)
	}
}

func TestTestResourceUsesDraftWithoutPersisting(t *testing.T) {
	manager, _ := seedResourceManager(t)
	ctx := context.Background()
	var savedHealthCalls, draftHealthCalls atomic.Int32
	savedHealth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		savedHealthCalls.Add(1)
		_, _ = w.Write([]byte(`{"status":"ok","plugins":[1],"channels":[1]}`))
	}))
	defer savedHealth.Close()
	draftHealth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		draftHealthCalls.Add(1)
		_, _ = w.Write([]byte(`{"status":"ok","plugins":[1,2,3],"channels":[1,2,3,4]}`))
	}))
	defer draftHealth.Close()
	configurePanSouForTest(t, manager, savedHealth.URL)
	result, err := manager.TestResource(ctx, pansouPluginID, map[string]any{
		"config": map[string]any{"baseUrl": draftHealth.URL},
	})
	if err != nil {
		t.Fatalf("test pansou: %v", err)
	}
	if !result.OK || result.Message != "连接成功" {
		t.Fatalf("pansou test result = %+v", result)
	}
	details, _ := result.Details.(map[string]any)
	if details["plugins"] != 3 || details["channels"] != 4 {
		t.Fatalf("pansou test details = %#v", result.Details)
	}
	if savedHealthCalls.Load() != 0 || draftHealthCalls.Load() != 1 {
		t.Fatalf("health calls saved=%d draft=%d", savedHealthCalls.Load(), draftHealthCalls.Load())
	}
	row, _ := manager.Get(ctx, pansouPluginID)
	manifest, _ := manager.Manifest(*row)
	values, _ := manager.ConfigView(*row, manifest)["values"].(map[string]any)
	if values["baseUrl"] != savedHealth.URL {
		t.Fatalf("draft URL was persisted: %#v", values["baseUrl"])
	}

	var juyingCalls atomic.Int32
	var authorized atomic.Bool
	juyingServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-API-Key") != "draft-key" {
			http.Error(w, "bad key", http.StatusUnauthorized)
			return
		}
		authorized.Store(true)
		juyingCalls.Add(1)
		_, _ = w.Write([]byte(`{"status":"ok","results":[{"id":1,"title":"示例"}]}`))
	}))
	defer juyingServer.Close()
	enableJuyingForTest(t, manager, "saved-key")
	manager.resource.juyingBaseURL = juyingServer.URL
	result, err = manager.TestResource(ctx, juyingPluginID, map[string]any{
		"secrets": map[string]string{"apiKey": "draft-key"},
	})
	if err != nil {
		t.Fatalf("test juying: %v", err)
	}
	if !result.OK || !authorized.Load() || juyingCalls.Load() != 1 {
		t.Fatalf("juying draft test result=%+v authorized=%t calls=%d", result, authorized.Load(), juyingCalls.Load())
	}
	encrypted, err := manager.store.GetPluginSecret(ctx, juyingPluginID, "apiKey")
	if err != nil {
		t.Fatalf("read juying secret: %v", err)
	}
	plain, err := domain.DecryptSecret(encrypted, manager.encryptionKey)
	if err != nil || plain != "saved-key" {
		t.Fatalf("draft key was persisted: plain=%q err=%v", plain, err)
	}
	result, err = manager.TestResource(ctx, juyingPluginID, map[string]any{
		"secrets": map[string]string{"apiKey": ""},
	})
	if err != nil {
		t.Fatalf("test juying with cleared draft: %v", err)
	}
	if result.OK || !strings.Contains(result.Message, "请填写聚影 API Key") {
		t.Fatalf("cleared draft test result = %+v", result)
	}
	if juyingCalls.Load() != 1 {
		t.Fatal("cleared draft should not send a juying request")
	}
}

func seedResourceManager(t *testing.T) (*Manager, *store.Store) {
	t.Helper()
	manager, db, _ := testManager(t)
	if err := manager.SeedBuiltins(context.Background()); err != nil {
		t.Fatalf("seed builtins: %v", err)
	}
	manager.resource.pansouMaxPolls = 1
	manager.resource.pansouPollWait = 0
	manager.resource.sleep = func(context.Context, time.Duration) error { return nil }
	return manager, db
}

func configurePanSouForTest(t *testing.T, manager *Manager, baseURL string) {
	t.Helper()
	if _, err := manager.UpdateConfig(context.Background(), pansouPluginID, map[string]any{"baseUrl": baseURL}); err != nil {
		t.Fatalf("configure pansou: %v", err)
	}
}

func enableJuyingForTest(t *testing.T, manager *Manager, apiKey string) {
	t.Helper()
	ctx := context.Background()
	if err := manager.SetEnabled(ctx, juyingPluginID, true); err != nil {
		t.Fatalf("enable juying: %v", err)
	}
	if _, err := manager.UpdateConfigWithClear(ctx, juyingPluginID, map[string]any{"apiKey": apiKey}, nil); err != nil {
		t.Fatalf("configure juying: %v", err)
	}
}

func findConfigField(t *testing.T, manifest Manifest, key string) ConfigField {
	t.Helper()
	for _, field := range manifest.ConfigFields {
		if field.Key == key {
			return field
		}
	}
	t.Fatalf("manifest %s is missing config field %s", manifest.ID, key)
	return ConfigField{}
}

func writePanSouSearchResponse(w http.ResponseWriter, items []map[string]any) {
	_ = json.NewEncoder(w).Encode(map[string]any{
		"code": 0,
		"data": map[string]any{"merged_by_type": map[string]any{"quark": items}},
	})
}
