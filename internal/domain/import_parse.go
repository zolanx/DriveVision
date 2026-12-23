package domain

import (
	"path"
	"regexp"
	"strconv"
	"strings"
)

type ImportWorkKey struct {
	Key           string
	Title         string
	Year          *int
	MediaType     string
	SeasonNumber  int
	EpisodeNumber int
	IsEpisode     bool
}

var importYearPattern = regexp.MustCompile(`(?:^|[.\s_\-\[\(])((?:19|20)\d{2})(?:$|[.\s_\]\)])`)
var importBracketYearPattern = regexp.MustCompile(`[\(\[（【]((?:19|20)\d{2})[\)\]）】]`)
var importEpisodePattern = regexp.MustCompile(`(?i)S\d{1,2}[\s._-]*E\d{1,4}|第\s*\d{1,4}\s*[集话]|(?:^|[\s._(\[-])(?:E|EP)\s*\d{1,4}`)
var importQualityPattern = regexp.MustCompile(`(?i)(?:^|[\s._\-\[\(])(2160p|1080p|720p|480p|4k|web[ ._-]?dl|web[ ._-]?rip|blu[ ._-]?ray|bdremux|bdrip|hdtv|remux|x265|x264|h[ ._-]?265|h[ ._-]?264|hevc|avc|dts|aac|ac3|eac3|truehd)(?:$|[\s._\-\]\)])`)
var importIgnoredEnglishPattern = regexp.MustCompile(`(?i)(?:^|[.\s_\-\[\(])(sample|trailers?|teasers?|featurettes?|extras?|bonus|behind[.\s_-]*the[.\s_-]*scenes)(?:$|[.\s_\-\]\)])`)
var importIgnoredChineseTokens = []string{"预告", "花絮", "特辑", "幕后", "片花", "彩蛋", "样片"}
var importSeasonSuffixPattern = regexp.MustCompile(`(?i)(?:^|[.\s_\-\[\(【（])(?:S\d{1,2}|season\s*\d{1,2}|第\s*\d{1,2}\s*季)(?:$|[.\s_\-\]\)】）])`)
var importSeasonRangePattern = regexp.MustCompile(`(?i)全\s*\d{1,2}\s*季|(?:^|[.\s_\-\[\(【（])(?:共\s*\d{1,4}\s*集|\d{1,4}\s*集全?)(?:$|[.\s_\-\]\)】）])`)
var importLeadingSeasonMarkerPattern = regexp.MustCompile(`(?i)^(?:S\d{0,2}|season\s*\d{1,2}|第\s*\d{1,2}\s*季)$`)

func ParseImportWork(fileName, folderName string) ImportWorkKey {
	stem := strings.TrimSuffix(fileName, path.Ext(fileName))
	episode := ParseEpisodeFromFileName(fileName)
	year := extractImportYear(stem)
	title := extractImportTitle(stem, folderName)
	key := ImportWorkKey{Title: title, Year: year}
	if episode != nil {
		key.IsEpisode = true
		key.MediaType = "tv"
		key.EpisodeNumber = episode.EpisodeNumber
		if episode.SeasonNumber != nil {
			key.SeasonNumber = *episode.SeasonNumber
		} else {
			key.SeasonNumber = 1
		}
	} else if season := SingleSeasonNumber(stem); season != nil {
		key.MediaType = "tv"
		key.SeasonNumber = *season
	}
	key.Key = normalizeForMatch(key.Title)
	if key.Key == "" {
		key.Key = normalizeForMatch(fileName)
	}
	return key
}

func extractImportYear(stem string) *int {
	if match := importBracketYearPattern.FindStringSubmatch(stem); match != nil {
		if value, err := strconv.Atoi(match[1]); err == nil {
			return &value
		}
	}
	matches := importYearPattern.FindAllStringSubmatch(stem, -1)
	for index := len(matches) - 1; index >= 0; index-- {
		if value, err := strconv.Atoi(matches[index][1]); err == nil {
			return &value
		}
	}
	return nil
}

func extractImportTitle(stem, folderName string) string {
	cut := len(stem)
	for _, pattern := range []*regexp.Regexp{importEpisodePattern, importBracketYearPattern, importYearPattern, importQualityPattern} {
		if location := pattern.FindStringIndex(stem); location != nil && location[0] < cut {
			cut = location[0]
		}
	}
	if location := strings.IndexAny(stem, "[("); location >= 0 && location < cut {
		cut = location
	}
	title := cleanImportTitle(stem[:cut])
	if len([]rune(title)) < 2 {
		title = cleanImportFolderTitle(folderName)
	}
	return title
}

func cleanImportFolderTitle(folderName string) string {
	value := stripImportLeadingMetadata(folderName)
	cut := len(value)
	for _, pattern := range []*regexp.Regexp{importSeasonSuffixPattern, importSeasonRangePattern, importBracketYearPattern, importYearPattern, importQualityPattern} {
		if location := pattern.FindStringIndex(value); location != nil && location[0] < cut {
			cut = location[0]
		}
	}
	if location := strings.IndexAny(value, "[(【（"); location >= 0 && location < cut {
		cut = location
	}
	return cleanImportTitle(value[:cut])
}

func stripImportLeadingMetadata(folderName string) string {
	location := importBracketYearPattern.FindStringIndex(folderName)
	if location == nil {
		return folderName
	}
	prefix := cleanImportTitle(folderName[:location[0]])
	if prefix != "" && !importLeadingSeasonMarkerPattern.MatchString(prefix) {
		return folderName
	}
	rest := strings.TrimSpace(folderName[location[1]:])
	rest = strings.TrimLeft(rest, ". _-")
	if rest == "" {
		return folderName
	}
	return rest
}

func cleanImportTitle(value string) string {
	replacer := strings.NewReplacer(".", " ", "_", " ", "-", " ", "–", " ", "—", " ", "[", " ", "]", " ", "(", " ", ")", " ", "（", " ", "）", " ", "【", " ", "】", " ")
	value = replacer.Replace(value)
	fields := strings.Fields(value)
	return strings.TrimSpace(strings.Join(fields, " "))
}

func IsIgnoredImportName(name string) bool {
	if importIgnoredEnglishPattern.MatchString(name) {
		return true
	}
	lower := strings.ToLower(name)
	for _, token := range importIgnoredChineseTokens {
		if strings.Contains(lower, token) {
			return true
		}
	}
	return false
}

func IsIgnoredImportFolder(name string) bool {
	return IsIgnoredImportName(name)
}
