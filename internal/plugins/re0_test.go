package plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
)

func TestRe0Package(t *testing.T) {
	path := os.Getenv("DV_RE0_PACKAGE")
	if path == "" {
		t.Skip("set DV_RE0_PACKAGE to the built ZIP")
	}
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	m, _, _ := testManager(t)
	ctx := context.Background()
	var charges atomic.Int32
	var timedOut atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input map[string]any
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			t.Error(err)
		}
		if input["site"] != "https://re0.me" {
			t.Error("wrong site")
		}
		if r.URL.Path != "/begin" && r.Header.Get("Authorization") == "" {
			t.Error("missing session")
		}
		switch r.URL.Path {
		case "/begin", "/poll":
			w.Write([]byte(`{"ok":true,"token":"test-session"}`))
		case "/me", "/disconnect":
			w.Write([]byte(`{"ok":true,"message":"connected"}`))
		case "/list":
			if input["tmdbId"] != float64(42) {
				t.Error("wrong TMDB ID")
			}
			w.Write([]byte(`{"ok":true,"items":[{"id":"one","pan":"115","title":"Example","points":10},{"id":"two","pan":"115","title":"Example 2","points":10},{"id":"three","pan":"115","title":"Example 3","points":10},{"id":"missing","pan":"115","title":"unknown"},{"id":"offline","pan":"magnet","title":"Example","points":0}]}`))
		case "/unlock":
			if timedOut.Swap(false) {
				charges.Add(1)
				w.WriteHeader(http.StatusGatewayTimeout)
				return
			}
			if input["ownedOnly"] != true {
				charges.Add(1)
			}
			w.Write([]byte(`{"ok":true,"links":["https://115.com/s/example"],"spent":10}`))
		default:
			t.Error("unexpected operation")
		}
	}))
	defer server.Close()
	t.Setenv("DV_RE0_BROWSER_URL", server.URL)
	t.Setenv("DV_RE0_OAUTH_URL", server.URL)
	if _, err = m.Install(ctx, bytes.NewReader(body), int64(len(body)), "upload"); err != nil {
		t.Fatal(err)
	}
	if err = m.SetEnabled(ctx, "re0", true); err != nil {
		t.Fatal(err)
	}
	connect := func() {
		for _, method := range []string{"auth.begin", "auth.poll"} {
			raw, err := m.Invoke(ctx, "re0", method, map[string]any{})
			if err != nil || !bytes.Contains(raw, []byte(`"ok":true`)) || bytes.Contains(raw, []byte("test-session")) {
				t.Fatalf("%s: %s %v", method, raw, err)
			}
		}
		test, err := m.TestResource(ctx, "re0", nil)
		if err != nil || !test.OK {
			t.Fatalf("test: %+v %v", test, err)
		}
	}
	connect()
	search := func(offline bool) []domain.ResourceSearchCandidate {
		result, err := m.SearchResources(ctx, domain.ResourceSearchRequest{MediaType: "movie", Query: "Example", TMDBID: 42, CloudClientIDs: []string{"pan115"}, OfflineOnly: offline})
		if err != nil || result.AvailableSources != 1 {
			t.Fatalf("search: %+v %v", result, err)
		}
		return result.Candidates
	}
	if len(search(false)) != 0 || len(search(true)) != 1 {
		t.Fatal("unexpected default search results")
	}
	if _, err := m.UpdateConfig(ctx, "re0", map[string]any{"autoUnlock": true, "dailyLimit": "10"}); err != nil {
		t.Fatal(err)
	}
	items := search(false)
	if len(items) != 3 || charges.Load() != 0 {
		t.Fatalf("unexpected candidates: %+v", items)
	}
	results := make(chan *domain.DeferredResource, len(items))
	for _, item := range items {
		go func(ref *domain.DeferredResource) {
			if _, err := ref.Resolve(ctx); err != nil {
				results <- nil
				return
			}
			results <- ref
		}(item.Deferred)
	}
	var winner *domain.DeferredResource
	for range items {
		if ref := <-results; ref != nil {
			winner = ref
		}
	}
	if winner == nil || charges.Load() != 1 {
		t.Fatalf("expected one charge, got %d", charges.Load())
	}
	winner.Report(ctx, true)
	if _, err := winner.Resolve(ctx); err != nil || charges.Load() != 1 {
		t.Fatalf("repeat: %v", err)
	}
	if _, err := m.UpdateConfig(ctx, "re0", map[string]any{"dailyLimit": 20}); err != nil {
		t.Fatal(err)
	}
	var retry, blocked *domain.DeferredResource
	for _, item := range items {
		if item.Deferred == winner {
			continue
		}
		if retry == nil {
			retry = item.Deferred
		} else {
			blocked = item.Deferred
		}
	}
	timedOut.Store(true)
	if _, err := retry.Resolve(ctx); err == nil {
		t.Fatal("expected pending result")
	}
	if _, err := blocked.Resolve(ctx); err == nil {
		t.Fatal("pending charge must reserve the remaining budget")
	}
	restarted := NewManager(m.service.Config, m.store, m.runtime, m.service, m.logger)
	if _, err := restarted.resolveResource(ctx, retry); err != nil || charges.Load() != 2 {
		t.Fatalf("pending recovery: %v", err)
	}
	for _, ref := range []*domain.DeferredResource{retry, winner} {
		if err := m.store.PutPluginKV(ctx, "re0", ledgerCollection, ref.Key(), unlockEntry{State: "已解锁", Time: time.Now().AddDate(0, 0, -1), Points: 10}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := blocked.Resolve(ctx); err != nil || charges.Load() != 3 {
		t.Fatalf("new budget day: %v", err)
	}
	row, err := m.UpdateConfig(ctx, "re0", map[string]any{"mode": "官方统一授权"})
	if err != nil || m.Configured(*row, Manifest{}) {
		t.Fatal("mode change did not clear session")
	}
	connect()
	if err := m.Uninstall(ctx, "re0", false); err != nil {
		t.Fatal(err)
	}
	row, err = m.Install(ctx, bytes.NewReader(body), int64(len(body)), "upload")
	if err != nil || m.Configured(*row, Manifest{}) {
		t.Fatalf("retained session crossed a new binding: %v", err)
	}
	if _, err := m.UpdateConfig(ctx, "re0", map[string]any{"mode": "官方统一授权"}); err != nil {
		t.Fatal(err)
	}
	connect()
	upgraded, err := m.Install(ctx, bytes.NewReader(body), int64(len(body)), "upload")
	if err != nil || !m.Configured(*upgraded, Manifest{}) || !bytes.Contains([]byte(upgraded.Config), []byte("官方统一授权")) {
		t.Fatalf("upgrade lost connection settings: %v", err)
	}
	if _, err := m.Invoke(ctx, "re0", "auth.disconnect", nil); err != nil {
		t.Fatal(err)
	}
	if m.Configured(*row, Manifest{}) {
		t.Fatal("disconnect did not clear session")
	}
}

func TestResourceLimits(t *testing.T) {
	for _, key := range []string{"singleLimit", "dailyLimit"} {
		config := map[string]any{"autoUnlock": true, key: "0"}
		value, err := resourceLimits(config)
		if err != nil || (value.single != 0 && value.daily != 0) {
			t.Fatalf("zero %s: %+v", key, value)
		}
		config[key] = "-1"
		if _, err := resourceLimits(config); err == nil {
			t.Fatal("negative budget accepted")
		}
	}
	if got, _ := resourceLimits(nil); got != (limits{}) {
		t.Fatal("automatic unlock enabled by default")
	}
	if got, _ := resourceLimits(map[string]any{"autoUnlock": true}); got != (limits{10, 50}) {
		t.Fatalf("defaults %+v", got)
	}
}
