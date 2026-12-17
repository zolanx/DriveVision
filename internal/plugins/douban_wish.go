package plugins

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/store"
)

const doubanWishPluginID = "douban-wish"

type doubanWishConfig struct {
	Days   int
	Users  []string
	Notify bool
}

type doubanWishSummary struct {
	Trigger    string           `json:"trigger"`
	Status     string           `json:"status"`
	Users      int              `json:"users"`
	Fetched    int              `json:"fetched"`
	Candidates int              `json:"candidates"`
	Subscribed int              `json:"subscribed"`
	Existing   int              `json:"existing"`
	Failed     int              `json:"failed"`
	Skipped    int              `json:"skipped"`
	StartedAt  string           `json:"startedAt"`
	FinishedAt string           `json:"finishedAt"`
	Errors     []map[string]any `json:"errors"`
}

type doubanInterestsFeed struct {
	Channel struct {
		Items []struct {
			Title   string `xml:"title"`
			Link    string `xml:"link"`
			PubDate string `xml:"pubDate"`
			Creator string `xml:"creator"`
		} `xml:"item"`
	} `xml:"channel"`
}

var doubanSubjectPattern = regexp.MustCompile(`/subject/(\d+)`)
var doubanUserPattern = regexp.MustCompile(`^(?:douban\.com/people/)?([A-Za-z0-9._-]{1,64})$`)

func (m *Manager) runDoubanWish(ctx context.Context, trigger string) (*doubanWishSummary, error) {
	if trigger != "scheduled" {
		trigger = "manual"
	}
	config, err := m.doubanWishConfig(ctx)
	if err != nil {
		return nil, err
	}
	summary := &doubanWishSummary{
		Trigger: trigger, Status: "succeeded", StartedAt: time.Now().UTC().Format(time.RFC3339),
		Errors: []map[string]any{},
	}
	if len(config.Users) == 0 {
		summary.Status = "failed"
		summary.FinishedAt = time.Now().UTC().Format(time.RFC3339)
		_ = m.store.InsertPluginAudit(ctx, doubanWishPluginID, "run", "未配置豆瓣用户")
		return summary, nil
	}
	_ = m.store.InsertPluginAudit(ctx, doubanWishPluginID, "run",
		fmt.Sprintf("开始同步：%d 个用户，最近 %d 天", len(config.Users), config.Days))
	now := time.Now()
	seen := map[string]bool{}
	for _, userID := range config.Users {
		summary.Users++
		items, fetchErr := m.fetchDoubanInterests(ctx, userID)
		if fetchErr != nil {
			summary.Failed++
			appendDoubanError(summary, userID, "", fetchErr)
			continue
		}
		summary.Fetched += len(items)
		for _, item := range items {
			if item.kind != "wish" || item.doubanID == "" || !withinDays(item.publishedAt, now, config.Days) {
				summary.Skipped++
				continue
			}
			key := userID + ":" + item.doubanID
			if seen[key] {
				summary.Skipped++
				continue
			}
			seen[key] = true
			if m.doubanWishRecordExists(ctx, key) {
				summary.Existing++
				continue
			}
			summary.Candidates++
			status, title, processErr := m.subscribeDoubanWish(ctx, userID, item)
			if processErr != nil {
				summary.Failed++
				appendDoubanError(summary, userID, item.title, processErr)
				_ = m.putDoubanWishRecord(ctx, key, map[string]any{
					"userId": userID, "userName": item.userName, "doubanId": item.doubanID,
					"title": item.title, "status": "failed", "lastError": processErr.Error(),
					"lastAttemptAt": time.Now().UTC().Format(time.RFC3339),
				})
				continue
			}
			if status == "subscribed" {
				summary.Subscribed++
			} else {
				summary.Existing++
			}
			_ = m.putDoubanWishRecord(ctx, key, map[string]any{
				"userId": userID, "userName": item.userName, "doubanId": item.doubanID,
				"title": item.title, "resolvedTitle": title, "status": status,
				"lastAttemptAt": time.Now().UTC().Format(time.RFC3339),
			})
		}
	}
	summary.FinishedAt = time.Now().UTC().Format(time.RFC3339)
	if summary.Failed > 0 {
		if summary.Subscribed+summary.Existing > 0 {
			summary.Status = "partial_failed"
		} else {
			summary.Status = "failed"
		}
	}
	_ = m.store.InsertPluginAudit(ctx, doubanWishPluginID, "run",
		fmt.Sprintf("同步完成：新增 %d，已存在 %d，失败 %d，跳过 %d",
			summary.Subscribed, summary.Existing, summary.Failed, summary.Skipped))
	if config.Notify {
		severity := "info"
		if summary.Status == "partial_failed" {
			severity = "warning"
		} else if summary.Status == "failed" {
			severity = "error"
		}
		_, _ = m.service.Notify(ctx, "plugin.run_finished", severity, "豆瓣想看同步完成",
			fmt.Sprintf("新增订阅 %d 条，已存在 %d 条，失败 %d 条，跳过 %d 条。",
				summary.Subscribed, summary.Existing, summary.Failed, summary.Skipped),
			"/plugins", "douban-wish:"+summary.StartedAt, map[string]any{"status": summary.Status})
	}
	return summary, nil
}

