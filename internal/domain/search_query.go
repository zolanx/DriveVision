package domain

import (
	"regexp"
	"strings"
)

var (
	seasonQualifierChinese = regexp.MustCompile(`第\s*[0-9一二三四五六七八九十百]+\s*季`)
	seasonQualifierEnglish = regexp.MustCompile(`(?i)\bseason\s*\d+\b`)
	seasonQualifierShort   = regexp.MustCompile(`(?i)\bS\d{1,2}\b`)
	seasonQualifierAll     = regexp.MustCompile(`全\s*\d*\s*季`)
	seasonQualifierStatus  = regexp.MustCompile(`[（(]\s*(?:已完结|全集|全季)\s*[）)]`)
	queryWhitespace        = regexp.MustCompile(`\s+`)
)

func stripSeasonQualifier(query string) string {
	query = seasonQualifierChinese.ReplaceAllString(query, " ")
	query = seasonQualifierEnglish.ReplaceAllString(query, " ")
	query = seasonQualifierShort.ReplaceAllString(query, " ")
	query = seasonQualifierAll.ReplaceAllString(query, " ")
	query = seasonQualifierStatus.ReplaceAllString(query, " ")
	return strings.TrimSpace(queryWhitespace.ReplaceAllString(query, " "))
}
