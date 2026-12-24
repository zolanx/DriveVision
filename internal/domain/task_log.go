package domain

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/zolanx/drivevision/internal/applog"
)

func quoteLogValue(value string) string {
	value = strings.ReplaceAll(value, "\r\n", " ")
	value = strings.ReplaceAll(value, "\n", " ")
	if value == "" {
		return `""`
	}
	return strconv.Quote(value)
}

func formatIntList(values []int) string {
	if len(values) == 0 {
		return "[]"
	}
	parts := make([]string, len(values))
	for index, value := range values {
		parts[index] = strconv.Itoa(value)
	}
	return "[" + strings.Join(parts, ",") + "]"
}

func summarizeMediaStep(step string, stats map[string]any) string {
	number := func(key string) int64 {
		switch value := stats[key].(type) {
		case int:
			return int64(value)
		case int64:
			return value
		case float64:
			return int64(value)
		default:
			return 0
		}
	}
	suffix := ""
	if failed := number("failed"); failed > 0 {
		suffix = fmt.Sprintf(" · %d 项失败", failed)
	}
	switch step {
	case "scan":
		return fmt.Sprintf("扫描 %d 个账号 · 发现 %d 个视频 · 新增 %d 条记录 · 更新 %d 条覆盖%s",
			number("accountsScanned"), number("filesFound"), number("filesAdded"), number("coverageUpdated"), suffix)
	case "cleanup":
		return fmt.Sprintf("清理 %d 个账号 · 删除 %d 条失效记录 · 移除 %d 条失效覆盖%s",
			number("accountsScanned"), number("removedFiles"), number("coverageRemoved"), suffix)
	case "dedupe":
		return fmt.Sprintf("扫描 %d 组 · 删除 %d 个重复视频、%d 个字幕 · 释放 %s%s",
			number("groupsScanned"), number("deletedVideos"), number("deletedSubtitles"),
			formatLogBytes(number("freedBytes")), suffix)
	default:
		return fmt.Sprintf("改名 %d 个视频、%d 个字幕%s",
			number("renamedVideos"), number("renamedSubtitles"), suffix)
	}
}

func summarizeWork(steps []string, stepStats map[string]any) string {
	succeeded := 0
	parts := make([]string, 0, len(steps))
	for _, step := range steps {
		failed := false
		if stats, ok := stepStats[step].(map[string]any); ok {
			if flag, ok := stats["ok"].(bool); ok && !flag {
				failed = true
			}
		}
		if failed {
			parts = append(parts, mediaTaskLabel(step)+"失败")
		} else {
			succeeded++
			parts = append(parts, mediaTaskLabel(step)+"成功")
		}
	}
	return fmt.Sprintf("%d/%d 步完成：%s", succeeded, len(steps), strings.Join(parts, " · "))
}

func statusLogLevel(status string) applog.Level {
	switch status {
	case "failed":
		return applog.LevelError
	case "partial_failed", "cancelled", "interrupted":
		return applog.LevelWarning
	default:
		return applog.LevelInfo
	}
}

func formatLogBytes(bytes int64) string {
	if bytes <= 0 {
		return "0 B"
	}
	units := []string{"B", "KB", "MB", "GB", "TB"}
	value := float64(bytes)
	index := 0
	for value >= 1024 && index < len(units)-1 {
		value /= 1024
		index++
	}
	if index == 0 {
		return fmt.Sprintf("%d %s", int64(value), units[index])
	}
	return fmt.Sprintf("%.1f %s", value, units[index])
}
