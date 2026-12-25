package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

const sampleRepositoryIndex = `{"schemaVersion":1,"plugins":{"demo":{"name":"Demo","description":"Demo plugin","version":"1.0.0","author":"tester","release":true,"releaseTag":"demo_v1.0.0","asset":"demo_v1.0.0.zip"}}}`

type repositoryFetchPayload struct {
	ID          int64   `json:"id"`
	Label       string  `json:"label"`
	Official    bool    `json:"official"`
	PluginCount int     `json:"pluginCount"`
	FetchedAt   *string `json:"fetchedAt"`
	FailedAt    *string `json:"failedAt"`
	Error       *string `json:"error"`
	Cached      bool    `json:"cached"`
	Plugins     map[string]struct {
		Name string `json:"name"`
	} `json:"plugins"`
}

type repositoryListPayload struct {
	CacheTTLHours int                      `json:"cacheTTLHours"`
	Repositories  []repositoryFetchPayload `json:"repositories"`
}

type repositoryTestClient struct {
	t       *testing.T
	server  string
	client  *http.Client
	cookies []*http.Cookie
	csrf    string
}

func newRepositoryTestClient(t *testing.T, serverURL string) *repositoryTestClient {
	t.Helper()
	client, cookies, csrf := loginTestClient(t, serverURL, testAdminUsername, testAdminPassword)
	return &repositoryTestClient{t: t, server: serverURL, client: client, cookies: cookies, csrf: csrf}
}

func (c *repositoryTestClient) do(method, path string, payload any) (int, []byte) {
	c.t.Helper()
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			c.t.Fatalf("encode payload: %v", err)
		}
		body = bytes.NewReader(encoded)
	}
	request, err := http.NewRequest(method, c.server+path, body)
	if err != nil {
		c.t.Fatalf("build request: %v", err)
	}
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if method != http.MethodGet {
		request.Header.Set("X-CSRF-Token", c.csrf)
	}
	for _, cookie := range c.cookies {
		request.AddCookie(cookie)
	}
	response, err := c.client.Do(request)
	if err != nil {
		c.t.Fatalf("%s %s: %v", method, path, err)
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		c.t.Fatalf("read %s %s response: %v", method, path, err)
	}
	return response.StatusCode, data
}

type fakeIndexServer struct {
	server *httptest.Server
	mu     sync.Mutex
	hits   int
	fail   bool
}

func newFakeIndexServer(t *testing.T) *fakeIndexServer {
	t.Helper()
	fake := &fakeIndexServer{}
	fake.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fake.mu.Lock()
		fake.hits++
		shouldFail := fake.fail
		fake.mu.Unlock()
		if shouldFail {
			http.Error(w, "upstream down", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, sampleRepositoryIndex)
	}))
	t.Cleanup(fake.server.Close)
	return fake
}

func (f *fakeIndexServer) hitCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.hits
}

func (f *fakeIndexServer) setFail(value bool) {
	f.mu.Lock()
	f.fail = value
	f.mu.Unlock()
}

func (f *fakeIndexServer) indexURL(owner, repo string) string {
	return f.server.URL + "/" + owner + "/" + repo + "/plugins.json"
}

func decodeRepositoryPayload[T any](t *testing.T, body []byte) T {
	t.Helper()
	var payload T
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatalf("decode payload %s: %v", body, err)
	}
	return payload
}

