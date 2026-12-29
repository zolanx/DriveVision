package cloudprovider

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"

	"github.com/zolanx/drivevision/internal/offline"
)

const guangyaCollection = "/cloudcollection/"

func (p *guangyaProvider) OfflineCapabilities() offline.Capabilities {
	return offline.Capabilities{Protocols: []string{"ed2k", "magnet"}, Progress: true, FileSelection: true, RemoveTask: true}
}

func (p *guangyaProvider) Offline(ctx context.Context, raw string, action string, req offline.Request) (result offline.Result, err error) {
	auth := parseGuangyaCredential(raw)
	if auth == nil {
		return offline.Result{}, fail("CLOUD_CLIENT_AUTH_EXPIRED", "请重新登录光鸭。")
	}
	originalToken := auth.AccessToken
	defer func() {
		if auth.AccessToken != originalToken {
			encoded, _ := json.Marshal(auth)
			result.UpdatedCredential = string(encoded)
		}
	}()
	switch action {
	case "resolve":
		if req.Protocol == "ed2k" {
			return offline.Result{}, nil
		}
		data, _, err := p.call(ctx, auth, guangyaCollection+"v1/resolve_res", map[string]any{"url": req.URL}, false)
		if err != nil {
			return offline.Result{}, err
		}
		info := mapValue(data["btResInfo"])
		var result offline.Result
		if !collectGuangyaFiles(sliceValue(info["subfiles"]), "", &result.Files) {
			return offline.Result{}, nil
		}
		return result, nil
	case "create":
		folder, err := p.ensureFolder(ctx, auth, req.TargetPath)
		if err != nil {
			return offline.Result{}, offlineFolderError(err)
		}
		body := map[string]any{"parentId": folder, "url": req.URL}
		if len(req.FileIDs) > 0 {
			indexes := make([]int64, 0, len(req.FileIDs))
			for _, id := range req.FileIDs {
				index, err := strconv.ParseInt(id, 10, 64)
				if err != nil || index < 0 {
					return offline.Result{}, fail("OFFLINE_REJECTED", "光鸭文件序号无效。")
				}
				indexes = append(indexes, index)
			}
			body["fileIndexes"] = indexes
		}
		data, _, err := p.call(ctx, auth, guangyaCollection+"v1/create_task", body, false)
		if err != nil {
			return offline.Result{}, err
		}
		return queuedOfflineTask(stringValue(data["taskId"]))
	case "status", "remove":
		id := strings.TrimSpace(req.RemoteID)
		if id == "" {
			return offline.Result{Status: "unknown"}, nil
		}
		body := map[string]any{"taskIds": []string{id}}
		if action == "remove" {
			body["deleteFile"] = false
			_, _, err := p.call(ctx, auth, guangyaCollection+"v2/delete_task", body, false)
			if err != nil {
				return offline.Result{}, err
			}
			return offline.Result{RemoteID: id, Status: "removed"}, nil
		}
		data, _, err := p.call(ctx, auth, guangyaCollection+"v1/list_task", body, false)
		result = offline.Result{RemoteID: id, Status: "unknown"}
		if err != nil {
			return result, err
		}
		for _, entry := range sliceValue(data["list"]) {
			task := mapValue(entry)
			if stringValue(task["taskId"]) != id {
				continue
			}
			switch stringValue(task["status"]) {
			case "0":
				result.Status = "queued"
			case "1":
				result.Status = "downloading"
				result.Progress = offlinePercent(stringValue(task["progress"]))
			case "2":
				result.Status = "completed"
			case "3", "5":
				result.Status = "failed" // Partial completion cannot establish coverage.
			case "4":
				result.Status = "cancelled"
			}
			break
		}
		return result, nil
	default:
		return offline.Result{}, fail("CLOUD_CLIENT_NOT_SUPPORTED", "光鸭不支持该离线操作。")
	}
}

// Keep the original torrent indexes, including zero, across nested folders.
func collectGuangyaFiles(entries []any, prefix string, files *[]offline.File) bool {
	for _, entry := range entries {
		item := mapValue(entry)
		name := stringValue(item["fileName"])
		if name == "" {
			return false
		}
		if item["isDir"] == true {
			if !collectGuangyaFiles(sliceValue(item["subfiles"]), prefix+name+"/", files) {
				return false
			}
			continue
		}
		id := stringValue(item["fileIndex"])
		if id == "" {
			return false
		}
		*files = append(*files, offline.File{ID: id, Name: prefix + name, Size: int64Value(item["fileSize"])})
	}
	return true
}