func (m *Manager) doubanWishConfig(ctx context.Context) (doubanWishConfig, error) {
	config := doubanWishConfig{Days: 7}
	row, err := m.store.GetPluginInstallation(ctx, doubanWishPluginID)
	if err != nil {
		return config, err
	}
	values := map[string]any{}
	if strings.TrimSpace(row.Config) != "" {
		_ = json.Unmarshal([]byte(row.Config), &values)
	}
	if days, ok := intValue(values["days"]); ok && days >= 1 {
		if days > 365 {
			days = 365
		}
		config.Days = days
	}
	config.Notify, _ = values["notify"].(bool)
	seen := map[string]bool{}
	switch raw := values["users"].(type) {
	case string:
		for _, line := range strings.Split(raw, "\n") {
			if user := normalizeDoubanUser(line); user != "" && !seen[user] {
				seen[user] = true
				config.Users = append(config.Users, user)
			}
		}
	case []any:
		for _, item := range raw {
			if user := normalizeDoubanUser(fmt.Sprint(item)); user != "" && !seen[user] {
				seen[user] = true
				config.Users = append(config.Users, user)
			}
		}
	}
	if len(config.Users) > 50 {
		config.Users = config.Users[:50]
	}
	return config, nil
}

func intValue(value any) (int, bool) {
	switch typed := value.(type) {
	case float64:
		return int(typed), true
	case int:
		return typed, true
	case json.Number:
		parsed, err := typed.Int64()
		return int(parsed), err == nil
	case string:
		parsed, err := strconv.Atoi(strings.TrimSpace(typed))
		return parsed, err == nil
	}
	return 0, false
}

func normalizeDoubanUser(raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" {
		return ""
	}
	if match := regexp.MustCompile(`douban\.com/people/([^/?#\s]+)`).FindStringSubmatch(value); match != nil {
		value = match[1]
	}
	if !doubanUserPattern.MatchString(value) || strings.Contains(value, "/") {
		return ""
	}
	return value
}

type doubanRSSItem struct {
	kind        string
	title       string
	doubanID    string
	userName    string
	publishedAt *time.Time
}

