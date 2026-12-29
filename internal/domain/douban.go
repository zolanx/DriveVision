package domain

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type doubanSubject struct {
	ID            json.RawMessage `json:"id"`
	Title         string          `json:"title"`
	OriginalTitle string          `json:"original_title"`
	Aka           []string        `json:"aka"`
	Year          string          `json:"year"`
	Type          string          `json:"type"`
	IsTV          bool            `json:"is_tv"`
	CoverURL      string          `json:"cover_url"`
	Pic           struct {
		Large  string `json:"large"`
		Normal string `json:"normal"`
	} `json:"pic"`
	Intro         string   `json:"intro"`
	Genres        []string `json:"genres"`
	Countries     []string `json:"countries"`
	Languages     []string `json:"languages"`
	Durations     []string `json:"durations"`
	Pubdate       []string `json:"pubdate"`
	ReleaseDate   string   `json:"release_date"`
	EpisodesCount int      `json:"episodes_count"`
	CardSubtitle  string   `json:"card_subtitle"`
	Info          string   `json:"info"`
	Rating        struct {
		Count float64 `json:"count"`
		Value float64 `json:"value"`
	} `json:"rating"`
	URI    string          `json:"uri"`
	TMDbID json.RawMessage `json:"tmdb_id"`
	Actors []struct {
		ID     json.RawMessage `json:"id"`
		Name   string          `json:"name"`
		Avatar struct {
			URL string `json:"url"`
		} `json:"avatar"`
	} `json:"actors"`
	Directors []struct {
		ID     json.RawMessage `json:"id"`
		Name   string          `json:"name"`
		Avatar struct {
			URL string `json:"url"`
		} `json:"avatar"`
	} `json:"directors"`
	Writers []struct {
		ID     json.RawMessage `json:"id"`
		Name   string          `json:"name"`
		Avatar struct {
			URL string `json:"url"`
		} `json:"avatar"`
	} `json:"writers"`
}

func (d doubanSubject) id() string {
	raw := strings.Trim(string(d.ID), `"`)
	return raw
}

func (s *Service) doubanRequest(ctx context.Context, path string, params url.Values, target any) error {
	base := strings.TrimRight(strings.TrimSpace(s.doubanBaseURL), "/")
	if base == "" {
		base = "https://m.douban.com"
	}
	endpoint := base + path
	if len(params) > 0 {
		endpoint += "?" + params.Encode()
	}
	client := &http.Client{Timeout: 12 * time.Second}
	err := s.getJSON(ctx, client, endpoint, target, map[string]string{
		"accept-language": "zh-CN,zh;q=0.9",
		"referer":         "https://m.douban.com/",
		"user-agent":      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
	})
	if err != nil {
		if appErr := AsAppError(err); appErr != nil {
			return NewError("METADATA_UPSTREAM_ERROR", appErr.Message)
		}
		return NewError("METADATA_UPSTREAM_ERROR", "无法连接豆瓣。")
	}
	return nil
}

func (s *Service) doubanSearch(ctx context.Context, query string, page int) ([]MetadataSummary, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return []MetadataSummary{}, nil
	}
	start := (page - 1) * 20
	var payload struct {
		Subjects struct {
			Items []struct {
				Target     doubanSubject `json:"target"`
				TargetType string        `json:"target_type"`
			} `json:"items"`
		} `json:"subjects"`
	}
	if err := s.doubanRequest(ctx, "/rexxar/api/v2/search/subjects", url.Values{
		"q": {query}, "start": {strconv.Itoa(start)}, "count": {"20"},
	}, &payload); err != nil {
		return nil, err
	}
	output := make([]MetadataSummary, 0, len(payload.Subjects.Items))
	for _, item := range payload.Subjects.Items {
		subject := item.Target
		mediaType := doubanMediaType(item.TargetType)
		if mediaType == "" {
			mediaType = doubanMediaType(subject.Type)
		}
		if mediaType == "" {
			continue
		}
		output = append(output, doubanSummary(subject, mediaType))
	}
	return output, nil
}

func (s *Service) doubanDiscoverAll(ctx context.Context) ([]DiscoverGroup, error) {
	collections := []struct {
		key        string
		title      string
		collection string
		mediaType  string
	}{
		{"movie", "豆瓣热门电影", "movie_hot_gaia", "movie"},
		{"tv", "豆瓣热门剧集", "tv_hot", "tv"},
		{"anime", "豆瓣热门动漫", "tv_animation", "tv"},
	}
	output := make([]DiscoverGroup, 0, len(collections))
	for _, item := range collections {
		var payload struct {
			Items []doubanSubject `json:"subject_collection_items"`
		}
		if err := s.doubanRequest(ctx, "/rexxar/api/v2/subject_collection/"+item.collection+"/items", url.Values{
			"start": {"0"}, "count": {"10"},
		}, &payload); err != nil {
			return nil, err
		}
		summaries := make([]MetadataSummary, 0, len(payload.Items))
		for _, subject := range payload.Items {
			summaries = append(summaries, doubanSummary(subject, item.mediaType))
		}
		output = append(output, DiscoverGroup{Key: item.key, Title: item.title, Items: summaries})
	}
	return output, nil
}

