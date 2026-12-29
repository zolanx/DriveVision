package cloudprovider

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptrace"
	"os"
	"strings"
	"sync/atomic"
	"time"

	"github.com/yinzhenyu/qrypt/pkg/drive"
	"github.com/yinzhenyu/qrypt/pkg/drivers/quark"
	"github.com/zolanx/drivevision/internal/offline"
)

func (p *quarkProvider) OfflineCapabilities() offline.Capabilities {
	if p.ID() != "quark" && p.ID() != "uc" {
		return offline.Capabilities{}
	}
	return offline.Capabilities{Protocols: []string{"magnet"}, FileSelection: true, Progress: true, Cancel: true}
}

func (p *quarkProvider) Offline(ctx context.Context, cookie, action string, req offline.Request) (offline.Result, error) {
	if (p.ID() != "quark" && p.ID() != "uc") || (req.Protocol != "" && req.Protocol != "magnet") {
		return offline.Result{}, fail("CLOUD_CLIENT_NOT_SUPPORTED", "此网盘或协议未开放离线下载。")
	}
	if strings.TrimSpace(cookie) == "" {
		return offline.Result{}, fail("CLOUD_CLIENT_AUTH_EXPIRED", "请重新登录"+p.config.label+"。")
	}
	switch action {
	case "status", "cancel":
		return p.offlineTask(ctx, cookie, action, req.RemoteID)
	case "resolve", "create":
		if req.Protocol != "magnet" || !strings.HasPrefix(strings.ToLower(req.URL), "magnet:?") {
			return offline.Result{}, fail("OFFLINE_REJECTED", "请提供有效的磁力链接。")
		}
	default:
		return offline.Result{}, fail("CLOUD_CLIENT_NOT_SUPPORTED", p.config.label+"未开放该离线操作。")
	}

	input := drive.OfflineDownloadRequest{SourceKind: drive.OfflineSourceMagnet, Source: req.URL}
	if action == "create" {
		client := p.clientFor(cookie)
		protectOfflineRequest(client)
		folder, err := p.ensureFolder(ctx, client, req.TargetPath)
		if err != nil {
			return offline.Result{}, offlineFolderError(err)
		}
		input.DestinationID = folder
		if len(req.FileIDs) > 0 {
			input.Selection = drive.OfflineSelection{Mode: drive.OfflineSelectionInclude}
			for _, name := range req.FileIDs {
				input.Selection.Include = append(input.Selection.Include, quarkLiteralPattern.Replace(name))
			}
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	// UC shares the Quark cloud-drive protocol. The pinned driver keeps its
	// Quark client defaults, so UC parameters still need real-account checks.
	driver := quark.New(cookie, quark.Options{BaseURL: p.config.baseURL, V2URL: p.config.baseURL})
	state := &quarkOfflineSession{}
	driver.InstallStateStore(state)
	defer driver.Drop(ctx)
	if action == "resolve" {
		preview, err := driver.InspectOfflineDownload(ctx, input)
		result := offline.Result{UpdatedCredential: state.cookie}
		if err != nil {
			return result, quarkOfflineError(p.config.label, err)
		}
		seen := make(map[string]bool)
		for _, file := range preview.Files {
			// The driver selects by name. Ambiguous names require filtering after staging.
			if file.Name == "" || seen[file.Name] {
				result.Files = nil
				break
			}
			seen[file.Name] = true
			result.Files = append(result.Files, offline.File{ID: file.Name, Name: file.Name, Size: file.Size})
		}
		return result, nil
	}

	// The pinned driver issues one parse and one submit. Stop its automatic
	// retry before a third request can replay a non-idempotent submission.
	var attempts atomic.Int32
	ctx = httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{GetConn: func(string) {
		if attempts.Add(1) > 2 {
			cancel()
		}
	}})
	task, err := driver.CreateOfflineDownload(ctx, input)
	if err != nil {
		return offline.Result{UpdatedCredential: state.cookie}, quarkOfflineError(p.config.label, err)
	}
	result, err := queuedOfflineTask(task.ID)
	result.UpdatedCredential = state.cookie
	return result, err
}

var quarkLiteralPattern = strings.NewReplacer(`\`, `\\`, "*", `\*`, "?", `\?`, "[", `\[`)

// Let the host persist cookie rotations through the existing encrypted account store.
type quarkOfflineSession struct{ cookie string }

func (*quarkOfflineSession) LoadJSON(string, any) error { return os.ErrNotExist }
func (s *quarkOfflineSession) SaveJSON(name string, value any) error {
	if name != "quark_cookie.json" {
		return nil
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	var state struct {
		Cookie string `json:"cookie"`
	}
	if err := json.Unmarshal(raw, &state); err != nil {
		return err
	}
	s.cookie = state.Cookie
	return nil
}

func quarkOfflineError(label string, err error) error {
	var providerErr *drive.OfflineError
	if errors.As(err, &providerErr) {
		switch providerErr.Code {
		case drive.OfflineErrAuthRequired:
			return fail("CLOUD_CLIENT_AUTH_EXPIRED", "请重新登录"+label+"。")
		case drive.OfflineErrQuotaExceeded, drive.OfflineErrSpaceInsufficient:
			return fail("QUOTA_EXCEEDED", label+"离线下载额度或空间不足，请检查会员权益。")
		case drive.OfflineErrSourceInvalid, drive.OfflineErrSourceForbidden, drive.OfflineErrSourceUnsupported, drive.OfflineErrFileTooLarge:
			return fail("OFFLINE_REJECTED", label+"拒绝了该资源，请检查链接和文件大小。")
		case drive.OfflineErrDuplicate:
			return fail("OFFLINE_REJECTED", label+"已存在该离线任务。")
		}
	}
	return fail("CLOUD_CLIENT_UPSTREAM_ERROR", "无法确认"+label+"离线操作结果。")
}

func (p *quarkProvider) offlineTask(ctx context.Context, cookie, action, id string) (offline.Result, error) {
	result := offline.Result{RemoteID: id, Status: "unknown"}
	if strings.TrimSpace(id) == "" {
		return result, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	driver := quark.New(cookie, quark.Options{BaseURL: p.config.baseURL, V2URL: p.config.baseURL})
	state := &quarkOfflineSession{}
	driver.InstallStateStore(state)
	defer driver.Drop(ctx)
	if action == "cancel" {
		err := driver.CancelOfflineDownload(ctx, id)
		result.UpdatedCredential = state.cookie
		if err != nil {
			if quarkTaskMissing(err) {
				return result, nil
			}
			return result, quarkOfflineError(p.config.label, err)
		}
		result.Status = "cancelling"
		return result, nil
	}
	task, err := driver.GetOfflineDownload(ctx, id)
	result.UpdatedCredential = state.cookie
	if err != nil {
		if quarkTaskMissing(err) {
			return result, nil
		}
		return result, quarkOfflineError(p.config.label, err)
	}
	switch task.State {
	case drive.OfflineStateQueued:
		result.Status = "queued"
	case drive.OfflineStateRunning:
		result.Status = "downloading"
		progress := task.Progress.Percent
		if progress >= 0 && progress <= 100 {
			result.Progress = &progress
		}
	case drive.OfflineStateSucceeded:
		result.Status = "completed"
	case drive.OfflineStateFailed:
		result.Status = "failed"
	case drive.OfflineStateCanceled:
		result.Status = "cancelled"
	}
	return result, nil
}

func quarkTaskMissing(err error) bool {
	var providerErr *drive.OfflineError
	return errors.As(err, &providerErr) && providerErr.Code == drive.OfflineErrProviderTaskMissing
}
