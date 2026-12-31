package domain

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/applog"
	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
)

type inspectionOfflineCandidate struct {
	Deferred     *DeferredResource
	Protocol     string
	URL          string
	Key          string
	Title        string
	SizeBytes    *int64
	EpisodeRange *string
	Sources      []string
}

func (s *Service) searchInspectionOfflineCandidates(ctx context.Context, task store.InspectionTask, subscription store.Subscription, settings *Settings, queries []string, missing []int) ([]inspectionOfflineCandidate, error) {
	if s.ResourceSearch == nil {
		return []inspectionOfflineCandidate{}, nil
	}
	allowed := offlineAllowedProtocols(settings.OfflineDownload.Protocol)
	if len(allowed) == 0 {
		return []inspectionOfflineCandidate{}, nil
	}
	seenQuery := map[string]bool{}
	seen := map[string]int{}
	output := make([]inspectionOfflineCandidate, 0)
	var firstErr error
	executed := 0
	for _, query := range queries {
		if executed >= 2 {
			break
		}
		normalized := strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(query)), " "))
		if normalized == "" || seenQuery[normalized] {
			continue
		}
		seenQuery[normalized] = true
		executed++
		request := inspectionSearchRequest(subscription, missing)
		request.OfflineOnly = true
		request.Query = strings.TrimSpace(query)
		response, err := s.ResourceSearch(ctx, request)
		for _, report := range response.Reports {
			s.logResourceSourceReport(task.RunID, report)
		}
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		for _, item := range response.Candidates {
			kind := strings.ToLower(strings.TrimSpace(item.Type))
			if kind == "" {
				if link, linkErr := offline.ParseLink(item.URL); linkErr == nil {
					kind = link.Protocol
				}
			}
			if kind != "ed2k" && kind != "magnet" {
				continue
			}
			if !contains(allowed, kind) {
				continue
			}
			var link offline.Link
			if item.Deferred != nil {
				link.Key = item.Deferred.Key()
			} else {
				parsed, linkErr := offline.ParseLink(strings.TrimSpace(item.URL))
				if linkErr != nil || parsed.Protocol != kind {
					continue
				}
				link = parsed
			}
			title := strings.TrimSpace(item.Title)
			if title == "" {
				title = link.Name
			}
			if title == "" {
				continue
			}
			size := link.Size
			if size <= 0 {
				if parsed := parseSizeBytes(strings.TrimSpace(item.Size)); parsed != nil {
					size = *parsed
				}
			}
			episodeRange := parseResourceEpisodeRange(item.EpisodeRange, title)
			candidate := inspectionOfflineCandidate{
				Deferred: item.Deferred,
				Protocol: kind, URL: link.URL, Key: link.Key, Title: title,
				SizeBytes: ptrInt64(size), EpisodeRange: episodeRange,
				Sources: append([]string(nil), item.Sources...),
			}
			if len(candidate.Sources) == 0 && strings.TrimSpace(item.Source) != "" {
				candidate.Sources = []string{strings.TrimSpace(item.Source)}
			}
			if index, ok := seen[link.Key]; ok {
				existing := &output[index]
				for _, source := range candidate.Sources {
					if !contains(existing.Sources, source) {
						existing.Sources = append(existing.Sources, source)
					}
				}
				if existing.Title == "" {
					existing.Title = candidate.Title
				}
				if existing.SizeBytes == nil {
					existing.SizeBytes = candidate.SizeBytes
				}
				if existing.EpisodeRange == nil {
					existing.EpisodeRange = candidate.EpisodeRange
				}
				continue
			}
			seen[link.Key] = len(output)
			output = append(output, candidate)
		}
	}
	if len(output) == 0 && firstErr != nil {
		return nil, firstErr
	}
	titles := []string{subscription.Title}
	if detail := s.inspectionMetadataDetail(ctx, subscription); detail != nil && detail.OriginalTitle != "" {
		titles = append(titles, detail.OriginalTitle)
	}
	filtered := make([]inspectionOfflineCandidate, 0, len(output))
	for _, candidate := range output {
		if !CandidateTitleMatches(candidate.Title, titles) {
			continue
		}
		if !CandidateMatchesSeason(candidate.Title, candidate.EpisodeRange, subscription.SeasonNumber) {
			continue
		}
		if subscription.MediaType == "tv" && !EpisodeRangeMatches(candidate.EpisodeRange, missing, subscription.SeasonNumber) {
			continue
		}
		filtered = append(filtered, candidate)
	}
	if len(settings.SourcePreferences) > 0 {
		preferred := make([]inspectionOfflineCandidate, 0, len(filtered))
		for _, candidate := range filtered {
			if SourcePreferenceMatches(candidate.Title, settings.SourcePreferences) {
				preferred = append(preferred, candidate)
			}
		}
		if len(preferred) > 0 {
			filtered = preferred
		}
	}
	ranks := make(map[string]int, len(filtered))
	for _, candidate := range filtered {
		ranks[candidate.Key] = episodeCoverageRank(candidate.Title, candidate.EpisodeRange, subscription.SeasonNumber, missing)
	}
	sort.SliceStable(filtered, func(i, j int) bool {
		left, right := filtered[i], filtered[j]
		if left.Deferred.PaidLast() != right.Deferred.PaidLast() {
			return right.Deferred.PaidLast()
		}
		if ranks[left.Key] != ranks[right.Key] {
			return ranks[left.Key] > ranks[right.Key]
		}
		leftProtocol := offlineProtocolRank(settings.OfflineDownload.Protocol, left.Protocol)
		rightProtocol := offlineProtocolRank(settings.OfflineDownload.Protocol, right.Protocol)
		if settings.OfflineDownload.Protocol != "auto" && leftProtocol != rightProtocol {
			return leftProtocol < rightProtocol
		}
		leftSingle, rightSingle := offlineLooksSingle(left), offlineLooksSingle(right)
		if leftSingle != rightSingle {
			return leftSingle
		}
		if leftProtocol != rightProtocol {
			return leftProtocol < rightProtocol
		}
		leftSize, rightSize := int64(0), int64(0)
		if left.SizeBytes != nil {
			leftSize = *left.SizeBytes
		}
		if right.SizeBytes != nil {
			rightSize = *right.SizeBytes
		}
		if leftSize != rightSize {
			return leftSize > rightSize
		}
		return left.Key < right.Key
	})
	if len(filtered) > 20 {
		filtered = filtered[:20]
	}
	return filtered, nil
}