func (m *Manager) fetchDoubanInterests(ctx context.Context, userID string) ([]doubanRSSItem, error) {
	address := "https://www.douban.com/feed/people/" + userID + "/interests"
	requestCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(requestCtx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36")
	request.Header.Set("Accept-Language", "zh-CN,zh;q=0.9")
	request.Header.Set("Referer", "https://www.douban.com/")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, fmt.Errorf("读取豆瓣 RSS 失败：%w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("豆瓣 RSS 返回 HTTP %d", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, 5<<20))
	if err != nil {
		return nil, err
	}
	var feed doubanInterestsFeed
	if err := xml.Unmarshal(body, &feed); err != nil {
		return nil, fmt.Errorf("豆瓣 RSS 解析失败：%w", err)
	}
	items := make([]doubanRSSItem, 0, len(feed.Channel.Items))
	for _, entry := range feed.Channel.Items {
		title := strings.TrimSpace(entry.Title)
		if title == "" {
			continue
		}
		kind := "other"
		displayTitle := title
		if strings.HasPrefix(title, "想看") {
			kind = "wish"
			displayTitle = strings.TrimSpace(strings.TrimPrefix(title, "想看"))
		}
		doubanID := ""
		if match := doubanSubjectPattern.FindStringSubmatch(entry.Link); match != nil {
			doubanID = match[1]
		}
		items = append(items, doubanRSSItem{
			kind: kind, title: displayTitle, doubanID: doubanID,
			userName: strings.TrimSpace(entry.Creator), publishedAt: parseRSSDate(entry.PubDate),
		})
	}
	return items, nil
}

func parseRSSDate(value string) *time.Time {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil
	}
	for _, layout := range []string{time.RFC1123Z, time.RFC1123, "Mon, 02 Jan 2006 15:04:05 MST", time.RFC3339} {
		if parsed, err := time.Parse(layout, value); err == nil {
			return &parsed
		}
	}
	return nil
}

func withinDays(value *time.Time, now time.Time, days int) bool {
	if value == nil {
		return false
	}
	age := now.Sub(*value)
	return age >= 0 && age <= time.Duration(days)*24*time.Hour
}

func (m *Manager) subscribeDoubanWish(ctx context.Context, userID string, item doubanRSSItem) (string, string, error) {
	detail, mediaType, err := m.doubanWishDetail(ctx, item)
	if err != nil {
		return "", "", err
	}
	seasons := []int{0}
	if mediaType == "tv" {
		seasons = seasons[:0]
		for _, season := range detail.Seasons {
			if season.SeasonNumber > 0 {
				seasons = append(seasons, season.SeasonNumber)
			}
		}
		if len(seasons) == 0 {
			seasons = []int{1}
		}
	}
	identity := domain.Identity{MetadataSource: "douban", MediaType: mediaType, ExternalID: item.doubanID}
	_, err = m.service.CreateSubscriptions(ctx, identity, seasons, nil, doubanWishPluginID, userID, doubanWishPluginID)
	if err != nil {
		if appErr := domain.AsAppError(err); appErr != nil && appErr.Code == "DUPLICATE_SUBSCRIPTION" {
			return "existing", detail.Title, nil
		}
		return "", "", err
	}
	return "subscribed", detail.Title, nil
}

func (m *Manager) doubanWishDetail(ctx context.Context, item doubanRSSItem) (*domain.MetadataDetail, string, error) {
	for _, mediaType := range []string{"movie", "tv"} {
		detail, err := m.service.MetadataDetail(ctx, "douban", mediaType, item.doubanID)
		if err == nil && detail != nil {
			return detail, mediaType, nil
		}
	}
	candidates, err := m.service.SearchMetadata(ctx, "douban", item.title, 1)
	if err == nil {
		for _, candidate := range candidates {
			if candidate.ExternalID != item.doubanID {
				continue
			}
			detail, detailErr := m.service.MetadataDetail(ctx, "douban", candidate.MediaType, item.doubanID)
			if detailErr == nil && detail != nil {
				return detail, candidate.MediaType, nil
			}
		}
	}
	return nil, "", fmt.Errorf("豆瓣条目 %s 无法读取", item.doubanID)
}

func (m *Manager) doubanWishRecordExists(ctx context.Context, key string) bool {
	raw, err := m.store.GetPluginKV(ctx, doubanWishPluginID, "records", key)
	if err != nil {
		return false
	}
	var record struct {
		Status string `json:"status"`
	}
	if json.Unmarshal(raw, &record) != nil {
		return false
	}
	return record.Status == "subscribed" || record.Status == "existing"
}

func (m *Manager) putDoubanWishRecord(ctx context.Context, key string, value map[string]any) error {
	return m.store.PutPluginKV(ctx, doubanWishPluginID, "records", key, value)
}

func appendDoubanError(summary *doubanWishSummary, userID, title string, err error) {
	if len(summary.Errors) >= 20 {
		return
	}
	summary.Errors = append(summary.Errors, map[string]any{
		"userId": userID, "title": title, "message": err.Error(),
	})
}

func doubanWishDataView(ctx context.Context, db *store.Store) (map[string]any, error) {
	rows, err := db.ListPluginKV(ctx, doubanWishPluginID, "records", 50, 0)
	if err != nil {
		return nil, err
	}
	output := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		var record map[string]any
		_ = json.Unmarshal([]byte(row.Value), &record)
		output = append(output, map[string]any{
			"title": record["title"], "user": record["userName"],
			"status": record["status"], "subscribedAt": record["lastAttemptAt"],
			"result": record["resolvedTitle"],
		})
	}
	return map[string]any{
		"title": "豆瓣想看同步记录", "generatedAt": time.Now().UTC().Format(time.RFC3339),
		"summary": []map[string]any{{"label": "记录数", "value": len(output)}},
		"sections": []map[string]any{{
			"title": "最近同步", "rows": output, "emptyText": "还没有同步记录。",
		}},
	}, nil
}
