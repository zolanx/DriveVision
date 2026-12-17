package plugins

import (
	"encoding/xml"
	"testing"
	"time"
)

func TestNormalizeDoubanUser(t *testing.T) {
	cases := map[string]string{
		"https://www.douban.com/people/alice/": "alice",
		"douban.com/people/bob":                "bob",
		"carol":                                "carol",
		"https://example.com/people/dave/":     "",
		"bad user":                             "",
	}
	for input, expected := range cases {
		if got := normalizeDoubanUser(input); got != expected {
			t.Fatalf("%s: expected %q, got %q", input, expected, got)
		}
	}
}

func TestParseDoubanInterestsFeed(t *testing.T) {
	body := []byte(`<?xml version="1.0"?><rss><channel>
	  <item><title><![CDATA[想看 示例电影]]></title><link>https://movie.douban.com/subject/12345/</link><pubDate>Wed, 16 Dec 2026 10:00:00 +0800</pubDate><creator>alice</creator></item>
	  <item><title>看过 其他电影</title><link>https://movie.douban.com/subject/67890/</link><pubDate>Wed, 16 Dec 2026 09:00:00 +0800</pubDate></item>
	</channel></rss>`)
	var feed doubanInterestsFeed
	if err := xml.Unmarshal(body, &feed); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(feed.Channel.Items) != 2 {
		t.Fatalf("expected 2 items, got %d", len(feed.Channel.Items))
	}
	first := feed.Channel.Items[0]
	if first.Title != "想看 示例电影" || first.Creator != "alice" {
		t.Fatalf("unexpected first item %#v", first)
	}
	if match := doubanSubjectPattern.FindStringSubmatch(first.Link); match == nil || match[1] != "12345" {
		t.Fatalf("unexpected subject id %#v", match)
	}
}

func TestParseRSSDateAndWindow(t *testing.T) {
	parsed := parseRSSDate("Wed, 16 Dec 2026 10:00:00 +0800")
	if parsed == nil {
		t.Fatal("expected parsed date")
	}
	now := parsed.Add(48 * time.Hour)
	if !withinDays(parsed, now, 7) {
		t.Fatal("expected within 7 days")
	}
	if withinDays(parsed, parsed.Add(30*24*time.Hour), 7) {
		t.Fatal("expected outside 7 days")
	}
	if withinDays(nil, now, 7) {
		t.Fatal("nil date must not match")
	}
}

func TestDoubanWishManifestConfig(t *testing.T) {
	for _, item := range builtinPlugins {
		if item.id != doubanWishPluginID {
			continue
		}
		manifest := builtinManifest(item)
		if len(manifest.ConfigFields) < 4 {
			t.Fatalf("expected douban-wish config fields, got %d", len(manifest.ConfigFields))
		}
		return
	}
	t.Fatal("douban-wish builtin missing")
}
