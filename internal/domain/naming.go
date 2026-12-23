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
	MetadataSource string
	ExternalID     string
}

func BuildNamingStem(parts []NamingPart, values NamingValues) string {
	var output strings.Builder
	pendingSeparator := ""
	for _, part := range parts {
		if part.Type == "separator" {
			pendingSeparator = part.Value
			continue
		}
		value := namingFieldValue(part.Value, values)
		if value == "" {
			continue
		}
		if output.Len() > 0 {
			output.WriteString(pendingSeparator)
		}
		pendingSeparator = ""
		output.WriteString(value)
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
