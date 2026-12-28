package domain

import (
	"encoding/json"
	"slices"
	"time"
)

func readOfflineSettings(raw json.RawMessage) OfflineSettings {
	defaults := OfflineSettings{Method: "share_first", Protocol: "auto", TimeoutHours: 24, PollSeconds: 60, Concurrency: 3, Retries: 3}
	settings := defaults
	if json.Unmarshal(raw, &settings) != nil || !settings.valid() {
		return defaults
	}
	return settings
}

func (o OfflineSettings) valid() bool {
	return slices.Contains([]string{"share_first", "offline_first", "share_only", "offline_only"}, o.Method) &&
		slices.Contains([]string{"auto", "ed2k_first", "magnet_first", "ed2k_only", "magnet_only"}, o.Protocol) &&
		o.TimeoutHours > 0 && int64(o.TimeoutHours) <= int64((1<<63-1)/time.Hour) &&
		o.PollSeconds > 0 && int64(o.PollSeconds) <= int64((1<<63-1)/time.Second) && o.Concurrency > 0 && o.Retries >= 0
}