func TestListRepositoriesIncludesOfficialRepository(t *testing.T) {
	server, _ := testServer(t)
	client, cookies, _ := loginTestClient(t, server.URL, testAdminUsername, testAdminPassword)

	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/plugins/repositories", nil)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("list repositories: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("list repositories status: %d", response.StatusCode)
	}
	var payload struct {
		Repositories []struct {
			Owner    string `json:"owner"`
			Repo     string `json:"repo"`
			Official bool   `json:"official"`
		} `json:"repositories"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode repositories: %v", err)
	}
	if len(payload.Repositories) != 1 {
		t.Fatalf("got %d repositories, want 1", len(payload.Repositories))
	}
	repository := payload.Repositories[0]
	if repository.Owner != "zolanx" || repository.Repo != "DriveVision-Plugins" || !repository.Official {
		t.Fatalf("unexpected official repository: %+v", repository)
	}
}

func TestPluginRepositoryFetchCachesAndClearsOnFailure(t *testing.T) {
	fake := newFakeIndexServer(t)
	server, _, _ := testServerWithOptions(t, func(srv *Server) {
		srv.pluginIndexURL = fake.indexURL
	})
	client := newRepositoryTestClient(t, server.URL)

	status, body := client.do(http.MethodGet, "/api/plugins/repositories", nil)
	if status != http.StatusOK {
		t.Fatalf("list repositories status: %d body=%s", status, body)
	}
	listing := decodeRepositoryPayload[repositoryListPayload](t, body)
	if listing.CacheTTLHours != 1 {
		t.Fatalf("cacheTTLHours = %d, want 1", listing.CacheTTLHours)
	}
	if len(listing.Repositories) != 1 {
		t.Fatalf("got %d repositories, want 1", len(listing.Repositories))
	}
	if fake.hitCount() != 0 {
		t.Fatalf("list repositories hit upstream %d times", fake.hitCount())
	}
	repoID := listing.Repositories[0].ID
	path := fmt.Sprintf("/api/plugins/repositories/%d", repoID)

	status, body = client.do(http.MethodPost, path, nil)
	if status != http.StatusOK {
		t.Fatalf("fetch repository status: %d body=%s", status, body)
	}
	fetched := decodeRepositoryPayload[repositoryFetchPayload](t, body)
	if fetched.Cached || fetched.Plugins["demo"].Name != "Demo" {
		t.Fatalf("unexpected first fetch: %+v", fetched)
	}
	if fake.hitCount() != 1 {
		t.Fatalf("upstream hits = %d, want 1", fake.hitCount())
	}

	status, body = client.do(http.MethodPost, path, nil)
	if status != http.StatusOK {
		t.Fatalf("cached fetch status: %d body=%s", status, body)
	}
	fetched = decodeRepositoryPayload[repositoryFetchPayload](t, body)
	if !fetched.Cached || fetched.Plugins["demo"].Name != "Demo" {
		t.Fatalf("expected cached payload: %+v", fetched)
	}
	if fake.hitCount() != 1 {
		t.Fatalf("cached fetch hit upstream: %d", fake.hitCount())
	}

	status, _ = client.do(http.MethodPost, path+"?refresh=true", nil)
	if status != http.StatusOK || fake.hitCount() != 2 {
		t.Fatalf("forced refresh status=%d hits=%d", status, fake.hitCount())
	}

	fake.setFail(true)
	status, _ = client.do(http.MethodPost, path+"?refresh=true", nil)
	if status != http.StatusBadGateway {
		t.Fatalf("failed refresh status = %d, want 502", status)
	}
	if fake.hitCount() != 3 {
		t.Fatalf("upstream hits = %d, want 3", fake.hitCount())
	}
	status, body = client.do(http.MethodGet, "/api/plugins/repositories", nil)
	if status != http.StatusOK {
		t.Fatalf("list after failure status: %d", status)
	}
	listing = decodeRepositoryPayload[repositoryListPayload](t, body)
	row := listing.Repositories[0]
	if len(row.Plugins) != 0 || row.FetchedAt != nil || row.FailedAt == nil || row.Error == nil {
		t.Fatalf("failure did not clear cache: %+v", row)
	}

	status, _ = client.do(http.MethodPost, path, nil)
	if status != http.StatusBadGateway {
		t.Fatalf("cooldown fetch status = %d, want 502", status)
	}
	if fake.hitCount() != 3 {
		t.Fatalf("cooldown fetch hit upstream: %d", fake.hitCount())
	}

	fake.setFail(false)
	status, _ = client.do(http.MethodPost, path+"?refresh=true", nil)
	if status != http.StatusOK || fake.hitCount() != 4 {
		t.Fatalf("forced recovery status=%d hits=%d", status, fake.hitCount())
	}
	status, body = client.do(http.MethodGet, "/api/plugins/repositories", nil)
	listing = decodeRepositoryPayload[repositoryListPayload](t, body)
	if listing.Repositories[0].Error != nil || listing.Repositories[0].PluginCount != 1 {
		t.Fatalf("recovered repository View = %+v", listing.Repositories[0])
	}
}

func TestPluginMarketCacheDisabledRefetchesWithoutPersisting(t *testing.T) {
	fake := newFakeIndexServer(t)
	server, _, _ := testServerWithOptions(t, func(srv *Server) {
		srv.pluginIndexURL = fake.indexURL
	})
	client := newRepositoryTestClient(t, server.URL)

	for _, invalid := range []any{map[string]any{"cacheTTLHours": 25}, map[string]any{"cacheTTLHours": -1}, map[string]any{}} {
		status, _ := client.do(http.MethodPut, "/api/plugins/market-settings", invalid)
		if status != http.StatusBadRequest {
			t.Fatalf("invalid market settings %v status = %d, want 400", invalid, status)
		}
	}
	status, body := client.do(http.MethodPut, "/api/plugins/market-settings", map[string]any{"cacheTTLHours": 0})
	if status != http.StatusOK || decodeRepositoryPayload[map[string]int](t, body)["cacheTTLHours"] != 0 {
		t.Fatalf("save market settings status=%d body=%s", status, body)
	}

	status, body = client.do(http.MethodGet, "/api/plugins/repositories", nil)
	if status != http.StatusOK {
		t.Fatalf("list repositories status: %d", status)
	}
	listing := decodeRepositoryPayload[repositoryListPayload](t, body)
	if listing.CacheTTLHours != 0 {
		t.Fatalf("cacheTTLHours = %d, want 0", listing.CacheTTLHours)
	}
	path := fmt.Sprintf("/api/plugins/repositories/%d", listing.Repositories[0].ID)

	status, body = client.do(http.MethodPost, path, nil)
	if status != http.StatusOK {
		t.Fatalf("uncached fetch status: %d body=%s", status, body)
	}
	if fake.hitCount() != 1 {
		t.Fatalf("upstream hits = %d, want 1", fake.hitCount())
	}
	status, body = client.do(http.MethodGet, "/api/plugins/repositories", nil)
	listing = decodeRepositoryPayload[repositoryListPayload](t, body)
	if len(listing.Repositories[0].Plugins) != 0 || listing.Repositories[0].FetchedAt != nil {
		t.Fatalf("disabled cache stored index: %+v", listing.Repositories[0])
	}

	status, _ = client.do(http.MethodPost, path, nil)
	if status != http.StatusOK || fake.hitCount() != 2 {
		t.Fatalf("second uncached fetch status=%d hits=%d", status, fake.hitCount())
	}

	fake.setFail(true)
	status, _ = client.do(http.MethodPost, path, nil)
	if status != http.StatusBadGateway || fake.hitCount() != 3 {
		t.Fatalf("failed uncached fetch status=%d hits=%d", status, fake.hitCount())
	}
	status, _ = client.do(http.MethodPost, path, nil)
	if status != http.StatusBadGateway || fake.hitCount() != 3 {
		t.Fatalf("uncached cooldown status=%d hits=%d", status, fake.hitCount())
	}
	fake.setFail(false)
	status, _ = client.do(http.MethodPost, path+"?refresh=true", nil)
	if status != http.StatusOK || fake.hitCount() != 4 {
		t.Fatalf("forced uncached refresh status=%d hits=%d", status, fake.hitCount())
	}
}

func TestAddRepositorySavesWithoutFetchingIndex(t *testing.T) {
	fake := newFakeIndexServer(t)
	server, _, _ := testServerWithOptions(t, func(srv *Server) {
		srv.pluginIndexURL = fake.indexURL
	})
	client := newRepositoryTestClient(t, server.URL)

	status, body := client.do(http.MethodPost, "/api/plugins/repositories", map[string]any{"url": "https://github.com/acme/plugins"})
	if status != http.StatusOK {
		t.Fatalf("add repository status: %d body=%s", status, body)
	}
	added := decodeRepositoryPayload[repositoryFetchPayload](t, body)
	if added.ID == 0 || added.Label != "acme/plugins" {
		t.Fatalf("unexpected added repository: %+v", added)
	}
	if fake.hitCount() != 0 {
		t.Fatalf("add repository hit upstream %d times", fake.hitCount())
	}

	status, body = client.do(http.MethodGet, "/api/plugins/repositories", nil)
	if status != http.StatusOK {
		t.Fatalf("list repositories status: %d", status)
	}
	listing := decodeRepositoryPayload[repositoryListPayload](t, body)
	if len(listing.Repositories) != 2 {
		t.Fatalf("got %d repositories, want 2", len(listing.Repositories))
	}

	status, body = client.do(http.MethodPost, fmt.Sprintf("/api/plugins/repositories/%d", added.ID), nil)
	if status != http.StatusOK {
		t.Fatalf("fetch added repository status: %d body=%s", status, body)
	}
	fetched := decodeRepositoryPayload[repositoryFetchPayload](t, body)
	if fetched.Plugins["demo"].Name != "Demo" || fake.hitCount() != 1 {
		t.Fatalf("unexpected added repository fetch: %+v hits=%d", fetched, fake.hitCount())
	}
}

func TestRepositoryFetchErrorMessageTimeout(t *testing.T) {
	if got := repositoryFetchErrorMessage(context.DeadlineExceeded); got != "获取插件超时。" {
		t.Fatalf("timeout error message = %q", got)
	}
}
