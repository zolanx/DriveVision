package plugins

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
)

type verifiedOfflineClient struct {
	file     os.FileInfo
	manifest string
	client   offlineClient
}

func (m *Manager) wasmOfflineClient(ctx context.Context, row *store.PluginInstallation, manifest Manifest) offlineClient {
	descriptor := manifest.CloudClient
	if descriptor == nil || descriptor.OfflineDownload == nil || !descriptor.Available ||
		row.PackagePath == nil || m.runtime == nil || manifest.Validate() != nil || isBuiltinPlugin(row.PluginID) {
		return offlineClient{}
	}
	entry := filepath.Join(*row.PackagePath, filepath.FromSlash(manifest.Entry))
	info, err := os.Stat(entry)
	if err != nil || !info.Mode().IsRegular() {
		return offlineClient{}
	}
	if cached, ok := m.offlineClients.Load(row.PluginID); ok {
		verified := cached.(verifiedOfflineClient)
		if verified.manifest == row.Manifest && os.SameFile(verified.file, info) && verified.file.Size() == info.Size() && verified.file.ModTime() == info.ModTime() {
			return verified.client
		}
	}
	probeCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	client := m.probeOffline(probeCtx, manifest, entry)
	if probeCtx.Err() == nil {
		m.offlineClients.Store(row.PluginID, verifiedOfflineClient{file: info, manifest: row.Manifest, client: client})
	}
	return client
}

// dv_invoke is a single dispatcher. Probe each operation without host access,
// credentials or a link. Only an explicit {"supported":true} opts in.
func (m *Manager) probeOffline(ctx context.Context, manifest Manifest, entry string) offlineClient {
	module, session, err := m.runtime.instantiate(ctx, manifest.ID, entry, nil)
	if err != nil {
		return offlineClient{}
	}
	defer module.Close(ctx)
	ctx = context.WithValue(ctx, sessionKey{}, session)
	supports := func(protocol, action string) bool {
		raw, err := invokeModule(ctx, module, "cloud.offline."+action, map[string]any{"protocol": protocol, "probe": true})
		var response struct {
			Supported bool `json:"supported"`
		}
		return err == nil && json.Unmarshal(raw, &response) == nil && response.Supported
	}
	declared := *manifest.CloudClient.OfflineDownload
	client := offlineClient{manifest: manifest, entry: entry, caps: declared}
	client.caps.Protocols = nil
	for _, protocol := range supportedProtocols(declared) {
		if !supports(protocol, "create") || !supports(protocol, "status") {
			continue
		}
		client.caps.Protocols = append(client.caps.Protocols, protocol)
		if supports(protocol, "resolve") {
			client.resolve = append(client.resolve, protocol)
		} else {
			client.caps.FileSelection = false
		}
		// Client-wide flags must hold for every protocol we expose.
		client.caps.Cancel = client.caps.Cancel && supports(protocol, "cancel")
		client.caps.RemoveTask = client.caps.RemoveTask && supports(protocol, "remove")
	}
	if len(client.caps.Protocols) == 0 || ctx.Err() != nil {
		return offlineClient{}
	}
	return client
}

type offlineParams struct {
	AccountID int64 `json:"accountId"`
	offline.Request
}

func (m *Manager) invokeOfflineWASM(ctx context.Context, client offlineClient, accountID int64, action string, req offline.Request) (offline.Result, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	host := &pluginHost{manager: m, manifest: client.manifest}
	raw, err := m.runtime.Invoke(ctx, client.manifest.ID, client.entry, host, "cloud.offline."+action, offlineParams{AccountID: accountID, Request: req})
	var response struct {
		offline.Result
		OK    *bool `json:"ok"`
		Error *struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err != nil || json.Unmarshal(raw, &response) != nil || string(raw) == "null" {
		return offline.Result{}, domain.NewError("CLOUD_CLIENT_UPSTREAM_ERROR", "无法确认网盘离线操作结果。")
	}
	if response.Error != nil {
		switch response.Error.Code {
		case "OFFLINE_REJECTED", "QUOTA_EXCEEDED", "RATE_LIMITED", "CLOUD_CLIENT_AUTH_EXPIRED":
			return response.Result, domain.NewError(response.Error.Code, "网盘拒绝了离线操作。")
		}
	}
	if response.Error != nil || (response.OK != nil && !*response.OK) {
		return response.Result, domain.NewError("CLOUD_CLIENT_UPSTREAM_ERROR", "无法确认网盘离线操作结果。")
	}
	return response.Result, nil
}
