package domain

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"testing"

	"github.com/zolanx/drivevision/internal/store"
)

type inspectionTestCloudFS struct {
	children map[string][]CloudEntry
	moved    []string
	deleted  []string
}

func (fs *inspectionTestCloudFS) add(parent string, entry CloudEntry) {
	fs.children[parent] = append(fs.children[parent], entry)
}

func (fs *inspectionTestCloudFS) move(ids []string, target string) {
	wanted := map[string]bool{}
	for _, id := range ids {
		wanted[id] = true
		fs.moved = append(fs.moved, id)
	}
	moved := []CloudEntry{}
	for parent, entries := range fs.children {
		kept := entries[:0]
		for _, entry := range entries {
			if wanted[entry.ID] {
				moved = append(moved, entry)
				continue
			}
			kept = append(kept, entry)
		}
		fs.children[parent] = kept
	}
	fs.children[target] = append(fs.children[target], moved...)
}

func (fs *inspectionTestCloudFS) delete(ids []string) {
	wanted := map[string]bool{}
	for _, id := range ids {
		wanted[id] = true
		fs.deleted = append(fs.deleted, id)
	}
	for parent, entries := range fs.children {
		kept := entries[:0]
		for _, entry := range entries {
			if !wanted[entry.ID] {
				kept = append(kept, entry)
			}
		}
		fs.children[parent] = kept
	}
}

func TestInspectionStagingTransfersOnlyMissingEpisodeAndAllowedSubtitle(t *testing.T) {
	fs := &inspectionTestCloudFS{children: map[string][]CloudEntry{}}
	fs.add("", CloudEntry{ID: "library", Name: "Library", IsDir: true})
	fs.add("library", CloudEntry{ID: "drivevision", Name: ".drivevision", IsDir: true})
	fs.add("library", CloudEntry{ID: "show", Name: "Show", IsDir: true})
	fs.add("show", CloudEntry{ID: "target-season", Name: "Season 01", IsDir: true})

	service := &Service{}
	service.CloudList = func(_ context.Context, _ int64, parentID string) ([]CloudEntry, error) {
		return append([]CloudEntry(nil), fs.children[parentID]...), nil
	}
	service.CloudTransfer = func(_ context.Context, _ int64, _, _, targetPath string) (map[string]any, error) {
		if !strings.Contains(targetPath, "/.drivevision/staging-inspection-") {
			t.Fatalf("transfer target = %q, want inspection staging path", targetPath)
		}
		fs.add("drivevision", CloudEntry{ID: "staging", Name: "staging-inspection-task7-candidate9-account3", IsDir: true})
		fs.add("staging", CloudEntry{ID: "shared-dir", Name: "Show Season 01", IsDir: true})
		fs.add("shared-dir", CloudEntry{ID: "episode-1", Name: "Show.S01E01.mkv", Size: 100})
		fs.add("shared-dir", CloudEntry{ID: "episode-2", Name: "Show.S01E02.mkv", Size: 200})
		fs.add("shared-dir", CloudEntry{ID: "episode-3", Name: "Show.S01E03.mkv", Size: 300})
		fs.add("shared-dir", CloudEntry{ID: "sub-1-zh", Name: "Show.S01E01.zh-CN.srt", Size: 10})
		fs.add("shared-dir", CloudEntry{ID: "sub-2-zh", Name: "Show.S01E02.zh-CN.srt", Size: 11})
		fs.add("shared-dir", CloudEntry{ID: "sub-2-en", Name: "Show.S01E02.en.srt", Size: 12})
		return map[string]any{"files": []any{}}, nil
	}
	service.CloudMove = func(_ context.Context, _ int64, fileIDs []string, targetPath string) error {
		if targetPath != "/Library/Show/Season 01" {
			t.Fatalf("unexpected move target %q", targetPath)
		}
		fs.move(fileIDs, "target-season")
		return nil
	}
	service.CloudDelete = func(_ context.Context, _ int64, entries []CloudEntry) error {
		ids := make([]string, 0, len(entries))
		for _, entry := range entries {
			ids = append(ids, entry.ID)
		}
		fs.delete(ids)
		return nil
	}
	settings := &Settings{LibraryRoot: "/Library", SubtitleLanguages: []string{"zh-CN"}}
	subscription := store.Subscription{MediaType: "tv", SeasonNumber: 1}
	candidate := inspectionCandidate{ID: 9, Raw: ShareCandidate{ShareURL: "https://example.test/share"}}
	task := store.InspectionTask{ID: 7}
	account := store.CloudAccount{ID: 3}
	stagingPath := inspectionStagingPath(settings, task.ID, candidate.ID, account.ID)

	result, err := service.transferInspectionViaStaging(
		context.Background(), task, subscription, account, settings, candidate,
		[]int{2}, stagingPath, "/Library/Show/Season 01",
	)
	if err != nil {
		t.Fatalf("staged transfer: %v", err)
	}
	moved := append([]string(nil), fs.moved...)
	sort.Strings(moved)
	wantMoved := []string{"episode-2", "sub-2-zh"}
	if fmt.Sprint(moved) != fmt.Sprint(wantMoved) {
		t.Fatalf("moved IDs = %v, want %v", moved, wantMoved)
	}
	if len(fs.deleted) != 1 || fs.deleted[0] != "staging" {
		t.Fatalf("deleted staging entries = %v, want [staging]", fs.deleted)
	}
	files, _ := result["files"].([]any)
	if len(files) != 1 {
		t.Fatalf("verified transfer result = %#v, want one video", result)
	}
}

func TestSelectExistingInspectionVideosUsesOnlyMissingEpisodes(t *testing.T) {
	files := []inspectionStagedFile{
		{Entry: CloudEntry{ID: "episode-1", Name: "Show.S01E01.mkv", Size: 100}},
		{Entry: CloudEntry{ID: "episode-2-small", Name: "Show.S01E02.720p.mkv", Size: 200}},
		{Entry: CloudEntry{ID: "episode-2-large", Name: "Show.S01E02.1080p.mkv", Size: 400}},
		{Entry: CloudEntry{ID: "episode-3", Name: "Show.S01E03.mkv", Size: 300}},
	}
	selected := selectExistingInspectionVideos(
		files,
		store.Subscription{MediaType: "tv", SeasonNumber: 1},
		[]int{2},
	)
	if len(selected) != 1 || selected[0].Entry.ID != "episode-2-large" {
		t.Fatalf("selected existing videos = %+v, want largest E02 only", selected)
	}
}
