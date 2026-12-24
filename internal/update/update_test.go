package update

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

type rewriteTransport struct {
	base   http.RoundTripper
	target *url.URL
}

func (t rewriteTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	clone := request.Clone(request.Context())
	clone.URL.Scheme = t.target.Scheme
	clone.URL.Host = t.target.Host
	return t.base.RoundTrip(clone)
}

func updateTestServer(t *testing.T, releases string, status int, observed *http.Request) *http.Client {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if observed != nil {
			*observed = *r.Clone(r.Context())
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(releases))
	}))
	t.Cleanup(server.Close)
	target, err := url.Parse(server.URL)
	if err != nil {
		t.Fatalf("parse test server url: %v", err)
	}
	base := server.Client()
	return &http.Client{Transport: rewriteTransport{base: base.Transport, target: target}}
}

func checkWithURL(ctx context.Context, client *http.Client, endpoint, current string) (Result, error) {
	return check(ctx, client, current, endpoint)
}

func TestCheckFindsHighestStableRelease(t *testing.T) {
	releases := `[
		{"tag_name":"v2.0.0-beta.1","name":"v2.0.0 beta","draft":false,"prerelease":true,"html_url":"https://github.com/zolanx/DriveVision/releases/tag/v2.0.0-beta.1"},
		{"tag_name":"v9.9.9","name":"draft","draft":true,"prerelease":false},
		{"tag_name":"v1.11.0","name":"DriveVision 1.11.0","draft":false,"prerelease":false,"html_url":"https://github.com/zolanx/DriveVision/releases/tag/v1.11.0"},
		{"tag_name":"v1.9.0","name":"old","draft":false,"prerelease":false},
		{"tag_name":"nightly","name":"nightly","draft":false,"prerelease":false}
	]`
	result, err := checkWithURL(context.Background(), updateTestServer(t, releases, http.StatusOK, nil), ReleasesURL, "1.10.0")
	if err != nil {
		t.Fatalf("check update: %v", err)
	}
	if !result.UpdateAvailable || result.LatestVersion != "1.11.0" || result.CurrentVersion != "1.10.0" {
		t.Fatalf("result = %+v", result)
	}
	if result.ReleaseURL != "https://github.com/zolanx/DriveVision/releases/tag/v1.11.0" {
		t.Fatalf("release url = %q", result.ReleaseURL)
	}
	if result.ReleaseName != "DriveVision 1.11.0" {
		t.Fatalf("release name = %q", result.ReleaseName)
	}
}

func TestCheckReportsUpToDateWhenOnlyOlderOrPrereleaseExist(t *testing.T) {
	releases := `[
		{"tag_name":"v1.12.0-rc.1","name":"rc","draft":false,"prerelease":false},
		{"tag_name":"v1.10.0","name":"current","draft":false,"prerelease":false},
		{"tag_name":"v1.9.0","name":"old","draft":false,"prerelease":false}
	]`
	result, err := checkWithURL(context.Background(), updateTestServer(t, releases, http.StatusOK, nil), ReleasesURL, "1.10.0")
	if err != nil {
		t.Fatalf("check update: %v", err)
	}
	if result.UpdateAvailable {
		t.Fatalf("unexpected update: %+v", result)
	}
	if result.LatestVersion != "1.10.0" {
		t.Fatalf("latest = %q, want 1.10.0", result.LatestVersion)
	}
}

func TestCheckNoStableReleases(t *testing.T) {
	releases := `[{"tag_name":"v2.0.0-beta.1","draft":false,"prerelease":true}]`
	result, err := checkWithURL(context.Background(), updateTestServer(t, releases, http.StatusOK, nil), ReleasesURL, "1.10.0")
	if err != nil {
		t.Fatalf("check update: %v", err)
	}
	if result.UpdateAvailable || result.LatestVersion != "" || result.ReleaseURL != "" {
		t.Fatalf("result = %+v", result)
	}
}

func TestCheckUsesGitHubFallbackForForeignReleaseURL(t *testing.T) {
	releases := `[
		{"tag_name":"v1.11.0","name":"","draft":false,"prerelease":false,"html_url":"https://evil.example/release"}
	]`
	result, err := checkWithURL(context.Background(), updateTestServer(t, releases, http.StatusOK, nil), ReleasesURL, "1.10.0")
	if err != nil {
		t.Fatalf("check update: %v", err)
	}
	if result.ReleaseURL != "https://github.com/zolanx/DriveVision/releases/tag/v1.11.0" {
		t.Fatalf("release url = %q", result.ReleaseURL)
	}
	if result.ReleaseName != "v1.11.0" {
		t.Fatalf("release name = %q", result.ReleaseName)
	}
}

func TestCheckFailuresDoNotExposeDetails(t *testing.T) {
	for _, status := range []int{http.StatusInternalServerError, http.StatusForbidden, http.StatusNotFound} {
		_, err := checkWithURL(context.Background(), updateTestServer(t, `{"message":"secret proxy detail"}`, status, nil), ReleasesURL, "1.10.0")
		if err == nil {
			t.Fatalf("status %d was accepted", status)
		}
		if strings.Contains(err.Error(), "secret proxy detail") || strings.Contains(err.Error(), "127.0.0.1") {
			t.Fatalf("error leaked response details: %v", err)
		}
	}
	_, err := checkWithURL(context.Background(), updateTestServer(t, `not json`, http.StatusOK, nil), ReleasesURL, "1.10.0")
	if err == nil {
		t.Fatal("invalid JSON was accepted")
	}
}

func TestCheckSendsPublicHeadersOnly(t *testing.T) {
	observed := &http.Request{}
	releases := `[{"tag_name":"v1.10.0","draft":false,"prerelease":false}]`
	if _, err := checkWithURL(context.Background(), updateTestServer(t, releases, http.StatusOK, observed), ReleasesURL, "1.10.0"); err != nil {
		t.Fatalf("check update: %v", err)
	}
	if observed.Header.Get("User-Agent") != "DriveVision/1.10.0" {
		t.Fatalf("user agent = %q", observed.Header.Get("User-Agent"))
	}
	if observed.Header.Get("Authorization") != "" || observed.Header.Get("Cookie") != "" {
		t.Fatalf("unexpected credentials in request headers: %v", observed.Header)
	}
}

func TestParseSemver(t *testing.T) {
	valid := map[string]string{
		"1.10.0": "1.10.0", "v1.10.0": "1.10.0", " V1.11.2 ": "1.11.2",
	}
	for raw, want := range valid {
		parsed, ok := parseSemver(raw)
		if !ok || parsed.String() != want {
			t.Fatalf("parseSemver(%q) = %v, %v; want %q", raw, parsed, ok, want)
		}
	}
	for _, raw := range []string{"", "1.10", "1.10.0-beta.1", "v1.10.x", "latest", "1.10.0.1"} {
		if _, ok := parseSemver(raw); ok {
			t.Fatalf("parseSemver(%q) should fail", raw)
		}
	}
	if !(semver{major: 1, minor: 10, patch: 1}).greaterThan(semver{major: 1, minor: 10, patch: 0}) {
		t.Fatal("patch comparison failed")
	}
	if !(semver{major: 2, minor: 0, patch: 0}).greaterThan(semver{major: 1, minor: 99, patch: 99}) {
		t.Fatal("major comparison failed")
	}
	if (semver{major: 1, minor: 10, patch: 0}).greaterThan(semver{major: 1, minor: 10, patch: 0}) {
		t.Fatal("equal versions must not compare greater")
	}
}
