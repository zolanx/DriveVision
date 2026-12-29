package cloudprovider

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strconv"

	"github.com/zolanx/drivevision/internal/offline"
)

const pan123OfflinePath = "/offline_download/task/"

func (p *pan123Provider) OfflineCapabilities() offline.Capabilities {
	return offline.Capabilities{Protocols: []string{"magnet"}, Progress: true, FileSelection: true, Cancel: true, RemoveTask: true}
}

type pan123Resource struct {
	ID     json.Number `json:"id"`
	Result json.Number `json:"result"`
	Files  []struct {
		ID   json.Number `json:"id"`
		Name string      `json:"name"`
		Size json.Number `json:"size"`
		Type json.Number `json:"file_type"`
	} `json:"files"`
}

func (p *pan123Provider) resolveOffline(ctx context.Context, client *httpRequest, link string) (pan123Resource, error) {
	data, err := p.call(ctx, client, http.MethodPost, "/v2"+pan123OfflinePath+"resolve", nil, map[string]string{"urls": link}, false)
	if err != nil {
		return pan123Resource{}, err
	}
	var payload struct {
		List []pan123Resource `json:"list"`
	}
	if json.Unmarshal(data, &payload) != nil || len(payload.List) != 1 || payload.List[0].Result != "0" || payload.List[0].ID == "" {
		return pan123Resource{}, fail("OFFLINE_REJECTED", "123 未能解析磁力链接。")
	}
	return payload.List[0], nil
}

func (p *pan123Provider) Offline(ctx context.Context, token, action string, req offline.Request) (offline.Result, error) {
	client := p.client(token)
	protectOfflineRequest(client)
	switch action {
	case "resolve", "create":
		// Selected file IDs belong to the resource returned by this worker's resolve call.
		if action == "create" && req.ResolvedResourceID != "" && len(req.FileIDs) > 0 {
			ids := make([]json.Number, 0, len(req.FileIDs))
			for _, id := range req.FileIDs {
				ids = append(ids, json.Number(id))
			}
			return p.submitOffline(ctx, client, json.Number(req.ResolvedResourceID), ids, req.TargetPath)
		}
		resource, err := p.resolveOffline(ctx, client, req.URL)
		if err != nil {
			if action == "create" && !isAuthError(err) {
				return offline.Result{}, fail("OFFLINE_REJECTED", "123 离线解析失败，请检查链接和账号权益。")
			}
			return offline.Result{}, err
		}
		if action == "resolve" {
			result := offline.Result{ResolvedResourceID: resource.ID.String()}
			for _, file := range resource.Files {
				// A directory ID represents the entire subtree. Fall back to staging the whole pack.
				if file.Type == "1" || file.ID == "" || file.Name == "" {
					return offline.Result{}, nil
				}
				size, _ := file.Size.Int64()
				result.Files = append(result.Files, offline.File{ID: file.ID.String(), Name: file.Name, Size: size})
			}
			return result, nil
		}
		selected := make([]json.Number, 0, len(resource.Files))
		for _, file := range resource.Files {
			if file.ID == "" {
				return offline.Result{}, fail("OFFLINE_REJECTED", "123 缺少文件标识。")
			}
			if len(req.FileIDs) == 0 || slices.Contains(req.FileIDs, file.ID.String()) {
				selected = append(selected, file.ID)
			}
		}
		if len(req.FileIDs) > 0 && len(selected) != len(req.FileIDs) {
			return offline.Result{}, fail("OFFLINE_REJECTED", "123 磁力文件列表已变化，请重新解析。")
		}
		return p.submitOffline(ctx, client, resource.ID, selected, req.TargetPath)
	case "status":
		if req.RemoteID == "" {
			return offline.Result{Status: "unknown"}, nil
		}
		return p.statusOffline(ctx, client, req.RemoteID)
	case "cancel", "remove":
		id, err := strconv.ParseInt(req.RemoteID, 10, 64)
		if err != nil || id <= 0 {
			return offline.Result{}, fail("OFFLINE_REJECTED", "123 离线任务标识无效。")
		}
		body := map[string]any{"task_ids": []int64{id}}
		endpoint := "delete"
		if action == "cancel" {
			endpoint = "abort"
			body["all"] = false
			body["is_abort"] = true
		}
		_, err = p.call(ctx, client, http.MethodPost, pan123OfflinePath+endpoint, nil, body, false)
		if err != nil {
			return offline.Result{}, err
		}
		if action == "cancel" {
			// An accepted abort request alone is not proof the task has stopped.
			return offline.Result{RemoteID: req.RemoteID, Status: "cancelling"}, nil
		}
		return offline.Result{RemoteID: req.RemoteID, Status: "removed"}, nil
	default:
		return offline.Result{}, fail("CLOUD_CLIENT_NOT_SUPPORTED", "123 不支持该离线操作。")
	}
}

