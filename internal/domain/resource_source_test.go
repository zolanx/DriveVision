package domain

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

func TestNormalizeShareCandidate(t *testing.T) {
	candidate, ok := normalizeShareCandidate(ResourceSearchCandidate{
		CloudClientID: "baidu",
		ShareURL:      "HTTPS://PAN.QUARK.CN/s/AbC/?pwd=1234&foo=bar#fragment",
		Title:         "示例剧 S02E01-E12",
		Size:          "12.5 GiB",
		EpisodeRange:  "S02E01-E12",
		Source:        "pansou",
	})
	if !ok {
		t.Fatal("valid candidate rejected")
	}
	if candidate.CloudClientID != "quark" ||
		candidate.ShareURL != "https://pan.quark.cn/s/AbC?foo=bar" ||
		candidate.Title != "示例剧 S02E01-E12" {
		t.Fatalf("unexpected normalized candidate: %+v", candidate)
	}
	if candidate.AccessCode == nil || *candidate.AccessCode != "1234" {
		t.Fatalf("access code = %#v", candidate.AccessCode)
	}
	if candidate.SizeBytes == nil || *candidate.SizeBytes != 13_421_772_800 {
		t.Fatalf("size bytes = %#v", candidate.SizeBytes)
	}
	if candidate.EpisodeRange == nil || *candidate.EpisodeRange != "S2E1-12" {
		t.Fatalf("episode range = %#v", candidate.EpisodeRange)
	}
	if candidate.Source == nil || *candidate.Source != "pansou" {
		t.Fatalf("source = %#v", candidate.Source)
	}

	declared, ok := normalizeShareCandidate(ResourceSearchCandidate{
		CloudClientID: "QUARK",
		ShareURL:      "https://example.com/s/shared?code=4321",
	})
	if !ok || declared.CloudClientID != "quark" || declared.AccessCode == nil || *declared.AccessCode != "4321" {
		t.Fatalf("declared cloud client candidate = %+v, ok=%t", declared, ok)
	}
	if declared.Title != "https://example.com/s/shared" || declared.SizeBytes != nil {
		t.Fatalf("fallback metadata = %+v", declared)
	}

	for _, invalid := range []ResourceSearchCandidate{
		{CloudClientID: "quark", ShareURL: "ftp://pan.quark.cn/s/abc"},
		{CloudClientID: "unknown", ShareURL: "https://example.com/s/abc"},
		{ShareURL: "https://example.com/s/abc"},
	} {
		if _, ok := normalizeShareCandidate(invalid); ok {
			t.Fatalf("invalid candidate accepted: %+v", invalid)
		}
	}
}

func TestSearchShareCandidatesUsesResourceSearchAndDeduplicates(t *testing.T) {
	var received ResourceSearchRequest
	service := &Service{}
	service.ResourceSearch = func(_ context.Context, request ResourceSearchRequest) (ResourceSearchResponse, error) {
		received = request
		return ResourceSearchResponse{
			AvailableSources: 1,
			Candidates: []ResourceSearchCandidate{
				{CloudClientID: "quark", ShareURL: "https://pan.quark.cn/s/abc?pwd=1111", Title: "Example"},
				{CloudClientID: "quark", ShareURL: "https://PAN.QUARK.CN/s/abc/?pwd=2222", Title: "Example duplicate"},
				{CloudClientID: "uc", ShareURL: "https://drive.uc.cn/s/abc", Title: "Different cloud"},
			},
		}, nil
	}

	request := ResourceSearchRequest{
		Query: "Example", CloudClientIDs: []string{"quark"}, MediaType: "tv",
		SeasonNumber: 2, EpisodeNumbers: []int{3, 4},
	}
	candidates, err := service.SearchShareCandidates(context.Background(), request)
	if err != nil {
		t.Fatalf("search share candidates: %v", err)
	}
	if !reflect.DeepEqual(received, request) {
		t.Fatalf("request = %+v, want %+v", received, request)
	}
	if len(candidates) != 2 {
		t.Fatalf("candidate count = %d, want 2: %+v", len(candidates), candidates)
	}
	if candidates[0].ShareURL != "https://pan.quark.cn/s/abc" || candidates[0].AccessCode == nil || *candidates[0].AccessCode != "1111" {
		t.Fatalf("first candidate = %+v", candidates[0])
	}
}