func ptrInt64(value int64) *int64 {
	if value <= 0 {
		return nil
	}
	return &value
}

func offlineAllowedProtocols(preference string) []string {
	switch preference {
	case "ed2k_only":
		return []string{"ed2k"}
	case "magnet_only":
		return []string{"magnet"}
	default:
		return []string{"ed2k", "magnet"}
	}
}

func offlineProtocolRank(preference, protocol string) int {
	switch preference {
	case "ed2k_first", "ed2k_only":
		if protocol == "ed2k" {
			return 0
		}
		return 1
	case "magnet_first", "magnet_only":
		if protocol == "magnet" {
			return 0
		}
		return 1
	case "auto":
		if protocol == "ed2k" {
			return 0
		}
		return 1
	}
	return 1
}

func offlineLooksSingle(candidate inspectionOfflineCandidate) bool {
	title := candidate.Title
	if collectionTitle.MatchString(title) {
		return false
	}
	if candidate.EpisodeRange != nil {
		scope := ParseSeasonScope(*candidate.EpisodeRange)
		if scope.AllSeasons || len(scope.Seasons) > 1 {
			return false
		}
	}
	return true
}

func offlineCandidateEpisodes(candidate inspectionOfflineCandidate, subscription store.Subscription, missing []int) []int {
	if subscription.MediaType != "tv" {
		return nil
	}
	episodes := make([]int, 0)
	for _, episode := range missing {
		if EpisodeRangeMatches(candidate.EpisodeRange, []int{episode}, subscription.SeasonNumber) {
			episodes = append(episodes, episode)
		}
	}
	return episodes
}