func (p *pan123Provider) submitOffline(ctx context.Context, client *httpRequest, resourceID json.Number, selected []json.Number, targetPath string) (offline.Result, error) {
	folder, err := p.ensureFolder(ctx, client, targetPath)
	if err != nil {
		return offline.Result{}, offlineFolderError(err)
	}
	dir, err := strconv.ParseInt(folder, 10, 64)
	if err != nil || dir < 0 {
		return offline.Result{}, fail("OFFLINE_REJECTED", "123 下载目录无效。")
	}
	body := map[string]any{"upload_dir": dir, "resource_list": []map[string]any{{"resource_id": resourceID, "select_file_id": selected}}}
	data, err := p.call(ctx, client, http.MethodPost, "/v2"+pan123OfflinePath+"submit", nil, body, false)
	if err != nil {
		return offline.Result{}, err
	}
	var response struct {
		Tasks []struct {
			ID        json.Number `json:"task_id"`
			ErrorCode json.Number `json:"err_code"`
			Result    json.Number `json:"result"`
		} `json:"task_list"`
	}
	if json.Unmarshal(data, &response) != nil || len(response.Tasks) != 1 || response.Tasks[0].Result == "" {
		return queuedOfflineTask("")
	}
	task := response.Tasks[0]
	if task.Result != "0" {
		if task.ErrorCode == "41006" {
			return offline.Result{}, fail("QUOTA_EXCEEDED", "123 离线下载额度不足，请检查会员权益。")
		}
		return offline.Result{}, fail("OFFLINE_REJECTED", "123 拒绝创建离线任务，请检查账号权益和额度。")
	}
	return queuedOfflineTask(task.ID.String())
}

func (p *pan123Provider) statusOffline(ctx context.Context, client *httpRequest, id string) (offline.Result, error) {
	result := offline.Result{RemoteID: id, Status: "unknown"}
	const pageSize = 100
	for page := 1; page <= 100; page++ {
		body := map[string]any{"current_page": page, "page_size": pageSize, "status_arr": []int{0, 1, 2, 3, 4}}
		data, err := p.call(ctx, client, http.MethodPost, pan123OfflinePath+"list", nil, body, false)
		if err != nil {
			return result, err
		}
		var payload struct {
			Total json.Number `json:"total"`
			List  []struct {
				ID       json.Number `json:"task_id"`
				Status   json.Number `json:"status"`
				Progress json.Number `json:"progress"`
				Speed    json.Number `json:"speed"`
			} `json:"list"`
		}
		if json.Unmarshal(data, &payload) != nil {
			return result, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "123 离线任务列表异常。")
		}
		for _, task := range payload.List {
			if task.ID.String() != id {
				continue
			}
			switch task.Status {
			case "0":
				result.Status = "downloading"
				result.Progress = offlinePercent(task.Progress.String())
				if speed, err := task.Speed.Int64(); err == nil && speed >= 0 {
					result.Speed = &speed
				}
			case "1":
				result.Status = "failed"
			case "2":
				result.Status = "completed"
			case "3", "4":
				result.Status = "queued"
			}
			return result, nil
		}
		total, _ := payload.Total.Int64()
		if len(payload.List) == 0 || total <= 0 && len(payload.List) < pageSize || total > 0 && int64(page*pageSize) >= total {
			break
		}
	}
	return result, nil
}