func TestSearchShareCandidatesSkipsWhenNoSourceAvailable(t *testing.T) {
	called := false
	service := &Service{ResourceSearch: func(context.Context, ResourceSearchRequest) (ResourceSearchResponse, error) {
		called = true
		return ResourceSearchResponse{AvailableSources: 0}, nil
	}}
	candidates, err := service.SearchShareCandidates(context.Background(), ResourceSearchRequest{Query: "Example"})
	if err != nil {
		t.Fatalf("no available source returned error: %v", err)
	}
	if !called || len(candidates) != 0 {
		t.Fatalf("called=%t candidates=%+v", called, candidates)
	}

	service.ResourceSearch = nil
	candidates, err = service.SearchShareCandidates(context.Background(), ResourceSearchRequest{Query: "Example"})
	if err != nil || len(candidates) != 0 {
		t.Fatalf("unconfigured callback result: candidates=%+v err=%v", candidates, err)
	}
}

func TestSearchCandidateQueriesDeduplicatesAndIsolatesErrors(t *testing.T) {
	var queries []string
	service := &Service{ResourceSearch: func(_ context.Context, request ResourceSearchRequest) (ResourceSearchResponse, error) {
		queries = append(queries, request.Query)
		switch request.Query {
		case "Example":
			return ResourceSearchResponse{
				AvailableSources: 1,
				Candidates: []ResourceSearchCandidate{{
					CloudClientID: "quark", ShareURL: "https://pan.quark.cn/s/shared?pwd=1111", Title: "Example",
				}},
			}, nil
		case "Example 2":
			return ResourceSearchResponse{
				AvailableSources: 1,
				Candidates: []ResourceSearchCandidate{{
					CloudClientID: "quark", ShareURL: "https://pan.quark.cn/s/shared?pwd=2222", Title: "Example duplicate",
				}},
			}, nil
		default:
			return ResourceSearchResponse{}, errors.New("temporary failure")
		}
	}}
	base := ResourceSearchRequest{
		CloudClientIDs: []string{"quark"}, MediaType: "tv", SeasonNumber: 1, EpisodeNumbers: []int{2},
	}
	candidates, err := service.searchCandidateQueries(context.Background(), 0, base, []string{"Example", " example ", "Example 2"}, 4)
	if err != nil {
		t.Fatalf("search candidate queries: %v", err)
	}
	if !reflect.DeepEqual(queries, []string{"Example", "Example 2"}) {
		t.Fatalf("queries = %#v", queries)
	}
	if len(candidates) != 1 || candidates[0].ShareURL != "https://pan.quark.cn/s/shared" {
		t.Fatalf("candidates = %+v", candidates)
	}

	service.ResourceSearch = func(context.Context, ResourceSearchRequest) (ResourceSearchResponse, error) {
		return ResourceSearchResponse{}, errors.New("upstream failed")
	}
	if _, err := service.searchCandidateQueries(context.Background(), 0, base, []string{"Example"}, 1); err == nil {
		t.Fatal("all queries failing should return an error")
	}
}

func TestEnabledCloudClientIDsOnlyReturnsEnabledInstalledClients(t *testing.T) {
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	now := time.Now().UTC()
	rows := []store.PluginInstallation{
		{PluginID: "quark", Enabled: true, Status: "installed", Config: "{}", Manifest: "{}", InstalledAt: now, Version: "1.0.0", Source: "builtin"},
		{PluginID: "pan115", Enabled: true, Status: "installed", Config: "{}", Manifest: "{}", InstalledAt: now, Version: "1.0.0", Source: "builtin"},
		{PluginID: "uc", Enabled: false, Status: "installed", Config: "{}", Manifest: "{}", InstalledAt: now, Version: "1.0.0", Source: "builtin"},
		{PluginID: "guangya", Enabled: true, Status: "disabled", Config: "{}", Manifest: "{}", InstalledAt: now, Version: "1.0.0", Source: "builtin"},
		{PluginID: "tianyi", Enabled: true, Status: "installed", Config: "{}", Manifest: "{}", InstalledAt: now, Version: "1.0.0", Source: "builtin"},
	}
	for index := range rows {
		if err := db.SavePluginInstallation(ctx, &rows[index]); err != nil {
			t.Fatalf("save plugin %s: %v", rows[index].PluginID, err)
		}
	}
	ids, err := service.enabledCloudClientIDs(ctx)
	if err != nil {
		t.Fatalf("enabled cloud client ids: %v", err)
	}
	if !reflect.DeepEqual(ids, []string{"pan115", "quark", "tianyi"}) {
		t.Fatalf("enabled cloud client ids = %#v", ids)
	}
}
