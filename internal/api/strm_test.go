package api

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestStrmProxyFourGigabyteRanges(t *testing.T) {
	dir := t.TempDir()
	const size = int64(4) << 30
	sample := filepath.Join(dir, "sample.mkv")
	file, err := os.Create(sample)
	if err != nil {
		t.Fatalf("create sample: %v", err)
	}
	if err := file.Truncate(size); err != nil {
		file.Close()
		t.Fatalf("truncate sample: %v", err)
	}
	file.Close()

	upstream := httptest.NewServer(http.FileServer(http.Dir(dir)))
	defer upstream.Close()
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		(&Server{}).proxyUpstreamPlayback(w, r, upstream.URL+"/sample.mkv", nil)
	}))
	defer proxy.Close()

	cases := []struct {
		name         string
		rangeHeader  string
		contentRange string
	}{
		{name: "head", rangeHeader: "bytes=0-1023", contentRange: fmt.Sprintf("bytes 0-1023/%d", size)},
		{name: "tail", rangeHeader: fmt.Sprintf("bytes=%d-%d", size-4096, size-1), contentRange: fmt.Sprintf("bytes %d-%d/%d", size-4096, size-1, size)},
		{name: "random", rangeHeader: "bytes=2147483648-2147484671", contentRange: fmt.Sprintf("bytes 2147483648-2147484671/%d", size)},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			request, _ := http.NewRequest(http.MethodGet, proxy.URL+"/play", nil)
			request.Header.Set("Range", testCase.rangeHeader)
			response, err := http.DefaultClient.Do(request)
			if err != nil {
				t.Fatalf("proxy request: %v", err)
			}
			defer response.Body.Close()
			if response.StatusCode != http.StatusPartialContent {
				body, _ := io.ReadAll(io.LimitReader(response.Body, 512))
				t.Fatalf("expected 206, got %d: %s", response.StatusCode, body)
			}
			if got := response.Header.Get("Content-Range"); got != testCase.contentRange {
				t.Fatalf("content-range = %q, want %q", got, testCase.contentRange)
			}
			body, err := io.ReadAll(response.Body)
			if err != nil {
				t.Fatalf("read body: %v", err)
			}
			if len(body) == 0 {
				t.Fatal("empty range body")
			}
			if got := response.Header.Get("Content-Length"); got != fmt.Sprintf("%d", len(body)) {
				t.Fatalf("content-length = %q, body = %d", got, len(body))
			}
		})
	}
}
