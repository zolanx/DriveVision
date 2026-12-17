package domain

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

type CloudClientDefinition struct {
	ID              string
	Name            string
	Description     string
	Accent          string
	Mark            string
	ShareHosts      []string
	LoginMethods    []string
	CredentialTypes []string
	Capabilities    map[string]bool
	CredentialHint  string
}

func CloudClientDefinitions() []CloudClientDefinition {
	return []CloudClientDefinition{
		{ID: "pan115", Name: "115", Description: "115 网盘客户端，提供扫码登录、分享解析、离线字幕、磁力和转存能力。", Accent: "#2f7cf6", Mark: "115", ShareHosts: []string{"115.com", "115cdn.com", "anxia.com"}, LoginMethods: []string{"qr", "cookie"}, CredentialTypes: []string{"cookie"}, Capabilities: map[string]bool{"shareLink": true, "magnet": true, "ed2k": true, "subtitleOffline": true, "strm": true}, CredentialHint: "粘贴 115 的完整 Cookie"},
		{ID: "quark", Name: "夸克", Description: "夸克网盘客户端。", Accent: "#5b8cff", Mark: "夸", ShareHosts: []string{"quark.cn"}, LoginMethods: []string{"qr", "cookie"}, CredentialTypes: []string{"cookie"}, Capabilities: map[string]bool{"shareLink": true, "magnet": false, "ed2k": false, "subtitleOffline": false, "strm": true}, CredentialHint: "粘贴 pan.quark.cn 的完整 Cookie"},
		{ID: "uc", Name: "UC", Description: "UC 网盘客户端。", Accent: "#f59e0b", Mark: "UC", ShareHosts: []string{"uc.cn"}, LoginMethods: []string{"qr", "cookie"}, CredentialTypes: []string{"cookie"}, Capabilities: map[string]bool{"shareLink": true, "magnet": false, "ed2k": false, "subtitleOffline": false, "strm": true}, CredentialHint: "粘贴 drive.uc.cn 的完整 Cookie"},
		{ID: "guangya", Name: "光雅", Description: "光雅网盘客户端。", Accent: "#8b5cf6", Mark: "光", ShareHosts: []string{"guangyapan.com"}, LoginMethods: []string{"cookie"}, CredentialTypes: []string{"cookie"}, Capabilities: map[string]bool{"shareLink": true, "magnet": false, "ed2k": false, "subtitleOffline": false, "strm": true}, CredentialHint: "粘贴光雅网盘的完整 Cookie"},
		{ID: "tianyi", Name: "天翼", Description: "天翼云盘客户端。", Accent: "#0ea5e9", Mark: "天", ShareHosts: []string{"cloud.189.cn"}, LoginMethods: []string{"cookie"}, CredentialTypes: []string{"cookie"}, Capabilities: map[string]bool{"shareLink": true, "magnet": false, "ed2k": false, "subtitleOffline": false, "strm": true}, CredentialHint: "粘贴天翼云盘的完整 Cookie"},
		{ID: "pan123", Name: "123 云盘", Description: "123 云盘客户端。", Accent: "#10b981", Mark: "123", ShareHosts: []string{"123pan.com", "123684.com"}, LoginMethods: []string{"cookie"}, CredentialTypes: []string{"cookie"}, Capabilities: map[string]bool{"shareLink": true, "magnet": false, "ed2k": false, "subtitleOffline": false, "strm": true}, CredentialHint: "粘贴 123 云盘的完整 Cookie"},
	}
}

func FindCloudClient(id string) *CloudClientDefinition {
	for _, item := range CloudClientDefinitions() {
		if item.ID == id {
			copy := item
			return &copy
		}
	}
	return nil
}

func (s *Service) ListCloudClients(ctx context.Context) ([]CloudClientView, error) {
	rows, err := s.Store.ListPluginInstallations(ctx)
	if err != nil {
		return nil, err
	}
	enabled := map[string]bool{}
	for _, row := range rows {
		enabled[row.PluginID] = row.Enabled && row.Status == "installed"
	}
	output := make([]CloudClientView, 0)
	for _, definition := range CloudClientDefinitions() {
		output = append(output, CloudClientView{
			ID: definition.ID, Name: definition.Name, Description: definition.Description,
			Available: enabled[definition.ID], Enabled: enabled[definition.ID],
			LoginMethods: definition.LoginMethods, CredentialTypes: definition.CredentialTypes,
			Capabilities: definition.Capabilities, Accent: definition.Accent, Mark: definition.Mark,
			ShareHosts: definition.ShareHosts,
		})
	}
	return output, nil
}

func (s *Service) ListCloudAccounts(ctx context.Context) ([]CloudAccountView, error) {
	var rows []store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).Where("status <> ?", "disabled").Order("id").Find(&rows).Error; err != nil {
		return nil, err
	}
	output := make([]CloudAccountView, 0, len(rows))
	for _, row := range rows {
		output = append(output, cloudAccountView(row))
	}
	return output, nil
}

func cloudAccountView(row store.CloudAccount) CloudAccountView {
	return CloudAccountView{
		ID: row.ID, CloudClientID: row.CloudClientID, DisplayName: row.DisplayName,
		Status: row.Status, QuotaTotal: row.QuotaTotal, QuotaUsed: row.QuotaUsed,
		CreatedAt: row.CreatedAt.Format(time.RFC3339),
	}
}

