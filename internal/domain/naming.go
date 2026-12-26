package domain

import (
	"fmt"
	"regexp"
	"strings"
)

type NamingValues struct {
	TitleZh        string
	TitleEn        string
	Year           *int
	SeasonNumber   *int
	EpisodeNumber  *int
	EpisodePadding int
	Resolution     string
	Source         string
	VideoCodec     string
	AudioCodec     string
	Edition        string
	MetadataSource string
	ExternalID     string
}

func BuildNamingStem(parts []NamingPart, values NamingValues) string {
	return renderNamingTokens(parseNamingTokens(parts), values)
}

type namingTokenKind int

const (
	namingTokenLiteral namingTokenKind = iota
	namingTokenField
	namingTokenGroup
)

type namingToken struct {
	kind     namingTokenKind
	text     string
	field    string
	open     string
	close    string
	children []namingToken
}

type namingGroup struct {
	open     string
	close    string
	children []namingToken
}

var namingBracketPairs = map[rune]string{'(': ")", '{': "}", '[': "]"}

func parseNamingTokens(parts []NamingPart) []namingToken {
	root := []namingToken{}
	stack := []*namingGroup{}
	var literal strings.Builder
	current := func() *[]namingToken {
		if len(stack) == 0 {
			return &root
		}
		return &stack[len(stack)-1].children
	}
	flush := func() {
		if literal.Len() == 0 {
			return
		}
		appendNamingToken(current(), namingToken{kind: namingTokenLiteral, text: literal.String()})
		literal.Reset()
	}
	for _, part := range parts {
		if part.Type == "separator" {
			for _, char := range part.Value {
				if close, ok := namingBracketPairs[char]; ok {
					flush()
					stack = append(stack, &namingGroup{open: string(char), close: close})
					continue
				}
				if len(stack) > 0 && string(char) == stack[len(stack)-1].close {
					flush()
					group := stack[len(stack)-1]
					stack = stack[:len(stack)-1]
					appendNamingToken(current(), namingToken{
						kind: namingTokenGroup, open: group.open, close: group.close, children: group.children,
					})
					continue
				}
				literal.WriteRune(char)
			}
			continue
		}
		flush()
		appendNamingToken(current(), namingToken{kind: namingTokenField, field: part.Value})
	}
	flush()
	for len(stack) > 0 {
		group := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		parent := current()
		appendNamingToken(parent, namingToken{kind: namingTokenLiteral, text: group.open})
		for _, child := range group.children {
			appendNamingToken(parent, child)
		}
	}
	return root
}

func appendNamingToken(tokens *[]namingToken, token namingToken) {
	if token.kind == namingTokenLiteral && len(*tokens) > 0 {
		last := &(*tokens)[len(*tokens)-1]
		if last.kind == namingTokenLiteral {
			last.text += token.text
			return
		}
	}
	*tokens = append(*tokens, token)
}

func renderNamingTokens(tokens []namingToken, values NamingValues) string {
	var output strings.Builder
	pending := ""
	for _, token := range tokens {
		switch token.kind {
		case namingTokenLiteral:
			pending = token.text
		case namingTokenField:
			value := namingFieldValue(token.field, values)
			if value == "" {
				continue
			}
			if output.Len() > 0 {
				output.WriteString(pending)
			}
			pending = ""
			output.WriteString(value)
		case namingTokenGroup:
			inner := renderNamingTokens(token.children, values)
			if inner == "" {
				continue
			}
			if output.Len() > 0 {
				output.WriteString(pending)
			}
			pending = ""
			output.WriteString(token.open)
			output.WriteString(inner)
			output.WriteString(token.close)
		}
	}
	return output.String()
}

