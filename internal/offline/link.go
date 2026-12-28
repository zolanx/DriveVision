package offline

import (
	"encoding/base32"
	"encoding/hex"
	"errors"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

type Link struct {
	Protocol string
	URL      string
	Key      string
	Name     string
	Size     int64
}

var errInvalidLink = errors.New("离线下载链接无效，请检查 ED2K 或磁力链接。")

// ParseLink 保留提交给网盘的链接，Key 仅用于识别同一资源。
func ParseLink(raw string) (Link, error) {
	raw = strings.TrimSpace(raw)
	if strings.IndexFunc(raw, unicode.IsControl) >= 0 {
		return Link{}, errInvalidLink
	}
	scheme, rest, _ := strings.Cut(raw, ":")
	switch strings.ToLower(scheme) {
	case "ed2k":
		return parseED2K(raw, rest)
	case "magnet":
		return parseMagnet(raw, rest)
	default:
		return Link{}, errInvalidLink
	}
}

func parseED2K(raw, rest string) (Link, error) {
	fields := strings.Split(rest, "|")
	if len(fields) < 6 || fields[0] != "//" || fields[1] != "file" || fields[len(fields)-1] != "/" {
		return Link{}, errInvalidLink
	}
	name, err := url.PathUnescape(fields[2])
	if err != nil || strings.TrimSpace(name) == "" || !validLinkName(name) {
		return Link{}, errInvalidLink
	}
	size, err := strconv.ParseUint(fields[3], 10, 63)
	if err != nil || size == 0 || !validHexHash(fields[4], 32) {
		return Link{}, errInvalidLink
	}
	key := "ed2k:" + strings.ToLower(fields[4]) + ":" + strconv.FormatUint(size, 10)
	return Link{Protocol: "ed2k", URL: raw, Key: key, Name: name, Size: int64(size)}, nil
}

func parseMagnet(raw, rest string) (Link, error) {
	query, ok := strings.CutPrefix(rest, "?")
	if !ok {
		return Link{}, errInvalidLink
	}
	query, _, _ = strings.Cut(query, "#")
	values, err := url.ParseQuery(query)
	if err != nil || !validLinkName(values.Get("dn")) {
		return Link{}, errInvalidLink
	}
	var infoHash string
	for _, topic := range values["xt"] {
		hash, ok := strings.CutPrefix(strings.ToLower(topic), "urn:btih:")
		if !ok {
			continue
		}
		if len(hash) == 32 {
			decoded, err := base32.StdEncoding.DecodeString(strings.ToUpper(hash))
			if err != nil {
				return Link{}, errInvalidLink
			}
			hash = hex.EncodeToString(decoded)
		}
		if !validHexHash(hash, 40) || (infoHash != "" && infoHash != hash) {
			return Link{}, errInvalidLink
		}
		infoHash = hash
	}
	if infoHash == "" {
		return Link{}, errInvalidLink
	}
	var size uint64
	if length := values.Get("xl"); length != "" {
		size, err = strconv.ParseUint(length, 10, 63)
		if err != nil {
			return Link{}, errInvalidLink
		}
	}
	return Link{Protocol: "magnet", URL: raw, Key: "magnet:" + infoHash, Name: values.Get("dn"), Size: int64(size)}, nil
}

func validLinkName(name string) bool {
	return utf8.ValidString(name) && strings.IndexFunc(name, unicode.IsControl) < 0
}

func validHexHash(hash string, length int) bool {
	if len(hash) != length {
		return false
	}
	_, err := hex.DecodeString(hash)
	return err == nil
}