func (s *Service) processInspectionOffline(ctx context.Context, task store.InspectionTask, subscription store.Subscription, settings *Settings, plans []inspectionBrandPlan, queries []string, missing []int) (int, []int, error) {
	remaining := append([]int(nil), missing...)
	accounts := make([]store.CloudAccount, 0)
	for _, plan := range plans {
		accounts = append(accounts, plan.Accounts...)
	}
	if len(accounts) == 0 {
		return 0, remaining, NewError("NO_COMPATIBLE_CLOUD_ACCOUNT", "没有可用的网盘账号。")
	}
	offlineAccounts := make([]store.CloudAccount, 0, len(accounts))
	for _, account := range accounts {
		if _, capErr := s.offlineAccount(ctx, account.ID); capErr == nil {
			offlineAccounts = append(offlineAccounts, account)
		}
	}
	if len(offlineAccounts) == 0 {
		if subscription.TargetCloudAccountID != nil {
			return 0, remaining, NewError("CLOUD_CLIENT_NOT_SUPPORTED", "目标账号不支持离线下载。")
		}
		s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "没有支持离线下载的可用账号，跳过离线搜索。")
		return 0, remaining, nil
	}
	candidates, err := s.searchInspectionOfflineCandidates(ctx, task, subscription, settings, queries, missing)
	if err != nil {
		s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "离线资源搜索失败。", "error="+quoteLogValue(err.Error()))
		return 0, missing, nil
	}
	if len(candidates) == 0 {
		s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "没有找到匹配的离线资源。")
		return 0, missing, nil
	}
	submitted := 0
	for _, candidate := range candidates {
		if len(remaining) == 0 && subscription.MediaType == "tv" {
			break
		}
		episodes := offlineCandidateEpisodes(candidate, subscription, remaining)
		if subscription.MediaType == "tv" && len(episodes) == 0 {
			continue
		}
		handled := false
		var resolved []string
		for _, account := range offlineAccounts {
			caps, capErr := s.offlineAccount(ctx, account.ID)
			if capErr != nil || !caps.Supports(candidate.Protocol) {
				continue
			}
			if ref := candidate.Deferred; ref != nil && resolved == nil {
				if !ref.CanResolve(candidate.EpisodeRange, remaining) {
					break
				}
				var resolveErr error
				resolved, resolveErr = ref.Resolve(ctx)
				if resolveErr != nil {
					s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "离线候选解锁失败。", "reason="+quoteLogValue(resolveErr.Error()))
					break
				}
				s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "离线资源解锁成功。", "points="+strconv.Itoa(ref.Spent))
			}
			input := OfflineSubmitInput{
				RequestID: fmt.Sprintf("inspection:%d:%d:%s:%d", task.RunID, task.ID, candidate.Key, account.ID),
				Mode:      "subscription", Duplicate: "skip", AccountID: account.ID,
				SubscriptionID: subscription.ID, InspectionID: task.RunID,
				Items: []OfflineInputItem{{
					URL: candidate.URL, Name: candidate.Title,
					EpisodeNumber: 0, Episodes: episodes, Sources: candidate.Sources,
				}},
			}
			if len(episodes) == 1 {
				input.Items[0].EpisodeNumber = episodes[0]
			}
			if resolved != nil {
				input.Items = nil
				for _, raw := range resolved {
					link, err := offline.ParseLink(raw)
					if err != nil || link.Protocol != candidate.Protocol {
						continue
					}
					item := OfflineInputItem{URL: link.URL, Name: candidate.Title, Episodes: episodes, Sources: candidate.Sources}
					if len(resolved) > 1 && subscription.MediaType == "tv" {
						span := ParseEpisodeRange(link.Name)
						if span == nil {
							continue
						}
						item.Episodes = offlineCandidateEpisodes(inspectionOfflineCandidate{EpisodeRange: span}, subscription, remaining)
						if len(item.Episodes) == 0 {
							continue
						}
						item.Name = link.Name
					}
					if len(item.Episodes) == 1 {
						item.EpisodeNumber = item.Episodes[0]
					}
					input.Items = append(input.Items, item)
				}
				if len(input.Items) == 0 {
					break
				}
				if len(resolved) > 1 && subscription.MediaType == "tv" {
					episodes = nil
					for _, item := range input.Items {
						episodes = append(episodes, item.Episodes...)
					}
				}
			}
			batchID, submitErr := s.SubmitOffline(ctx, input)
			if submitErr != nil {
				if app := AsAppError(submitErr); app != nil && app.Code == "OFFLINE_DUPLICATE" {
					s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "目标已有活动离线下载，跳过重复提交。", "candidate="+quoteLogValue(candidate.Title))
					handled = true
					break
				}
				if subscription.TargetCloudAccountID != nil && isAccountFailoverError(submitErr) {
					return submitted, remaining, submitErr
				}
				s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "离线提交被拒绝，尝试下一个兼容账号或候选。",
					"accountId="+strconv.FormatInt(account.ID, 10), "error="+quoteLogValue(submitErr.Error()))
				continue
			}
			// Attempt a bounded immediate submission so an explicit rejection can use the next account.
			if err := s.RunOfflineOnce(ctx); err != nil {
				s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "离线提交状态暂未确认，保留后台跟踪。", "error="+quoteLogValue(err.Error()))
			}
			var batch store.OfflineBatch
			if err := s.Store.DB.WithContext(ctx).First(&batch, batchID).Error; err == nil {
				var failed store.OfflineItem
				if err := s.Store.DB.WithContext(ctx).Where("batch_id = ? AND status = ?", batchID, "failed").First(&failed).Error; err == nil {
					if subscription.TargetCloudAccountID != nil && isAccountFailoverError(&AppError{Code: failed.ErrorCode, Message: failed.ErrorMessage}) {
						return submitted, remaining, &AppError{Code: failed.ErrorCode, Message: failed.ErrorMessage}
					}
					s.TaskLog(applog.LevelWarning, "inspection", task.RunID, "离线提交未被网盘接受，尝试下一个兼容账号或候选。",
						"accountId="+strconv.FormatInt(account.ID, 10), "errorCode="+failed.ErrorCode)
					continue
				}
			}
			submitted++
			if len(episodes) > 0 {
				remaining = withoutInts(remaining, episodes)
			} else if subscription.MediaType == "movie" {
				remaining = nil
			}
			s.TaskLog(applog.LevelInfo, "inspection", task.RunID, "已提交离线下载任务。",
				"cloudClientId="+account.CloudClientID, "accountId="+strconv.FormatInt(account.ID, 10),
				"batchId="+strconv.FormatInt(batchID, 10), "protocol="+candidate.Protocol,
				"remaining="+formatIntList(remaining))
			handled = true
			break
		}
		if resolved != nil {
			candidate.Deferred.Report(ctx, handled)
		}
		if handled && len(remaining) == 0 {
			break
		}
	}
	return submitted, remaining, nil
}

