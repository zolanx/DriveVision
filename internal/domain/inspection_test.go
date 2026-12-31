package domain

import (
	"reflect"
	"testing"
)

func TestBuildMediaSearchQueries(t *testing.T) {
	queries := BuildMediaSearchQueries("示例剧", []string{"Example Show"}, "tv", 2, 3,
		nil, []int{1, 2})
	expected := []string{"示例剧", "示例剧 第2季 第1集", "示例剧 第2季 第2集", "示例剧 第2季", "Example Show"}
	if !reflect.DeepEqual(queries, expected) {
		t.Fatalf("unexpected queries %#v", queries)
	}
	single := BuildMediaSearchQueries("单季剧", nil, "tv", 1, 1, nil, []int{3})
	expectedSingle := []string{"单季剧", "单季剧 第3集"}
	if !reflect.DeepEqual(single, expectedSingle) {
		t.Fatalf("unexpected single-season queries %#v", single)
	}
	year := 2024
	movie := BuildMediaSearchQueries("示例电影", nil, "movie", 0, 0, &year, nil)
	expectedMovie := []string{"示例电影", "示例电影 2024"}
	if !reflect.DeepEqual(movie, expectedMovie) {
		t.Fatalf("unexpected movie queries %#v", movie)
	}
}

func TestEpisodeCoverageRank(t *testing.T) {
	rank := func(title string, missing ...int) int {
		return episodeCoverageRank(title, ParseEpisodeRange(title), 1, missing)
	}
	if rank("S01E02", 2) <= rank("全12集", 2) {
		t.Fatal("a single missing episode should prefer a single file")
	}
	if rank("S01E01-E12", 2, 5, 8) <= rank("S01E01-E06", 2, 5, 8) {
		t.Fatal("prefer coverage of more missing episodes")
	}
	if rank("S02E01", 1) != 0 || rank("更新至08集", 1, 2) != 0 {
		t.Fatal("wrong season or unspecified range cannot establish coverage")
	}
}

func TestParseEpisodeRange(t *testing.T) {
	cases := map[string]string{
		"示例剧 S01E05":        "S1E5",
		"示例剧 S01E01-E12":    "S1E1-12",
		"示例剧 S01E01-S02E05": "S1E1-S2E5",
		"示例剧 全12集":          "1-12",
		"示例剧 第3集":           "3",
		"示例剧 第3-5集":         "3-5",
	}
	for title, expected := range cases {
		parsed := ParseEpisodeRange(title)
		if parsed == nil || *parsed != expected {
			t.Fatalf("%s: expected %s, got %#v", title, expected, parsed)
		}
	}
	if ParseEpisodeRange("示例剧 更新至08集") != nil {
		t.Fatal("unexpected range for unbounded title")
	}
}

func TestEpisodeRangeMatches(t *testing.T) {
	rangeValue := "S1E1-12"
	if !EpisodeRangeMatches(&rangeValue, []int{3}, 1) {
		t.Fatal("expected season 1 to match")
	}
	if EpisodeRangeMatches(&rangeValue, []int{3}, 2) {
		t.Fatal("expected season 2 not to match")
	}
	crossSeason := "S1E1-S2E5"
	if !EpisodeRangeMatches(&crossSeason, []int{6}, 1) {
		t.Fatal("expected start season tail to match")
	}
	if !EpisodeRangeMatches(&crossSeason, []int{3}, 2) {
		t.Fatal("expected end season head to match")
	}
	single := "S2E10"
	if EpisodeRangeMatches(&single, []int{3}, 2) {
		t.Fatal("expected single episode mismatch")
	}
}