func namingFieldValue(field string, values NamingValues) string {
	switch field {
	case "titleZh":
		return cleanNamingText(values.TitleZh)
	case "titleEn":
		return cleanNamingText(values.TitleEn)
	case "year":
		if values.Year != nil && *values.Year > 0 {
			return fmt.Sprintf("%d", *values.Year)
		}
	case "season":
		if values.SeasonNumber != nil && *values.SeasonNumber > 0 {
			return fmt.Sprintf("S%02d", *values.SeasonNumber)
		}
	case "episodeE":
		if values.EpisodeNumber != nil && *values.EpisodeNumber > 0 {
			padding := values.EpisodePadding
			if padding != 3 {
				padding = 2
			}
			return fmt.Sprintf("E%0*d", padding, *values.EpisodeNumber)
		}
	case "episodeNumber":
		if values.EpisodeNumber != nil && *values.EpisodeNumber > 0 {
			padding := values.EpisodePadding
			if padding != 3 {
				padding = 2
			}
			return fmt.Sprintf("%0*d", padding, *values.EpisodeNumber)
		}
	case "episodeZh":
		if values.EpisodeNumber != nil && *values.EpisodeNumber > 0 {
			return fmt.Sprintf("第 %d 集", *values.EpisodeNumber)
		}
	case "resolution":
		return cleanNamingText(values.Resolution)
	case "source":
		return cleanNamingText(values.Source)
	case "videoCodec":
		return cleanNamingText(values.VideoCodec)
	case "audioCodec":
		return cleanNamingText(values.AudioCodec)
	case "edition":
		return cleanNamingText(values.Edition)
	case "externalId":
		externalID := cleanNamingText(values.ExternalID)
		if externalID == "" {
			return ""
		}
		source := cleanNamingText(values.MetadataSource)
		if source == "" {
			source = "tmdb"
		}
		return source + "-" + externalID
	}
	return ""
}

func cleanNamingText(value string) string {
	return strings.TrimSpace(strings.ReplaceAll(value, "/", " "))
}

func WorkFolderName(settings *Settings, title string, year *int, metadataSource, externalID string) string {
	return workFolderName(settings, title, "", year, metadataSource, externalID)
}

func workFolderName(settings *Settings, title, originalTitle string, year *int, metadataSource, externalID string) string {
	parts := []NamingPart(nil)
	if settings != nil {
		parts = settings.FolderNamingParts
	}
	if len(parts) == 0 {
		parts = defaultFolderNamingParts()
	}
	name := BuildNamingStem(parts, NamingValues{
		TitleZh: title, TitleEn: originalTitle, Year: year,
		MetadataSource: metadataSource, ExternalID: externalID,
	})
	name = sanitizeFolderSegment(name)
	if name == "" {
		return "未命名"
	}
	return name
}

func sanitizeFolderSegment(value string) string {
	replacer := strings.NewReplacer(
		"/", " ", "\\", " ", ":", "：", "*", " ", "?", " ", "\"", " ",
		"<", " ", ">", " ", "|", " ",
	)
	name := strings.Map(func(r rune) rune {
		if r < 0x20 {
			return -1
		}
		return r
	}, replacer.Replace(value))
	name = strings.Trim(strings.TrimSpace(name), ". ")
	if name == "." || name == ".." {
		return ""
	}
	return name
}

type VideoMetadata struct {
	Resolution string
	Source     string
	VideoCodec string
	AudioCodec string
	Edition    string
}

var videoPatterns = []struct {
	target  string
	pattern *regexp.Regexp
}{
	{"4320p", regexp.MustCompile(`(?i)\b(?:4320p|8k)\b`)},
	{"2160p", regexp.MustCompile(`(?i)\b(?:2160p|4k)\b`)},
	{"1080p", regexp.MustCompile(`(?i)\b1080p\b`)},
	{"720p", regexp.MustCompile(`(?i)\b720p\b`)},
	{"576p", regexp.MustCompile(`(?i)\b576p\b`)},
	{"480p", regexp.MustCompile(`(?i)\b480p\b`)},
}

var sourcePatterns = []struct {
	target  string
	pattern *regexp.Regexp
}{
	{"WEB-DL", regexp.MustCompile(`(?i)\bWEB[ ._-]?DL\b`)},
	{"WEBRip", regexp.MustCompile(`(?i)\bWEB[ ._-]?Rip\b`)},
	{"BluRay", regexp.MustCompile(`(?i)\bBlu[ ._-]?Ray\b`)},
	{"BDRemux", regexp.MustCompile(`(?i)\bBD[ ._-]?Remux\b`)},
	{"BDRip", regexp.MustCompile(`(?i)\bBD[ ._-]?Rip\b`)},
	{"HDTV", regexp.MustCompile(`(?i)\bHDTV\b`)},
	{"WEB", regexp.MustCompile(`(?i)\bWEB\b`)},
}