func (s *Service) SaveCloudAccount(ctx context.Context, cloudClientID, credential, credentialType, displayName string, reconnectID *int64) (*CloudAccountView, error) {
	definition := FindCloudClient(cloudClientID)
	if definition == nil {
		return nil, NewError("VALIDATION_ERROR", "不支持的网盘客户端。")
	}
	credential = strings.TrimSpace(credential)
	if credential == "" {
		return nil, NewError("VALIDATION_ERROR", "请填写凭据。")
	}
	if credentialType == "" {
		credentialType = "cookie"
	}
	if credentialType != "cookie" && credentialType != "token" && credentialType != "sson" {
		return nil, NewError("VALIDATION_ERROR", "凭据类型不合法。")
	}
	encrypted, err := s.Encrypt(credential)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	if reconnectID != nil {
		var existing store.CloudAccount
		if err := s.Store.DB.WithContext(ctx).First(&existing, *reconnectID).Error; err == nil {
			if existing.CloudClientID != cloudClientID {
				return nil, NewError("CLOUD_CLIENT_ACCOUNT_MISMATCH", "账号与网盘客户端不匹配。")
			}
			updates := map[string]any{
				"credential_encrypted": encrypted, "credential_type": credentialType,
				"status": "connected", "updated_at": now,
			}
			if strings.TrimSpace(displayName) != "" {
				updates["display_name"] = strings.TrimSpace(displayName)
			}
			if err := s.Store.DB.WithContext(ctx).Model(&existing).Updates(updates).Error; err != nil {
				return nil, err
			}
			view := cloudAccountView(existing)
			view.Status = "connected"
			return &view, nil
		}
	}
	name := strings.TrimSpace(displayName)
	if name == "" {
		name = definition.Name + "账号"
	}
	row := store.CloudAccount{
		CloudClientID: cloudClientID, DisplayName: name, CredentialType: credentialType,
		CredentialEncrypted: encrypted, Status: "connected", CreatedAt: now, UpdatedAt: now,
	}
	if err := s.Store.DB.WithContext(ctx).Create(&row).Error; err != nil {
		return nil, err
	}
	view := cloudAccountView(row)
	return &view, nil
}

func (s *Service) DeleteCloudAccount(ctx context.Context, id int64) error {
	var row store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		return NewError("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "账号不存在。")
	}
	var count int64
	if err := s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).
		Where("target_cloud_account_id = ? AND status = 'active'", id).Count(&count).Error; err != nil {
		return err
	}
	if count > 0 {
		return NewError("ACCOUNT_IN_USE", "该账号仍被活跃订阅使用。")
	}
	return s.Store.DB.WithContext(ctx).Delete(&row).Error
}

func (s *Service) RefreshCloudAccount(ctx context.Context, id int64) (*CloudAccountView, error) {
	var row store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		return nil, NewError("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "账号不存在。")
	}
	now := time.Now().UTC()
	_ = s.Store.DB.WithContext(ctx).Model(&row).Updates(map[string]any{"last_checked_at": now, "updated_at": now}).Error
	view := cloudAccountView(row)
	return &view, nil
}

func (s *Service) CloudAccountCredential(ctx context.Context, id int64) (store.CloudAccount, string, error) {
	var row store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		return row, "", err
	}
	plain, err := s.Decrypt(row.CredentialEncrypted)
	if err != nil {
		return row, "", err
	}
	return row, plain, nil
}

func (s *Service) SaveGlobalDriveOrder(ctx context.Context, cloudClientOrder, accountOrder []string) (map[string]any, error) {
	value := map[string]any{"cloudClientOrder": cloudClientOrder, "accountOrder": accountOrder}
	if err := s.Store.PutSettingValue(ctx, "driveOrder", value); err != nil {
		return nil, err
	}
	return value, nil
}

func (s *Service) GlobalDriveOrder(ctx context.Context) map[string]any {
	raw, err := s.Store.GetSetting(ctx, "driveOrder")
	if err != nil {
		return map[string]any{"cloudClientOrder": []string{}, "accountOrder": []string{}}
	}
	var value map[string]any
	if err := json.Unmarshal([]byte(raw), &value); err != nil {
		return map[string]any{"cloudClientOrder": []string{}, "accountOrder": []string{}}
	}
	return value
}

func (s *Service) SetCloudClientEnabled(ctx context.Context, pluginID string, enabled bool) error {
	if FindCloudClient(pluginID) == nil {
		return NewError("CLOUD_CLIENT_NOT_SUPPORTED", "不支持的网盘客户端。")
	}
	row, err := s.Store.GetPluginInstallation(ctx, pluginID)
	if err != nil {
		return NewError("PLUGIN_NOT_INSTALLED", "插件尚未安装。")
	}
	return s.Store.SetPluginEnabled(ctx, row.PluginID, enabled)
}

func (s *Service) AccountCompatible(ctx context.Context, accountID int64) (store.CloudAccount, bool, error) {
	var account store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).First(&account, accountID).Error; err != nil {
		return account, false, NewError("NO_COMPATIBLE_CLOUD_ACCOUNT", "指定的网盘账号不可用。")
	}
	if account.Status != "connected" {
		return account, false, NewError("NO_COMPATIBLE_CLOUD_ACCOUNT", "指定的网盘账号不可用。")
	}
	installation, err := s.Store.GetPluginInstallation(ctx, account.CloudClientID)
	if err != nil || !installation.Enabled {
		return account, false, NewError("NO_COMPATIBLE_CLOUD_ACCOUNT", "指定的网盘账号不可用。")
	}
	if FindCloudClient(account.CloudClientID) == nil {
		return account, false, NewError("NO_COMPATIBLE_CLOUD_ACCOUNT", "指定的网盘账号不可用。")
	}
	return account, true, nil
}

func (s *Service) CloudAccountName(ctx context.Context, id int64) string {
	var account store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).First(&account, id).Error; err != nil {
		return fmt.Sprintf("账号 #%d", id)
	}
	return account.DisplayName
}
