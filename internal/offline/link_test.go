package offline_test

import (
	"strings"
	"testing"

	"github.com/zolanx/drivevision/internal/offline"
)

func TestParseLinkED2KUsesFileHashAndSize(t *testing.T) {
	const raw = "ed2k://|file|%E5%89%A7%20S02E05+Sub.mkv|2986344448|0123456789ABCDEF0123456789ABCDEF|/"
	file, err := offline.ParseLink(" " + raw + "\n")
	if err != nil || file.Protocol != "ed2k" || file.URL != raw || file.Name != "剧 S02E05+Sub.mkv" || file.Size != 2986344448 || file.Key == "" {
		t.Fatalf("file = %+v, err = %v", file, err)
	}
	renamed, err := offline.ParseLink("ED2K://|file|other.mkv|2986344448|0123456789abcdef0123456789abcdef|h=ABC|/")
	if err != nil || renamed.Key != file.Key {
		t.Fatalf("renamed file = %+v, err = %v", renamed, err)
	}
	resized, err := offline.ParseLink("ed2k://|file|other.mkv|123|0123456789abcdef0123456789abcdef|/")
	if err != nil || resized.Key == file.Key {
		t.Fatalf("resized file = %+v, err = %v", resized, err)
	}
}

func TestParseLinkMagnetUsesInfoHashAcrossEncodings(t *testing.T) {
	const raw = "magnet:?dn=S02E05+%E5%89%A7&xt=urn%3Abtih%3A000102030405060708090A0B0C0D0E0F10111213&xl=123&tr=https%3A%2F%2Fexample.org"
	file, err := offline.ParseLink(raw)
	if err != nil || file.Protocol != "magnet" || file.URL != raw || file.Name != "S02E05 剧" || file.Size != 123 || file.Key == "" {
		t.Fatalf("file = %+v, err = %v", file, err)
	}
	plain, err := offline.ParseLink("MAGNET:?xt=urn:btih:aaaqeayeaudaocajbifqydiob4ibceqt")
	if err != nil || plain.Key != file.Key || plain.Name != "" || plain.Size != 0 {
		t.Fatalf("unnamed magnet = %+v, err = %v", plain, err)
	}
}

func TestParseLinkRejectsInvalidLinksWithoutEchoingInput(t *testing.T) {
	const hash = "0123456789abcdef0123456789abcdef"
	for _, raw := range []string{
		"https://example.org/secret",
		"ed2k://|file|secret|1|bad|/",
		"ed2k://|file|secret|0|" + hash + "|/",
		"ed2k://|file||1|" + hash + "|/",
		"ed2k://|file|secret|-1|" + hash + "|/",
		"ed2k://|file|secret%00|1|" + hash + "|/",
		"ed2k://|file|secret|1|" + hash,
		"magnet:?dn=secret",
		"magnet:?xt=urn:btih:secret",
		"magnet:?xt=urn:btih:" + hash + "zzzzzzzz&dn=secret",
		"magnet:?xt=urn:btih:" + hash + "12345678&dn=secret%0A",
		"magnet:?xt=urn:btih:" + hash + "12345678&xl=-1",
		"magnet:?xt=urn:btih:" + hash + "12345678&xt=urn:btih:" + hash + "12345679",
	} {
		if _, err := offline.ParseLink(raw); err == nil || strings.Contains(err.Error(), "secret") {
			t.Errorf("expected a redacted validation error for %q, got %v", raw, err)
		}
	}
}
