package update

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	ReleasesURL     = "https://api.github.com/repos/zolanx/DriveVision/releases?per_page=30"
	releasesPageURL = "https://github.com/zolanx/DriveVision/releases/tag/"
)

type Result struct {
	CurrentVersion  string    `json:"currentVersion"`
	LatestVersion   string    `json:"latestVersion,omitempty"`
	UpdateAvailable bool      `json:"updateAvailable"`
	ReleaseName     string    `json:"releaseName,omitempty"`
	ReleaseURL      string    `json:"releaseUrl,omitempty"`
	CheckedAt       time.Time `json:"checkedAt"`
}

type semver struct {
	major int
	minor int
	patch int
}

func (v semver) String() string {
	return fmt.Sprintf("%d.%d.%d", v.major, v.minor, v.patch)
}

func (v semver) greaterThan(other semver) bool {
	if v.major != other.major {
		return v.major > other.major
	}
	if v.minor != other.minor {
		return v.minor > other.minor
	}
	return v.patch > other.patch
}

func parseSemver(raw string) (semver, bool) {
	value := strings.TrimSpace(raw)
	value = strings.TrimPrefix(value, "v")
	value = strings.TrimPrefix(value, "V")
	parts := strings.Split(value, ".")
	if len(parts) != 3 {
		return semver{}, false
	}
	numbers := make([]int, 3)
	for index, part := range parts {
		if part == "" {
			return semver{}, false
		}
		for _, char := range part {
			if char < '0' || char > '9' {
				return semver{}, false
			}
		}
		number, err := strconv.Atoi(part)
		if err != nil {
			return semver{}, false
		}
		numbers[index] = number
	}
	return semver{major: numbers[0], minor: numbers[1], patch: numbers[2]}, true
}

type release struct {
	TagName    string `json:"tag_name"`
	Name       string `json:"name"`
	Draft      bool   `json:"draft"`
	Prerelease bool   `json:"prerelease"`
	HTMLURL    string `json:"html_url"`
}

// Check queries the public GitHub Releases list once. It never sends
// credentials and ignores draft, prerelease and non-semver releases.
func Check(ctx context.Context, client *http.Client, currentVersion string) (Result, error) {
	return check(ctx, client, currentVersion, ReleasesURL)
}

func check(ctx context.Context, client *http.Client, currentVersion, endpoint string) (Result, error) {
	current, ok := parseSemver(currentVersion)
	if !ok {
		return Result{}, errors.New("invalid current version")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return Result{}, errors.New("update check unavailable")
	}
	request.Header.Set("Accept", "application/vnd.github+json")
	request.Header.Set("User-Agent", "DriveVision/"+current.String())
	response, err := client.Do(request)
	if err != nil {
		return Result{}, errors.New("update check request failed")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return Result{}, fmt.Errorf("update check failed with status %d", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, 4<<20))
	if err != nil {
		return Result{}, errors.New("update check response unreadable")
	}
	var releases []release
	if err := json.Unmarshal(body, &releases); err != nil {
		return Result{}, errors.New("update check response invalid")
	}
	result := Result{CurrentVersion: current.String(), CheckedAt: time.Now().UTC()}
	var latest semver
	var latestRelease release
	found := false
	for _, item := range releases {
		if item.Draft || item.Prerelease {
			continue
		}
		version, ok := parseSemver(item.TagName)
		if !ok {
			continue
		}
		if !found || version.greaterThan(latest) {
			latest = version
			latestRelease = item
			found = true
		}
	}
	if !found {
		return result, nil
	}
	result.LatestVersion = latest.String()
	result.ReleaseName = strings.TrimSpace(latestRelease.Name)
	if result.ReleaseName == "" {
		result.ReleaseName = strings.TrimSpace(latestRelease.TagName)
	}
	if latest.greaterThan(current) {
		result.UpdateAvailable = true
		result.ReleaseURL = releasePageURL(latestRelease)
	}
	return result, nil
}

func releasePageURL(item release) string {
	if parsed, err := url.Parse(strings.TrimSpace(item.HTMLURL)); err == nil &&
		parsed.Scheme == "https" &&
		strings.EqualFold(parsed.Hostname(), "github.com") &&
		strings.HasPrefix(parsed.Path, "/zolanx/DriveVision/") {
		return parsed.String()
	}
	return releasesPageURL + url.PathEscape(strings.TrimSpace(item.TagName))
}