var videoCodecPatterns = []struct {
	target  string
	pattern *regexp.Regexp
}{
	{"H265", regexp.MustCompile(`(?i)\b(?:H[ ._-]?265|HEVC|X265)\b`)},
	{"H264", regexp.MustCompile(`(?i)\b(?:H[ ._-]?264|AVC|X264)\b`)},
	{"AV1", regexp.MustCompile(`(?i)\bAV1\b`)},
}

var audioCodecPatterns = []struct {
	target  string
	pattern *regexp.Regexp
}{
	{"DTS-HD MA", regexp.MustCompile(`(?i)\bDTS[ ._-]?HD[ ._-]?MA\b`)},
	{"DTS", regexp.MustCompile(`(?i)\bDTS\b`)},
	{"TrueHD", regexp.MustCompile(`(?i)\bTRUE[ ._-]?HD\b`)},
	{"E-AC-3", regexp.MustCompile(`(?i)\b(?:E[ ._-]?AC[ ._-]?3|EAC3|DDP|DD\+)\b`)},
	{"AC-3", regexp.MustCompile(`(?i)\b(?:AC[ ._-]?3|DD)\b`)},
	{"AAC", regexp.MustCompile(`(?i)\bAAC\b`)},
	{"FLAC", regexp.MustCompile(`(?i)\bFLAC\b`)},
}

var editionPatterns = []struct {
	target  string
	pattern *regexp.Regexp
}{
	{"导演剪辑版", regexp.MustCompile(`(?i)导演(?:剪辑|剪)版|导演版|director'?s?[ ._-]*(?:cut|edition)\b`)},
	{"最终剪辑版", regexp.MustCompile(`(?i)最终(?:剪辑)?版|final[ ._-]*cut\b`)},
	{"终极剪辑版", regexp.MustCompile(`(?i)终极(?:剪辑)?版|ultimate[ ._-]*(?:cut|edition)\b`)},
	{"加长版", regexp.MustCompile(`(?i)加长(?:剪辑)?版|extended(?:[ ._-]*(?:cut|edition|version))?\b`)},
	{"未删减版", regexp.MustCompile(`(?i)(?:未|无)删减版?|\b(?:unrated|uncut)\b`)},
	{"剧场版", regexp.MustCompile(`(?i)剧场版|公映版|\btheatrical(?:[ ._-]*(?:cut|edition|version))?\b`)},
	{"特别版", regexp.MustCompile(`(?i)特别(?:剪辑)?版|special[ ._-]*edition\b`)},
	{"收藏版", regexp.MustCompile(`(?i)收藏(?:家)?版|collector'?s?[ ._-]*edition\b`)},
	{"周年纪念版", regexp.MustCompile(`(?i)周年(?:纪念)?版|anniversary[ ._-]*edition\b`)},
	{"修复版", regexp.MustCompile(`(?i)修复版|\bremaster(?:ed)?\b|\brestored\b`)},
	{"重制版", regexp.MustCompile(`(?i)重制版`)},
	{"完整版", regexp.MustCompile(`(?i)完整版`)},
	{"重剪版", regexp.MustCompile(`(?i)\bredux\b`)},
}

func ParseVideoMetadata(name string) VideoMetadata {
	stem := name
	if index := strings.LastIndex(stem, "."); index > 0 {
		stem = stem[:index]
	}
	return VideoMetadata{
		Resolution: firstPattern(stem, videoPatterns),
		Source:     firstPattern(stem, sourcePatterns),
		VideoCodec: firstPattern(stem, videoCodecPatterns),
		AudioCodec: firstPattern(stem, audioCodecPatterns),
		Edition:    firstPattern(stem, editionPatterns),
	}
}

func firstPattern(value string, patterns []struct {
	target  string
	pattern *regexp.Regexp
}) string {
	for _, item := range patterns {
		if item.pattern.MatchString(value) {
			return item.target
		}
	}
	return ""
}

func ReplaceFileExtension(name, extension string) string {
	if !strings.HasPrefix(extension, ".") {
		extension = "." + extension
	}
	index := strings.LastIndex(name, ".")
	if index > 0 {
		name = name[:index]
	}
	return name + strings.ToLower(extension)
}