func withoutInts(values, remove []int) []int {
	drop := map[int]bool{}
	for _, value := range remove {
		drop[value] = true
	}
	output := make([]int, 0, len(values))
	for _, value := range values {
		if !drop[value] {
			output = append(output, value)
		}
	}
	return output
}

func (s *Service) succeedInspectionOfflineSubmitted(ctx context.Context, task store.InspectionTask, subscription store.Subscription, submitted int) {
	now := time.Now().UTC()
	_ = s.Store.DB.WithContext(ctx).Model(&task).Updates(map[string]any{
		"status": "succeeded", "error_code": nil, "error_message": nil, "updated_at": now,
	}).Error
	s.TaskLog(applog.LevelInfo, "inspection", task.RunID,
		fmt.Sprintf("巡检任务已提交 %d 个离线下载任务：《%s》第 %d 季。", submitted, subscription.Title, subscription.SeasonNumber),
		"submitted="+strconv.Itoa(submitted))
	_, _ = s.Notify(ctx, "inspection.succeeded", "info", "巡检已提交离线下载",
		fmt.Sprintf("《%s》第 %d 季已提交 %d 个离线下载任务，完成后自动入库。", subscription.Title, subscription.SeasonNumber, submitted),
		"/tasks", fmt.Sprintf("inspection:%d:offline:%d", task.ID, submitted), nil)
}
