package cloudprovider

import (
	"context"
	"math"
	"net/http"
	"strconv"
	"strings"

	"github.com/zolanx/drivevision/internal/offline"
)

// OfflineProvider extends Provider. Each advertised protocol must implement create
// and status. The remaining actions are resolve, cancel and remove.
type OfflineProvider interface {
	OfflineCapabilities() offline.Capabilities
	Offline(ctx context.Context, credential, action string, req offline.Request) (offline.Result, error)
}

// A POST can be accepted even if the response is lost. Do not replay it or log echoed links.
func protectOfflineRequest(client *httpRequest) {
	client.attempts = 1
	client.privateResponse = true
	client.client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
}

func offlineResponseError(status int, code, brand string) error {
	if status < 200 || status >= 300 || code == "" {
		return fail("CLOUD_CLIENT_UPSTREAM_ERROR", brand+" 离线接口未确认操作结果。")
	}
	switch code {
	case "0":
		return nil
	case "354", "157":
		if brand == "光鸭" {
			return fail("QUOTA_EXCEEDED", "光鸭云添加次数或空间不足，请检查会员权益和可用空间。")
		}
	}
	return fail("OFFLINE_REJECTED", brand+" 拒绝离线请求，请检查链接、会员权益及剩余额度。")
}

func offlineFolderError(err error) error {
	if isAuthError(err) {
		return err
	}
	return fail("OFFLINE_REJECTED", "准备离线下载目录失败，请检查目标目录及可用空间。")
}

func queuedOfflineTask(id string) (offline.Result, error) {
	id = strings.TrimSpace(id)
	if id == "" || id == "0" || strings.ContainsAny(id, ":/?#&") {
		return offline.Result{Status: "unknown"}, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "网盘未确认离线任务标识。")
	}
	return offline.Result{RemoteID: id, Status: "queued"}, nil
}

func offlinePercent(raw string) *float64 {
	n, err := strconv.ParseFloat(raw, 64)
	if err != nil || math.IsNaN(n) || n < 0 || n > 100 {
		return nil
	}
	return &n
}
