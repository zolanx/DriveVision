package domain

import (
	"strings"

	"github.com/zolanx/drivevision/internal/offline"
)

type OfflineParsedItem struct {
	URL           string `json:"url"`
	Protocol      string `json:"protocol"`
	Name          string `json:"name"`
	Size          int64  `json:"size"`
	SeasonNumber  int    `json:"seasonNumber,omitempty"`
	EpisodeNumber int    `json:"episodeNumber,omitempty"`
	Duplicate     bool   `json:"duplicate,omitempty"`
	Error         string `json:"error,omitempty"`
}

func ParseOfflineLinks(urls []string) []OfflineParsedItem {
	output := make([]OfflineParsedItem, 0, len(urls))
	seen := map[string]bool{}
	for _, raw := range urls {
		raw = strings.TrimSpace(raw)
		item := OfflineParsedItem{URL: raw}
		link, err := offline.ParseLink(raw)
		if err != nil {
			item.Error = "无效的 ED2K 或磁力链接"
			output = append(output, item)
			continue
		}
		item.Protocol, item.Name, item.Size = link.Protocol, link.Name, link.Size
		work := ParseImportWork(link.Name, "")
		if work.MediaType == "tv" && work.EpisodeNumber > 0 {
			item.SeasonNumber, item.EpisodeNumber = work.SeasonNumber, work.EpisodeNumber
		}
		if seen[link.Key] {
			item.Duplicate = true
		}
		seen[link.Key] = true
		output = append(output, item)
	}
	return output
}
