package cloudprovider

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/zolanx/drivevision/internal/offline"
)

var (
	offlineHashPattern = regexp.MustCompile("^(?:[a-fA-F0-9]{32}|[a-fA-F0-9]{40})$")
	pan115SpaceBase    = "https://115.com"
	pan115OfflineBase  = "https://clouddownload.115.com"
)

func (p *pan115Provider) OfflineCapabilities() offline.Capabilities {
	return offline.Capabilities{Protocols: []string{"ed2k", "magnet"}, Progress: true}
}

func (p *pan115Provider) Offline(ctx context.Context, credential, action string, req offline.Request) (offline.Result, error) {
	switch action {
	case "create":
		return p.createOffline(ctx, credential, req)
	case "status":
		return p.statusOffline(ctx, credential, req)
	}
	return offline.Result{}, fail("OFFLINE_REJECTED", "115 不支持该离线操作。")
}

type pan115OfflineResponse struct {
	pan115Envelope
	Sign      string              `json:"sign"`
	Time      pan115Number        `json:"time"`
	Hash      string              `json:"info_hash"`
	PageCount pan115Number        `json:"page_count"`
	Tasks     []pan115OfflineTask `json:"tasks"`
}

type pan115OfflineTask struct {
	Hash      string       `json:"info_hash"`
	Status    pan115Number `json:"status"`
	Percent   pan115Number `json:"percentDone"`
	Rate      pan115Number `json:"rateDownload"`
	Remaining pan115Number `json:"left_time"`
	FileID    pan115Number `json:"file_id"`
	Name      string       `json:"name"`
	Size      pan115Number `json:"size"`
	Error     string       `json:"error"`
}

func (p *pan115Provider) statusOffline(ctx context.Context, credential string, req offline.Request) (offline.Result, error) {
	target := strings.TrimSpace(req.RemoteID)
	if target == "" {
		return offline.Result{Status: "unknown"}, fail("OFFLINE_REJECTED", "缺少网盘离线任务标识。")
	}
	for page := 1; page <= 100; page++ {
		query := url.Values{"ac": {"task_lists"}, "page": {strconv.Itoa(page)}, "page_size": {"30"}}
		result, err := pan115OfflineRequest(ctx, credential, pan115OfflineBase+"/web/?"+query.Encode(), nil)
		if err != nil {
			return offline.Result{RemoteID: target, Status: "unknown"}, err
		}
		for _, task := range result.Tasks {
			if !strings.EqualFold(strings.TrimSpace(task.Hash), target) {
				continue
			}
			output := offline.Result{RemoteID: task.Hash}
			statusValue, validStatus := offlineFloat(task.Status)
			status := int64(statusValue)
			switch status {
			case 0:
				if !validStatus {
					output.Status = "unknown"
					break
				}
				output.Status = "queued"
			case 1:
				output.Status = "downloading"
				if value, ok := offlineFloat(task.Percent); ok {
					value = math.Max(0, math.Min(100, value))
					output.Progress = &value
				}
				if value, ok := offlineFloat(task.Rate); ok {
					rate := max(int64(0), int64(value))
					output.Speed = &rate
				}
				if value, ok := offlineFloat(task.Remaining); ok {
					remaining := max(int64(0), int64(value))
					output.RemainingSeconds = &remaining
				}
			case 2:
				output.Status = "completed"
				if fileID := strings.TrimSpace(task.FileID.String()); fileID != "" && strings.TrimSpace(task.Name) != "" {
					size, _ := task.Size.Int64()
					output.Files = []offline.File{{ID: fileID, Name: task.Name, Size: size}}
				}
			case -1:
				output.Status = "failed"
				output.Message = "115 未完成该离线下载。"
			default:
				output.Status = "unknown"
			}
			return output, nil
		}
		count, err := result.PageCount.Int64()
		if err != nil || count <= int64(page) {
			break
		}
	}
	return offline.Result{RemoteID: target, Status: "unknown", Message: fmt.Sprintf("115 未返回任务 %s 的状态。", target)}, nil
}

func offlineFloat(value pan115Number) (float64, bool) {
	number := strings.TrimSpace(value.String())
	if number == "" || number == "null" {
		return 0, false
	}
	result, err := strconv.ParseFloat(number, 64)
	if err != nil || math.IsNaN(result) || math.IsInf(result, 0) {
		return 0, false
	}
	return result, true
}

func (p *pan115Provider) createOffline(ctx context.Context, credential string, req offline.Request) (offline.Result, error) {
	folder, err := p.ensureFolder(ctx, credential, req.TargetPath)
	if err != nil {
		return offline.Result{}, err
	}
	// p115client clouddownload_sign and clouddownload_task_add_url(type="web").
	ticket, err := pan115OfflineRequest(ctx, credential, pan115SpaceBase+"/?ct=clouddownload&ac=space", nil)
	if err != nil {
		return offline.Result{}, err
	}
	if ticket.Sign == "" || ticket.Time == "" {
		return offline.Result{}, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "115 未返回离线下载签名。")
	}
	result, err := pan115OfflineRequest(ctx, credential, pan115OfflineBase+"/web/", url.Values{
		"ac": {"add_task_url"}, "url": {req.URL}, "wp_path_id": {folder},
		"sign": {ticket.Sign}, "time": {ticket.Time.String()},
	})
	if err != nil {
		return offline.Result{Status: "unknown"}, err
	}
	if !offlineHashPattern.MatchString(result.Hash) {
		return offline.Result{Status: "unknown"}, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "115 未确认离线任务标识。")
	}
	return offline.Result{Status: "queued", RemoteID: result.Hash}, nil
}

// Offline responses may echo the submitted link. Never log the body or replay a POST.
func pan115OfflineRequest(ctx context.Context, credential, address string, form url.Values) (*pan115OfflineResponse, error) {
	client := newHTTPRequest(credential, "")
	client.headers.Set("User-Agent", pan115UserAgent)
	client.headers.Set("Referer", "https://115.com/")
	client.client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	method := http.MethodGet
	if form != nil {
		method = http.MethodPost
	}
	response, err := client.do(ctx, method, address, []byte(form.Encode()), "application/x-www-form-urlencoded")
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case http.StatusUnauthorized, http.StatusProxyAuthRequired:
		return nil, pan115Error(99, "")
	case http.StatusForbidden, http.StatusMethodNotAllowed, http.StatusTooManyRequests:
		return nil, pan115Error(51012, "")
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "115 离线请求未确认。")
	}
	var payload pan115OfflineResponse
	raw, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	if err != nil || json.Unmarshal(raw, &payload) != nil {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "115 离线响应无法解析。")
	}
	code := pan115Code(&payload.pan115Envelope)
	if code != 0 || (payload.State != true && payload.State != float64(1) && payload.State != "1") {
		if code == 10004 {
			return nil, fail("OFFLINE_REJECTED", "115 拒绝了离线链接。")
		}
		// Duplicate tasks and other ambiguous replies require reconciliation by status.
		return nil, pan115Error(code, "")
	}
	return &payload, nil
}
