package domain

import "testing"

func TestParseImportWork(t *testing.T) {
	year := 2010
	movie := ParseImportWork("Inception.2010.1080p.BluRay.x264.mkv", "Inception (2010)")
	if movie.MediaType != "" || movie.Title != "Inception" || movie.Year == nil || *movie.Year != year {
		t.Fatalf("unexpected movie parse: %+v", movie)
	}
	episode := ParseImportWork("Some.Show.S02E03.1080p.WEB-DL.mkv", "Some Show (2020)")
	if episode.MediaType != "tv" || episode.SeasonNumber != 2 || episode.EpisodeNumber != 3 {
		t.Fatalf("unexpected episode parse: %+v", episode)
	}
	if episode.Title != "Some Show" || episode.Year != nil {
		t.Fatalf("unexpected episode title/year: %+v", episode)
	}
	chinese := ParseImportWork("三体.第05集.1080p.mp4", "三体")
	if chinese.MediaType != "tv" || chinese.EpisodeNumber != 5 || chinese.Title != "三体" {
		t.Fatalf("unexpected chinese parse: %+v", chinese)
	}
	fallback := ParseImportWork("S01E01.mkv", "The Office (2005)")
	if fallback.Title != "The Office" {
		t.Fatalf("expected folder fallback title, got %+v", fallback)
	}
	prefixedYear := ParseImportWork(
		"S01E01.再见，小水獭 - 巴布莓节.mkv",
		"S.【1998】水獭小宝贝全3季65集.国台粤日英五语中字【60.9G】【720P】",
	)
	if prefixedYear.Title != "水獭小宝贝" || prefixedYear.MediaType != "tv" ||
		prefixedYear.SeasonNumber != 1 || prefixedYear.EpisodeNumber != 1 {
		t.Fatalf("unexpected prefixed year folder parse: %+v", prefixedYear)
	}
	bracketedTitle := ParseImportWork(
		"[黑境].Black.Realm.2026.S01E17.2160p.WEB-DL.60Fps.MAXPLUS.H265.10bit.AAC.mp4",
		"[黑境].Black.Realm.2026.S01E17.2160p.WEB-DL.60Fps.MAXPLUS.H265.10bit.AAC.mp4",
	)
	if bracketedTitle.Title != "Black Realm" || bracketedTitle.MediaType != "tv" ||
		bracketedTitle.SeasonNumber != 1 || bracketedTitle.EpisodeNumber != 17 ||
		bracketedTitle.Year == nil || *bracketedTitle.Year != 2026 {
		t.Fatalf("unexpected bracketed title parse: %+v", bracketedTitle)
	}
	if len(bracketedTitle.AltTitles) != 1 || bracketedTitle.AltTitles[0] != "黑境" {
		t.Fatalf("expected bracketed title as alt title: %+v", bracketedTitle.AltTitles)
	}
}

func TestIsIgnoredImportName(t *testing.T) {
	ignored := []string{
		"Inception.2010.sample.mkv",
		"Movie.Trailer.mp4",
		"Movie.featurette.mkv",
		"电影.预告.mp4",
		"电影.花絮.mkv",
		"Movie.behind.the.scenes.mkv",
	}
	for _, name := range ignored {
		if !IsIgnoredImportName(name) {
			t.Fatalf("expected %q to be ignored", name)
		}
	}
	allowed := []string{"Inception.2010.mkv", "S01E01.mp4", "The.Extraordinary.mkv"}
	for _, name := range allowed {
		if IsIgnoredImportName(name) {
			t.Fatalf("expected %q to be kept", name)
		}
	}
}

func TestDirectoryRulesResolve(t *testing.T) {
	rules := `动漫:
  genre_ids: "16"

电影-华语:
  media_type: "movie"
  original_language: "zh,cn"

电影:
  media_type: "movie"

电视剧:
  media_type: "tv"
  release_year: "2015-2020"`
	detail := &MetadataDetail{
		MetadataSummary:  MetadataSummary{MediaType: "movie", GenreIDs: []int{878}, Year: intPtr(2010)},
		OriginalLanguage: stringPtr("en"),
	}
	path, err := ResolveDirectoryPath(rules, detail)
	if err != nil || path != "电影" {
		t.Fatalf("movie path = %q, err=%v", path, err)
	}
	detail.MediaType = "movie"
	detail.OriginalLanguage = stringPtr("zh")
	path, err = ResolveDirectoryPath(rules, detail)
	if err != nil || path != "电影-华语" {
		t.Fatalf("chinese movie path = %q, err=%v", path, err)
	}
	detail.MediaType = "tv"
	detail.Year = intPtr(2018)
	path, err = ResolveDirectoryPath(rules, detail)
	if err != nil || path != "电视剧" {
		t.Fatalf("tv path = %q, err=%v", path, err)
	}
	detail.Year = intPtr(2010)
	if _, err := ResolveDirectoryPath(rules, detail); err == nil {
		t.Fatal("expected unresolved tv path")
	}
	if _, err := ParseDirectoryRules("bad line"); err == nil {
		t.Fatal("expected invalid yaml error")
	}
	if _, err := ParseDirectoryRules("\t动漫:\n\t\tgenre_ids: \"16\""); err == nil {
		t.Fatal("expected tab indentation error")
	}
}
