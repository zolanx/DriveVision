package plugins

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/zolanx/drivevision/internal/cloudprovider"
	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
)

func previewOfflineClient(id string) bool {
	return id == "quark" || id == "uc" || id == "pan123" || id == "guangya"
}

type offlineClient struct {
	caps     offline.Capabilities
	native   cloudprovider.OfflineProvider
	manifest Manifest
	entry    string
	resolve  []string
}

func (m *Manager) offlineClient(ctx context.Context, pluginID string, existing bool) offlineClient {
	row, err := m.Get(ctx, pluginID)
	if err != nil || !row.Enabled || row.Status != "installed" {
		return offlineClient{}
	}
	manifest, err := m.Manifest(*row)
	if err != nil || manifest.ID != pluginID || manifest.Type != "cloud-client" || !manifest.Permissions.CloudClient {
		return offlineClient{}
	}
	if row.Source != "builtin" {
		return m.wasmOfflineClient(ctx, row, manifest)
	}
	provider, ok := m.provider(pluginID).(cloudprovider.OfflineProvider)
	if !ok {
		return offlineClient{}
	}
	caps := provider.OfflineCapabilities()
	caps.Protocols = supportedProtocols(caps)
	// Turning off preview protocols stops new submissions, but the worker must still reconcile existing tasks.
	if !existing && previewOfflineClient(pluginID) {
		var settings struct {
			Magnet bool `json:"offlineMagnet"`
			ED2K   bool `json:"offlineED2K"`
		}
		if json.Unmarshal([]byte(row.Config), &settings) != nil {
			return offlineClient{}
		}
		if !settings.Magnet {
			caps.FileSelection = false
		}
		caps.Protocols = slices.DeleteFunc(caps.Protocols, func(protocol string) bool {
			return protocol == "magnet" && !settings.Magnet || protocol == "ed2k" && !settings.ED2K
		})
	}
	if len(caps.Protocols) == 0 {
		return offlineClient{}
	}
	client := offlineClient{native: provider, caps: caps}
	if caps.FileSelection {
		client.resolve = caps.Protocols
	}
	return client
}

func supportedProtocols(caps offline.Capabilities) []string {
	var protocols []string
	for _, protocol := range []string{"ed2k", "magnet"} {
		if caps.Supports(protocol) {
			protocols = append(protocols, protocol)
		}
	}
	return protocols
}

func (m *Manager) CloudOfflineCapabilities(ctx context.Context, pluginID string) offline.Capabilities {
	caps := m.offlineClient(ctx, pluginID, false).caps
	caps.Protocols = slices.Clone(caps.Protocols)
	return caps
}

func (m *Manager) ExistingOfflineCapabilities(ctx context.Context, pluginID string) offline.Capabilities {
	return m.offlineClient(ctx, pluginID, true).caps
}

func (c offlineClient) allows(action string, req offline.Request) bool {
	if len(c.caps.Protocols) == 0 || (req.Protocol != "" && !c.caps.Supports(req.Protocol)) {
		return false
	}
	if len(req.FileIDs) > 0 && (action != "create" || !c.caps.FileSelection) {
		return false
	}
	switch action {
	case "resolve":
		return slices.Contains(c.resolve, req.Protocol) && matchesOfflineURL(req)
	case "create":
		return matchesOfflineURL(req) && validOfflineDirectory(req.TargetPath)
	case "status":
		// A lost create response can only be reconciled with the original link and path.
		return strings.TrimSpace(req.RemoteID) != "" || (matchesOfflineURL(req) && validOfflineDirectory(req.TargetPath))
	case "cancel":
		return c.caps.Cancel && strings.TrimSpace(req.RemoteID) != ""
	case "remove":
		return c.caps.RemoveTask && strings.TrimSpace(req.RemoteID) != ""
	default:
		return false
	}
}

func matchesOfflineURL(req offline.Request) bool {
	scheme, value, ok := strings.Cut(req.URL, ":")
	return ok && req.Protocol != "" && strings.EqualFold(scheme, req.Protocol) && strings.TrimSpace(value) != ""
}

func validOfflineDirectory(target string) bool {
	if !strings.HasPrefix(target, "/") || strings.ContainsAny(target, "\\\x00\r\n") {
		return false
	}
	for _, part := range strings.Split(target, "/") {
		if part == ".." || part == "." {
			return false
		}
	}
	return true
}

func (m *Manager) CloudOffline(ctx context.Context, accountID int64, action string, req offline.Request) (offline.Result, error) {
	account, credential, err := m.service.CloudAccountCredential(ctx, accountID)
	if err != nil || accountID <= 0 || account.Status != "connected" || credential == "" {
		return offline.Result{}, domain.NewError("NO_COMPATIBLE_CLOUD_ACCOUNT", "指定的网盘账号不可用。")
	}
	client := m.offlineClient(ctx, account.CloudClientID, action == "status" || action == "cancel" || action == "remove")
	if !client.allows(action, req) {
		return offline.Result{}, domain.NewError("CLOUD_CLIENT_NOT_SUPPORTED", "网盘客户端不支持此离线操作或参数无效。")
	}
	if client.native == nil {
		return m.invokeOfflineWASM(ctx, client, accountID, action, req)
	}
	result, err := client.native.Offline(ctx, credential, action, req)
	if result.UpdatedCredential != "" {
		encrypted, encryptErr := m.service.Encrypt(result.UpdatedCredential)
		result.UpdatedCredential = ""
		if encryptErr == nil {
			// A concurrent reconnect may have replaced this session.
			encryptErr = m.store.DB.WithContext(ctx).Model(&store.CloudAccount{}).
				Where("id = ? AND credential_encrypted = ?", account.ID, account.CredentialEncrypted).
				Update("credential_encrypted", encrypted).Error
		}
		if encryptErr != nil && m.logger != nil {
			m.logger.Warn("保存离线下载会话失败", "accountId", accountID)
		}
	}
	return result, providerError(err)
}
