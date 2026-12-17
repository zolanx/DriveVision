package domain

import (
	"fmt"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

var videoExtensions = map[string]bool{".mkv": true, ".mp4": true, ".m4v": true, ".avi": true, ".mov": true, ".wmv": true, ".ts": true, ".m2ts": true}
var subtitleExtensions = map[string]bool{".ass": true, ".srt": true, ".ssa": true, ".vtt": true, ".sup": true}

func FileExtension(name string) string {
	index := strings.LastIndex(name, ".")
	if index < 0 {
		return ""
	}
	return strings.ToLower(name[index:])
}

func IsVideoFile(name string) bool    { return videoExtensions[FileExtension(name)] }
func IsSubtitleFile(name string) bool { return subtitleExtensions[FileExtension(name)] }

type ParsedEpisode struct {
	SeasonNumber  *int
	EpisodeNumber int
}

var seasonEpisodePattern = regexp.MustCompile(`(?i)S(\d{1,2})[\s._-]*E(\d{1,4})`)
var chineseEpisodePattern = regexp.MustCompile(`第\s*(\d{1,4})\s*[集话]`)
var epPattern = regexp.MustCompile(`(?i)(?:^|[\s._(\[-])(?:E|EP)\s*(\d{1,4})(?:[\s._)\] -]|$)`)
var seasonPattern = regexp.MustCompile(`(?i)(?:^|[^A-Za-z0-9])S(\d{1,2})(?:[^0-9]|$)|第\s*([0-9一二两三四五六七八九十]{1,3})\s*季`)

func ParseEpisodeFromFileName(name string) *ParsedEpisode {
	base := name
	if index := strings.LastIndex(base, "."); index > 0 {
		base = base[:index]
	}
	if match := seasonEpisodePattern.FindStringSubmatch(base); match != nil {
		season, _ := strconv.Atoi(match[1])
		episode, _ := strconv.Atoi(match[2])
		return &ParsedEpisode{SeasonNumber: &season, EpisodeNumber: episode}
	}
	season := SingleSeasonNumber(base)
	if match := chineseEpisodePattern.FindStringSubmatch(base); match != nil {
		episode, _ := strconv.Atoi(match[1])
		return &ParsedEpisode{SeasonNumber: season, EpisodeNumber: episode}
	}
	if match := epPattern.FindStringSubmatch(base); match != nil {
		episode, _ := strconv.Atoi(match[1])
		return &ParsedEpisode{SeasonNumber: season, EpisodeNumber: episode}
	}
	trailing := regexp.MustCompile(`(?:^|[\s._-])(\d{1,3})$`).FindStringSubmatch(base)
	if trailing != nil {
		episode, _ := strconv.Atoi(trailing[1])
		return &ParsedEpisode{SeasonNumber: season, EpisodeNumber: episode}
	}
	return nil
}

func SingleSeasonNumber(text string) *int {
	match := seasonPattern.FindStringSubmatch(text)
	if match == nil {
		return nil
	}
	if match[1] != "" {
		value, _ := strconv.Atoi(match[1])
		return &value
	}
	value, ok := parseChineseNumber(match[2])
	if !ok {
		return nil
	}
	return &value
}

func parseChineseNumber(text string) (int, bool) {
	if value, err := strconv.Atoi(text); err == nil {
		return value, true
	}
	digits := map[rune]int{'零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9}
	if !strings.ContainsRune(text, '十') {
		runes := []rune(text)
		if len(runes) == 1 {
			value, ok := digits[runes[0]]
			return value, ok
		}
		return 0, false
	}
	parts := strings.SplitN(text, "十", 2)
	tens := 1
	ones := 0
	if parts[0] != "" {
		value, ok := digits[[]rune(parts[0])[0]]
		if !ok {
			return 0, false
		}
		tens = value
	}
	if len(parts) > 1 && parts[1] != "" {
		value, ok := digits[[]rune(parts[1])[0]]
		if !ok {
			return 0, false
		}
		ones = value
	}
	return tens*10 + ones, true
}

func FileMatchesSeason(fileName, filePath string, seasonNumber int) bool {
	if seasonNumber <= 0 {
		return true
	}
	scope := SingleSeasonNumber(fileName)
	if scope == nil {
		scope = SingleSeasonNumber(filePath)
	}
	return scope == nil || *scope == seasonNumber
}

type MediaFile struct {
	FID         string `json:"fid"`
	Name        string `json:"name"`
	Size        int64  `json:"size"`
	Path        string `json:"path"`
	IsDirectory bool   `json:"isDirectory"`
}

func MatchVideoFilesToEpisodes(files []MediaFile, requested []int, season int) map[int]MediaFile {
	target := map[int]bool{}
	for _, episode := range requested {
		target[episode] = true
	}
	selected := map[int]MediaFile{}
	for _, file := range files {
		if !IsVideoFile(file.Name) {
			continue
		}
		parsed := ParseEpisodeFromFileName(file.Name)
		if parsed == nil || !target[parsed.EpisodeNumber] || !FileMatchesSeason(file.Name, file.Path, season) {
			continue
		}
		existing, ok := selected[parsed.EpisodeNumber]
		if !ok || file.Size > existing.Size {
			selected[parsed.EpisodeNumber] = file
		}
	}
	return selected
}

func PickLargestVideo(files []MediaFile) *MediaFile {
	var best *MediaFile
	for index := range files {
		if !IsVideoFile(files[index].Name) {
			continue
		}
		if best == nil || files[index].Size > best.Size {
			best = &files[index]
		}
	}
	return best
}

func MatchSubtitlesForVideo(subtitles []MediaFile, video MediaFile, languages []string) []MediaFile {
	videoBase := NormalizeStem(video.Name)
	videoEpisode := ParseEpisodeFromFileName(video.Name)
	var output []MediaFile
	for _, subtitle := range subtitles {
		if !SubtitleLanguageAllowed(subtitle.Name, languages) {
			continue
		}
		subtitleBase := NormalizeStem(subtitle.Name)
		if subtitleBase == videoBase || strings.HasPrefix(subtitleBase, videoBase) || strings.HasPrefix(videoBase, subtitleBase) {
			output = append(output, subtitle)
			continue
		}
		if videoEpisode == nil {
			continue
		}
		subtitleEpisode := ParseEpisodeFromFileName(subtitle.Name)
		if subtitleEpisode != nil && subtitleEpisode.EpisodeNumber == videoEpisode.EpisodeNumber {
			output = append(output, subtitle)
		}
	}
	return output
}

func NormalizeStem(name string) string {
	if index := strings.LastIndex(name, "."); index > 0 {
		name = name[:index]
	}
	name = strings.ToLower(name)
	name = regexp.MustCompile(`[\s._-]+`).ReplaceAllString(name, " ")
	return strings.TrimSpace(name)
}

func CandidateTitleMatches(title string, titles []string) bool {
	candidate := normalizeForMatch(title)
	if candidate == "" {
		return false
	}
	for _, value := range titles {
		normalized := normalizeForMatch(value)
		if len([]rune(normalized)) >= 2 && strings.Contains(candidate, normalized) {
			return true
		}
	}
	return false
}

func normalizeForMatch(value string) string {
	value = strings.ToLower(value)
	replacer := strings.NewReplacer(" ", "", ".", "", "_", "", ":", "", "：", "", "·", "", "—", "", "-", "", "[", "", "]", "", "(", "", ")", "", "（", "", "）", "")
	return replacer.Replace(value)
}

func SubtitleLanguageAllowed(name string, languages []string) bool {
	if len(languages) == 0 {
		return true
	}
	detected := DetectSubtitleLanguage(name)
	if detected == "" {
		return true
	}
	for _, language := range languages {
		if normalizeLanguage(language) == normalizeLanguage(detected) {
			return true
		}
	}
	return false
}

var subtitleLanguagePatterns = []struct {
	language string
	pattern  *regexp.Regexp
}{
	{"zh-CN", regexp.MustCompile(`(?i)(?:^|[\s._-])(zh[-_]?cn|zh[-_]?hans|chs|sc|简中|简体|简)(?:$|[\s._\-\]])`)},
	{"zh-TW", regexp.MustCompile(`(?i)(?:^|[\s._-])(zh[-_]?tw|zh[-_]?hant|cht|tc|繁中|繁體|繁体|繁)(?:$|[\s._\-\]])`)},
	{"en", regexp.MustCompile(`(?i)(?:^|[\s._-])(en|eng|english|英文|英语)(?:$|[\s._\-\]])`)},
	{"ja", regexp.MustCompile(`(?i)(?:^|[\s._-])(ja|jp|jpn|japanese|日文|日语)(?:$|[\s._\-\]])`)},
	{"ko", regexp.MustCompile(`(?i)(?:^|[\s._-])(ko|kor|korean|韩文|韩语)(?:$|[\s._\-\]])`)},
}

func DetectSubtitleLanguage(name string) string {
	lower := strings.ToLower(name)
	for _, item := range subtitleLanguagePatterns {
		if item.pattern.MatchString(lower) {
			return item.language
		}
	}
	return ""
}

func normalizeLanguage(value string) string {
	value = strings.ToLower(strings.ReplaceAll(strings.TrimSpace(value), "_", "-"))
	aliases := map[string]string{
		"chs": "zh-cn", "sc": "zh-cn", "zh-hans": "zh-cn", "简": "zh-cn", "简体": "zh-cn", "简中": "zh-cn",
		"cht": "zh-tw", "tc": "zh-tw", "zh-hant": "zh-tw", "繁": "zh-tw", "繁体": "zh-tw", "繁體": "zh-tw", "繁中": "zh-tw",
		"eng": "en", "english": "en", "jp": "ja", "jpn": "ja", "japanese": "ja", "kor": "ko", "korean": "ko",
	}
	if alias, ok := aliases[value]; ok {
		return alias
	}
	return value
}

func SelectShareFilesForTransfer(files []MediaFile, episodeNumbers []int, seasonNumber int, isMovie bool, subtitleLanguages []string) []MediaFile {
	targets := map[int]bool{}
	for _, episode := range episodeNumbers {
		if episode > 0 {
			targets[episode] = true
		}
	}
	var output []MediaFile
	for _, file := range files {
		if !FileMatchesSeason(file.Name, file.Path, seasonNumber) {
			continue
		}
		if file.IsDirectory {
			output = append(output, file)
			continue
		}
		if IsSubtitleFile(file.Name) {
			if !SubtitleLanguageAllowed(file.Name, subtitleLanguages) {
				continue
			}
			if isMovie {
				output = append(output, file)
				continue
			}
			parsed := ParseEpisodeFromFileName(file.Name)
			if parsed == nil || targets[parsed.EpisodeNumber] {
				output = append(output, file)
			}
			continue
		}
		if isMovie || !IsVideoFile(file.Name) {
			output = append(output, file)
			continue
		}
		parsed := ParseEpisodeFromFileName(file.Name)
		if parsed == nil || targets[parsed.EpisodeNumber] {
			output = append(output, file)
		}
	}
	return output
}

func EpisodeRangeMatches(episodeRange *string, episodes []int, seasonNumber int) bool {
	if episodeRange == nil || *episodeRange == "" {
		return true
	}
	value := strings.TrimSpace(*episodeRange)
	crossSeason := regexp.MustCompile(`(?i)^S(\d{1,2})E(\d{1,4})-S(\d{1,2})E(\d{1,4})$`).FindStringSubmatch(value)
	if crossSeason != nil {
		startSeason, _ := strconv.Atoi(crossSeason[1])
		startEpisode, _ := strconv.Atoi(crossSeason[2])
		endSeason, _ := strconv.Atoi(crossSeason[3])
		endEpisode, _ := strconv.Atoi(crossSeason[4])
		if seasonNumber > 0 {
			if seasonNumber < startSeason || seasonNumber > endSeason {
				return false
			}
			if seasonNumber == startSeason && seasonNumber == endSeason {
				return anyEpisodeInRange(episodes, startEpisode, endEpisode)
			}
			if seasonNumber == startSeason {
				return anyEpisodeAtLeast(episodes, startEpisode)
			}
			if seasonNumber == endSeason {
				return anyEpisodeAtMost(episodes, endEpisode)
			}
			return true
		}
		return anyEpisodeInRange(episodes, startEpisode, endEpisode)
	}
	seasonRange := regexp.MustCompile(`(?i)^S(\d{1,2})E(\d{1,4})-(\d{1,4})$`).FindStringSubmatch(value)
	if seasonRange != nil {
		if seasonNumber > 0 {
			season, _ := strconv.Atoi(seasonRange[1])
			if season != seasonNumber {
				return false
			}
		}
		start, _ := strconv.Atoi(seasonRange[2])
		end, _ := strconv.Atoi(seasonRange[3])
		return anyEpisodeInRange(episodes, start, end)
	}
	single := regexp.MustCompile(`(?i)^S(\d{1,2})E(\d{1,4})$`).FindStringSubmatch(value)
	if single != nil {
		if seasonNumber > 0 {
			season, _ := strconv.Atoi(single[1])
			if season != seasonNumber {
				return false
			}
		}
		episode, _ := strconv.Atoi(single[2])
		for _, item := range episodes {
			if item == episode {
				return true
			}
		}
		return false
	}
	span := regexp.MustCompile(`^(\d{1,4})-(\d{1,4})$`).FindStringSubmatch(value)
	if span != nil {
		start, _ := strconv.Atoi(span[1])
		end, _ := strconv.Atoi(span[2])
		return anyEpisodeInRange(episodes, start, end)
	}
	if single, err := strconv.Atoi(value); err == nil {
		for _, episode := range episodes {
			if episode == single {
				return true
			}
		}
	}
	return true
}

func anyEpisodeInRange(episodes []int, start, end int) bool {
	for _, episode := range episodes {
		if episode >= start && episode <= end {
			return true
		}
	}
	return false
}

func anyEpisodeAtLeast(episodes []int, start int) bool {
	for _, episode := range episodes {
		if episode >= start {
			return true
		}
	}
	return false
}

func anyEpisodeAtMost(episodes []int, end int) bool {
	for _, episode := range episodes {
		if episode <= end {
			return true
		}
	}
	return false
}

func UniqueFileName(desired string, existing map[string]bool) string {
	if !existing[strings.ToLower(desired)] {
		return desired
	}
	index := strings.LastIndex(desired, ".")
	stem := desired
	extension := ""
	if index > 0 {
		stem = desired[:index]
		extension = desired[index:]
	}
	for counter := 2; counter < 10000; counter++ {
		candidate := fmt.Sprintf("%s (%d)%s", stem, counter, extension)
		if !existing[strings.ToLower(candidate)] {
			return candidate
		}
	}
	return desired
}

type SeasonScope struct {
	Seasons    []int
	AllSeasons bool
}

func ParseSeasonScope(text string) SeasonScope {
	scope := SeasonScope{}
	seen := map[int]bool{}
	matches := regexp.MustCompile(`(?i)(?:^|[^A-Za-z0-9])S(\d{1,2})(?:\s*[-~至到]\s*S?(\d{1,2}))?`).FindAllStringSubmatch(text, -1)
	for _, match := range matches {
		start, _ := strconv.Atoi(match[1])
		end := start
		if match[2] != "" {
			end, _ = strconv.Atoi(match[2])
		}
		if end < start {
			start, end = end, start
		}
		for season := start; season <= end && season <= 99; season++ {
			if season > 0 && !seen[season] {
				seen[season] = true
				scope.Seasons = append(scope.Seasons, season)
			}
		}
	}
	chineseMatches := regexp.MustCompile(`第\s*(\d{1,2})\s*季`).FindAllStringSubmatch(text, -1)
	for _, match := range chineseMatches {
		season, _ := strconv.Atoi(match[1])
		if season > 0 && !seen[season] {
			seen[season] = true
			scope.Seasons = append(scope.Seasons, season)
		}
	}
	if regexp.MustCompile(`全\s*\d*\s*季`).MatchString(text) {
		scope.AllSeasons = true
	}
	sort.Ints(scope.Seasons)
	return scope
}

func CandidateMatchesSeason(title string, episodeRange *string, seasonNumber int) bool {
	if seasonNumber <= 0 {
		return true
	}
	scope := ParseSeasonScope(title)
	if !scope.AllSeasons && len(scope.Seasons) == 0 && episodeRange != nil {
		scope = ParseSeasonScope(*episodeRange)
	}
	if scope.AllSeasons || len(scope.Seasons) == 0 {
		return true
	}
	for _, season := range scope.Seasons {
		if season == seasonNumber {
			return true
		}
	}
	return false
}

func PathSegments(value string) []string {
	var output []string
	for _, segment := range strings.Split(strings.ReplaceAll(value, "\\", "/"), "/") {
		segment = strings.TrimSpace(segment)
		if segment == "" || segment == "." || segment == ".." || strings.Contains(segment, "/") {
			continue
		}
		output = append(output, segment)
	}
	return output
}

func MediaFolderName(title string, year *int) string {
	name := strings.TrimSpace(title)
	if year != nil && *year > 0 {
		name = fmt.Sprintf("%s (%d)", name, *year)
	}
	return strings.TrimSpace(name)
}

func BuildStrmSegments(directory, title string, year *int, mediaType string, seasonNumber int, remotePath string) []string {
	segments := PathSegments(directory)
	if len(segments) == 0 {
		segments = []string{"未分类"}
	}
	segments = append(segments, MediaFolderName(title, year))
	if mediaType == "tv" {
		if seasonNumber <= 0 {
			seasonNumber = 1
		}
		segments = append(segments, fmt.Sprintf("Season %02d", seasonNumber))
	}
	remoteName := path.Base(strings.ReplaceAll(remotePath, "\\", "/"))
	segments = append(segments, ReplaceFileExtension(remoteName, ".strm"))
	return segments
}