func (s *Service) doubanDetail(ctx context.Context, mediaType, externalID string) (*MetadataDetail, error) {
	var subject doubanSubject
	if err := s.doubanRequest(ctx, "/rexxar/api/v2/"+mediaType+"/"+url.PathEscape(externalID), nil, &subject); err != nil {
		return nil, err
	}
	resolvedType := mediaType
	if subject.IsTV || subject.Type == "tv" {
		resolvedType = "tv"
	}
	summary := doubanSummary(subject, resolvedType)
	detail := &MetadataDetail{MetadataSummary: summary, RatingCount: int(summary.Popularity)}
	for _, name := range subject.Genres {
		if id, ok := doubanGenreIDs[name]; ok {
			detail.Genres = append(detail.Genres, Genre{ID: id, Name: name})
		}
	}
	detail.Status = ""
	if resolvedType == "tv" {
		if strings.Contains(strings.Join(subject.Pubdate, " "), "完结") {
			detail.Status = "Ended"
		}
	}
	if subject.ReleaseDate != "" {
		detail.ReleaseDate = &subject.ReleaseDate
	} else if len(subject.Pubdate) > 0 {
		date := subject.Pubdate[0]
		detail.ReleaseDate = &date
	}
	if resolvedType == "tv" {
		season := 1
		detail.Seasons = []MetadataSeason{{
			SeasonNumber: season, Title: summary.Title, AirDate: detail.ReleaseDate,
			EpisodeCount: subject.EpisodesCount, PosterPath: summary.PosterPath,
		}}
	}
	detail.Countries = doubanCountries(subject.Countries)
	credits := &Credits{}
	for _, person := range subject.Directors {
		name := person.Name
		role := "导演"
		credits.Directors = append(credits.Directors, CreditPerson{Name: name, Role: &role})
	}
	for _, person := range subject.Writers {
		name := person.Name
		role := "编剧"
		credits.Writers = append(credits.Writers, CreditPerson{Name: name, Role: &role})
	}
	for index, person := range subject.Actors {
		if index >= 12 {
			break
		}
		name := person.Name
		credits.Cast = append(credits.Cast, CreditPerson{Name: name})
	}
	detail.Credits = credits
	return detail, nil
}

func (s *Service) doubanSeason(ctx context.Context, externalID string, seasonNumber int) ([]MetadataEpisode, error) {
	detail, err := s.doubanDetail(ctx, "tv", externalID)
	if err != nil {
		return nil, err
	}
	count := 0
	if len(detail.Seasons) > 0 {
		count = detail.Seasons[0].EpisodeCount
	}
	if seasonNumber != 1 {
		return []MetadataEpisode{}, nil
	}
	output := make([]MetadataEpisode, 0, count)
	for index := 1; index <= count; index++ {
		output = append(output, MetadataEpisode{
			SeasonNumber: 1, EpisodeNumber: index, Title: fmt.Sprintf("第 %d 集", index),
		})
	}
	return output, nil
}

func doubanSummary(subject doubanSubject, mediaType string) MetadataSummary {
	year := 0
	if parsed, err := strconv.Atoi(strings.TrimSpace(subject.Year)); err == nil {
		year = parsed
	}
	var yearPtr *int
	if year > 0 {
		yearPtr = &year
	}
	title := strings.TrimSpace(subject.Title)
	if title == "" {
		title = "未命名"
	}
	original := strings.TrimSpace(subject.OriginalTitle)
	if original == "" {
		original = title
	}
	return MetadataSummary{
		Source: "douban", ExternalID: subject.id(), MediaType: mediaType,
		Title: title, OriginalTitle: original, Year: yearPtr, Overview: subject.Intro,
		PosterPath: doubanCover(subject), GenreIDs: doubanGenreIDsFromText(strings.Join(subject.Genres, " ")),
		Popularity: subject.Rating.Count, VoteAverage: subject.Rating.Value,
	}
}

func doubanCover(subject doubanSubject) *string {
	for _, value := range []string{subject.CoverURL, subject.Pic.Large, subject.Pic.Normal} {
		if strings.TrimSpace(value) != "" {
			value = strings.TrimSpace(value)
			return &value
		}
	}
	return nil
}

func doubanMediaType(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "movie":
		return "movie"
	case "tv", "tv_show", "series":
		return "tv"
	}
	return ""
}

var doubanGenreIDs = map[string]int{
	"动作": 28, "冒险": 12, "动画": 16, "喜剧": 35, "犯罪": 80, "纪录片": 99,
	"剧情": 18, "家庭": 10751, "奇幻": 14, "历史": 36, "恐怖": 27, "音乐": 10402,
	"悬疑": 9648, "爱情": 10749, "科幻": 878, "惊悚": 53, "战争": 10752, "西部": 37,
}

func doubanGenreIDsFromText(text string) []int {
	seen := map[int]bool{}
	var output []int
	for name, id := range doubanGenreIDs {
		if strings.Contains(text, name) && !seen[id] {
			seen[id] = true
			output = append(output, id)
		}
	}
	return output
}

var doubanCountryCodes = map[string]string{
	"中国大陆": "CN", "中国": "CN", "中国香港": "HK", "香港": "HK", "中国台湾": "TW", "台湾": "TW",
	"美国": "US", "英国": "GB", "日本": "JP", "韩国": "KR", "法国": "FR", "德国": "DE",
}

func doubanCountries(values []string) []string {
	var output []string
	seen := map[string]bool{}
	for _, value := range values {
		if code, ok := doubanCountryCodes[strings.TrimSpace(value)]; ok && !seen[code] {
			seen[code] = true
			output = append(output, code)
		}
	}
	return output
}
