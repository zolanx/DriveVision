package domain

import (
	"context"
	"testing"
)

func TestDefaultFolderNamingFormat(t *testing.T) {
	year := 1998
	cases := []struct {
		name        string
		title       string
		year        *int
		metadataSrc string
		externalID  string
		want        string
	}{
		{"all fields", "水獭小宝贝", &year, "tmdb", "4230", "水獭小宝贝 (1998) {tmdb-4230}"},
		{"missing year", "水獭小宝贝", nil, "tmdb", "4230", "水獭小宝贝 {tmdb-4230}"},
		{"missing external id", "水獭小宝贝", &year, "tmdb", "", "水獭小宝贝 (1998)"},
		{"missing title", "", &year, "tmdb", "4230", "(1998) {tmdb-4230}"},
		{"all missing", "", nil, "tmdb", "", "未命名"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := WorkFolderName(&Settings{}, tc.title, tc.year, tc.metadataSrc, tc.externalID)
			if got != tc.want {
				t.Fatalf("folder name = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestDefaultMovieNamingFormat(t *testing.T) {
	year := 2026
	base := NamingValues{TitleZh: "示例电影", Year: &year, Resolution: "1080p", VideoCodec: "H264"}
	if got := BuildNamingStem(defaultMovieNamingParts(), base); got != "示例电影 2026 1080p H264" {
		t.Fatalf("movie name = %q", got)
	}
	withoutResolution := base
	withoutResolution.Resolution = ""
	if got := BuildNamingStem(defaultMovieNamingParts(), withoutResolution); got != "示例电影 2026 H264" {
		t.Fatalf("movie name without resolution = %q", got)
	}
	empty := NamingValues{}
	if got := BuildNamingStem(defaultMovieNamingParts(), empty); got != "" {
		t.Fatalf("empty movie name = %q", got)
	}
}

func TestDefaultEpisodeNamingFormat(t *testing.T) {
	season := 1
	episode := 1
	values := NamingValues{
		TitleZh: "示例剧集", SeasonNumber: &season, EpisodeNumber: &episode, EpisodePadding: 2,
		Resolution: "1080p", VideoCodec: "H264",
	}
	if got := BuildNamingStem(defaultNamingParts(), values); got != "示例剧集 S01E01 1080p H264" {
		t.Fatalf("episode name = %q", got)
	}
	values.Resolution = ""
	if got := BuildNamingStem(defaultNamingParts(), values); got != "示例剧集 S01E01 H264" {
		t.Fatalf("episode name without resolution = %q", got)
	}
	values.SeasonNumber = nil
	if got := BuildNamingStem(defaultNamingParts(), values); got != "示例剧集 E01 H264" {
		t.Fatalf("episode name without season = %q", got)
	}
}

func TestBuildNamingStemComposesBracketSeparators(t *testing.T) {
	year := 2026
	values := NamingValues{
		TitleZh: "示例电影", Year: &year, Resolution: "1080p", VideoCodec: "H264",
		Edition: "导演剪辑版", ExternalID: "123", MetadataSource: "tmdb",
	}
	parts := []NamingPart{
		{Type: "field", Value: "titleZh"},
		{Type: "separator", Value: " "},
		{Type: "separator", Value: "("},
		{Type: "field", Value: "year"},
		{Type: "separator", Value: ")"},
		{Type: "separator", Value: " "},
		{Type: "separator", Value: "{"},
		{Type: "field", Value: "edition"},
		{Type: "separator", Value: "}"},
		{Type: "separator", Value: " "},
		{Type: "field", Value: "videoCodec"},
	}
	if got := BuildNamingStem(parts, values); got != "示例电影 (2026) {导演剪辑版} H264" {
		t.Fatalf("bracketed name = %q", got)
	}
	values.Edition = ""
	if got := BuildNamingStem(parts, values); got != "示例电影 (2026) H264" {
		t.Fatalf("name without edition = %q", got)
	}
	values.Year = nil
	if got := BuildNamingStem(parts, values); got != "示例电影 H264" {
		t.Fatalf("name without year = %q", got)
	}
}

func TestBuildNamingStemKeepsUnmatchedBracketsLiteral(t *testing.T) {
	year := 2026
	parts := []NamingPart{
		{Type: "field", Value: "titleZh"},
		{Type: "separator", Value: " ("},
		{Type: "field", Value: "year"},
	}
	got := BuildNamingStem(parts, NamingValues{TitleZh: "示例电影", Year: &year})
	if got != "示例电影 (2026" {
		t.Fatalf("unmatched bracket name = %q", got)
	}
}

func TestParseVideoMetadataEdition(t *testing.T) {
	cases := []struct {
		name       string
		want       string
		resolution string
		videoCodec string
	}{
		{"The.Matrix.1999.Directors.Cut.1080p.BluRay.x264.mkv", "导演剪辑版", "1080p", "H264"},
		{"The.Matrix.1999.Director's.Cut.2160p.WEB-DL.H265.mkv", "导演剪辑版", "2160p", "H265"},
		{"指环王3.加长版.2003.1080p.mkv", "加长版", "1080p", ""},
		{"Blade.Runner.1982.Final.Cut.1080p.mkv", "最终剪辑版", "1080p", ""},
		{"Watchmen.2009.Ultimate.Cut.1080p.mkv", "终极剪辑版", "1080p", ""},
		{"死侍.2016.未删减版.1080p.mkv", "未删减版", "1080p", ""},
		{"Titanic.1997.Unrated.1080p.mkv", "未删减版", "1080p", ""},
		{"Star.Wars.1977.Theatrical.Cut.1080p.mkv", "剧场版", "1080p", ""},
		{"Apocalypse.Now.1979.Redux.1080p.mkv", "重剪版", "1080p", ""},
		{"The.Godfather.1972.Remastered.1080p.mkv", "修复版", "1080p", ""},
		{"Some.Movie.2010.1080p.WEB-DL.H264.mkv", "", "1080p", "H264"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ParseVideoMetadata(tc.name)
			if got.Edition != tc.want {
				t.Fatalf("edition = %q, want %q", got.Edition, tc.want)
			}
			if got.Resolution != tc.resolution || got.VideoCodec != tc.videoCodec {
				t.Fatalf("metadata = %+v", got)
			}
		})
	}
}

func TestNamingDefaultsUpgradeLegacyDefaultsOnly(t *testing.T) {
	service, _, _ := notificationTestService(t)
	ctx := context.Background()
	if err := service.Store.PutSettingValue(ctx, "folderNamingParts", legacyDefaultFolderNamingParts()); err != nil {
		t.Fatalf("seed folder naming: %v", err)
	}
	if err := service.Store.PutSettingValue(ctx, "movieNamingParts", legacyDefaultMovieNamingParts()); err != nil {
		t.Fatalf("seed movie naming: %v", err)
	}
	customTV := []NamingPart{
		{Type: "field", Value: "titleZh"},
		{Type: "separator", Value: " - "},
		{Type: "field", Value: "episodeE"},
	}
	if err := service.Store.PutSettingValue(ctx, "namingParts", customTV); err != nil {
		t.Fatalf("seed episode naming: %v", err)
	}
	if err := service.EnsureDefaults(ctx); err != nil {
		t.Fatalf("ensure defaults: %v", err)
	}
	settings, err := service.GetSettings(ctx)
	if err != nil {
		t.Fatalf("load settings: %v", err)
	}
	if !namingPartsEqual(settings.FolderNamingParts, defaultFolderNamingParts()) {
		t.Fatalf("folder naming not upgraded: %#v", settings.FolderNamingParts)
	}
	if !namingPartsEqual(settings.MovieNamingParts, defaultMovieNamingParts()) {
		t.Fatalf("movie naming not upgraded: %#v", settings.MovieNamingParts)
	}
	if !namingPartsEqual(settings.NamingParts, customTV) {
		t.Fatalf("custom episode naming changed: %#v", settings.NamingParts)
	}
	if _, err := service.SaveSettings(ctx, map[string]any{"movieNamingParts": legacyDefaultMovieNamingParts()}); err != nil {
		t.Fatalf("save legacy movie naming: %v", err)
	}
	if err := service.EnsureDefaults(ctx); err != nil {
		t.Fatalf("ensure defaults again: %v", err)
	}
	settings, err = service.GetSettings(ctx)
	if err != nil {
		t.Fatalf("reload settings: %v", err)
	}
	if !namingPartsEqual(settings.MovieNamingParts, legacyDefaultMovieNamingParts()) {
		t.Fatalf("explicit legacy choice overwritten: %#v", settings.MovieNamingParts)
	}
}
