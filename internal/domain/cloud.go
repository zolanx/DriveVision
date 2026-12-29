package domain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
)

type CloudClientDefinition struct {
	ID                    string
	Name                  string
	Description           string
	Accent                string
	Mark                  string
	ShareHosts            []string
	LoginMethods          []string
	CredentialTypes       []string
	Capabilities          map[string]bool
	FileCapabilities      map[string]bool
	FileCapabilityReasons map[string]string
	CredentialHint        string
	QRClients             []CloudQRClientView
	CredentialHints       map[string]CloudCredentialHintView
}

func builtinCloudClientDefinitions() []CloudClientDefinition {
	return []CloudClientDefinition{
		{ID: "pan115", Name: "115", Description: "115 网盘客户端，提供扫码登录、分享解析、离线字幕和转存能力。", Accent: "#2f7cf6", Mark: "115", ShareHosts: []string{"115.com", "115cdn.com", "anxia.com"}, LoginMethods: []string{"qr", "cookie"}, CredentialTypes: []string{"cookie"}, Capabilities: map[string]bool{"shareLink": true, "magnet": false, "ed2k": false, "subtitleOffline": true, "strm": false}, FileCapabilities: map[string]bool{"browse": true, "move": true, "copy": true, "delete": true, "rename": true}, CredentialHint: "粘贴 115 的完整 Cookie",
			QRClients: []CloudQRClientView{
				{ID: "alipaymini", Label: "支付宝小程序（推荐）"},
				{ID: "wechatmini", Label: "微信小程序"},
				{ID: "ios", Label: "iOS客户端"},
				{ID: "android", Label: "安卓客户端"},
				{ID: "harmony", Label: "鸿蒙客户端"},
				{ID: "115ipad", Label: "iPad客户端"},
				{ID: "tv", Label: "电视端"},
				{ID: "web", Label: "网页端（不推荐）"},
			},
			CredentialHints: map[string]CloudCredentialHintView{
				"cookie": {Label: "115 Cookie", Placeholder: "粘贴包含 UID、CID、SEID 的完整 Cookie", Help: "扫码登录后会自动保存；手动粘贴时需包含 UID、CID、SEID。"},
			}},
		{ID: "quark", Name: "夸克", Description: "夸克网盘客户端。", Accent: "#5b8cff", Mark: "夸", ShareHosts: []string{"quark.cn"}, LoginMethods: []string{"qr", "cookie"}, CredentialTypes: []string{"cookie"}, Capabilities: map[string]bool{"shareLink": true, "magnet": false, "ed2k": false, "subtitleOffline": false, "strm": true}, FileCapabilities: map[string]bool{"browse": true, "move": true, "copy": true, "delete": true, "rename": true}, CredentialHint: "粘贴 pan.quark.cn 的完整 Cookie"},
		{ID: "uc", Name: "UC", Description: "UC 网盘客户端。", Accent: "#f59e0b", Mark: "UC", ShareHosts: []string{"uc.cn"}, LoginMethods: []string{"qr", "cookie"}, CredentialTypes: []string{"cookie"}, Capabilities: map[string]bool{"shareLink": true, "magnet": false, "ed2k": false, "subtitleOffline": false, "strm": true}, FileCapabilities: map[string]bool{"browse": true, "move": true, "copy": true, "delete": true, "rename": true}, CredentialHint: "粘贴 drive.uc.cn 的完整 Cookie"},
		{ID: "guangya", Name: "光鸭", Description: "光鸭网盘客户端。", Accent: "#8b5cf6", Mark: "光", ShareHosts: []string{"guangyapan.com"}, LoginMethods: []string{"qr", "token"}, CredentialTypes: []string{"token", "cookie"}, Capabilities: map[string]bool{"shareLink": true, "magnet": false, "ed2k": false, "subtitleOffline": false, "strm": true}, FileCapabilities: map[string]bool{"browse": true, "move": true, "copy": true, "delete": true, "rename": true}, CredentialHint: "粘贴访问令牌", CredentialHints: map[string]CloudCredentialHintView{"token": {Label: "Token", Placeholder: "粘贴访问令牌", Help: "可扫码登录，或粘贴该账号的访问令牌，省略 Bearer 前缀。"}}},
		{ID: "tianyi", Name: "天翼", Description: "天翼云盘客户端。", Accent: "#0ea5e9", Mark: "天", ShareHosts: []string{"cloud.189.cn"}, LoginMethods: []string{"cookie"}, CredentialTypes: []string{"cookie"}, Capabilities: map[string]bool{"shareLink": true, "magnet": false, "ed2k": false, "subtitleOffline": false, "strm": false}, FileCapabilities: map[string]bool{"browse": true, "move": true, "copy": true, "delete": true, "rename": true}, CredentialHint: "粘贴天翼云盘的完整 Cookie"},
		{ID: "pan123", Name: "123 云盘", Description: "123 云盘客户端。", Accent: "#10b981", Mark: "123", ShareHosts: []string{"123pan.com", "123684.com"}, LoginMethods: []string{"qr", "token"}, CredentialTypes: []string{"token", "cookie"}, Capabilities: map[string]bool{"shareLink": true, "magnet": false, "ed2k": false, "subtitleOffline": false, "strm": false}, FileCapabilities: map[string]bool{"browse": true, "move": true, "copy": false, "delete": true, "rename": true}, FileCapabilityReasons: map[string]string{"copy": "123 云盘客户端暂不支持文件复制，无法使用迁移。"}, CredentialHint: "粘贴访问令牌", CredentialHints: map[string]CloudCredentialHintView{"token": {Label: "Token", Placeholder: "粘贴访问令牌", Help: "可扫码登录，或粘贴该账号的访问令牌，省略 Bearer 前缀。"}}},
	}
}

func CloudClientDefinitions() []CloudClientDefinition {
	return mergedCloudClientDefinitions(builtinCloudClientDefinitions())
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

func (s *Service) offlineLabels(ctx context.Context, clientID string, available bool) offline.Capabilities {
	if available && s.CloudOffline != nil && s.CloudOfflineCapabilities != nil {
		if caps := s.CloudOfflineCapabilities(ctx, clientID); len(caps.Protocols) > 0 {
			return caps
		}
	}
	return offline.Capabilities{Protocols: []string{}}
}

func (s *Service) ListCloudClients(ctx context.Context) ([]CloudClientView, error) {
	RefreshCloudClientDefinitions(ctx, s.Store)
	rows, err := s.Store.ListPluginInstallations(ctx)
	if err != nil {
		return nil, err
	}
	enabled := map[string]bool{}
	for _, row := range rows {
		enabled[row.PluginID] = row.Enabled && row.Status == "installed"
	}
	var accounts []store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).Where("status <> ?", "disabled").Find(&accounts).Error; err != nil {
		return nil, err
	}
	counts := map[string][3]int{}
	for _, account := range accounts {
		count := counts[account.CloudClientID]
		count[0]++
		if account.Status == "connected" {
			count[1]++
		}
		if account.Status == "expired" {
			count[2]++
		}
		counts[account.CloudClientID] = count
	}
	output := make([]CloudClientView, 0)
	for _, definition := range CloudClientDefinitions() {
		count := counts[definition.ID]
		download := s.offlineLabels(ctx, definition.ID, enabled[definition.ID])
		capabilities := maps.Clone(definition.Capabilities)
		if capabilities == nil {
			capabilities = make(map[string]bool)
		}
		capabilities["ed2k"] = download.Supports("ed2k")
		capabilities["magnet"] = download.Supports("magnet")
		output = append(output, CloudClientView{
			ID: definition.ID, Name: definition.Name, Description: definition.Description,
			Available: true, Enabled: enabled[definition.ID],
			AccountCount: count[0], ConnectedAccountCount: count[1], ExpiredAccountCount: count[2],
			LoginMethods: definition.LoginMethods, CredentialTypes: definition.CredentialTypes,
			OfflineDownload: download, Capabilities: capabilities, Accent: definition.Accent, Mark: definition.Mark,
			ShareHosts: definition.ShareHosts, QRClients: definition.QRClients,
			CredentialHints: definition.CredentialHints,
		})
	}
	return output, nil
}

func (s *Service) ListCloudAccounts(ctx context.Context) ([]CloudAccountView, error) {
	RefreshCloudClientDefinitions(ctx, s.Store)
	var rows []store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).Where("status <> ?", "disabled").Order("id").Find(&rows).Error; err != nil {
		return nil, err
	}
	installations, err := s.Store.ListPluginInstallations(ctx)
	if err != nil {
		return nil, err
	}
	enabled := map[string]bool{}
	for _, row := range installations {
		enabled[row.PluginID] = row.Enabled && row.Status == "installed"
	}
	output := make([]CloudAccountView, 0, len(rows))
	for _, row := range rows {
		output = append(output, s.cloudAccountView(ctx, row, enabled[row.CloudClientID]))
	}
	return output, nil
}

func (s *Service) cloudAccountView(ctx context.Context, row store.CloudAccount, clientEnabled bool) CloudAccountView {
	definition := FindCloudClient(row.CloudClientID)
	view := CloudAccountView{
		ID: row.ID, CloudClientID: row.CloudClientID, DisplayName: row.DisplayName,
		Status: row.Status, CredentialType: row.CredentialType,
		QuotaTotal: row.QuotaTotal, QuotaUsed: row.QuotaUsed,
		CreatedAt: row.CreatedAt.Format(time.RFC3339), ClientEnabled: clientEnabled,
	}
	if definition != nil {
		view.CloudClientName = definition.Name
		view.CloudClientMark = definition.Mark
		view.CloudClientAccent = definition.Accent
		view.ClientAvailable = true
	}
	if row.LastCheckedAt != nil {
		view.LastCheckedAt = row.LastCheckedAt.Format(time.RFC3339)
	}
	if row.ExternalAccountID != nil {
		view.MaskedAccountID = maskAccountID(*row.ExternalAccountID)
	}
	view.EffectiveStatus = effectiveStatus(row, view.ClientAvailable && clientEnabled)
	view.OfflineDownload = s.offlineLabels(ctx, row.CloudClientID, view.EffectiveStatus == "connected")
	view.FileCapabilities = s.CloudFileCapabilities(ctx, row.CloudClientID)
	if !clientEnabled {
		view.FileCapabilities = CloudFileCapabilities{
			BrowseReason: "网盘客户端已禁用。",
			MoveReason:   "网盘客户端已禁用。",
			CopyReason:   "网盘客户端已禁用。",
			DeleteReason: "网盘客户端已禁用。",
			RenameReason: "网盘客户端已禁用。",
		}
	}
	var fileCount int64
	_ = s.Store.DB.WithContext(ctx).Model(&store.CloudFile{}).
		Where("cloud_account_id = ? AND state = ?", row.ID, "present").Count(&fileCount).Error
	view.FileCount = int(fileCount)
	var subscriptionCount int64
	_ = s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).
		Where("status = ? AND target_cloud_account_id = ?", "active", row.ID).Count(&subscriptionCount).Error
	view.ActiveSubscriptionCount = int(subscriptionCount)
	return view
}

func effectiveStatus(row store.CloudAccount, clientAvailable bool) string {
	if row.Status == "expired" {
		return "expired"
	}
	if row.Status == "connected" && clientAvailable {
		return "connected"
	}
	return "unavailable"
}

func maskAccountID(value string) string {
	value = strings.TrimSpace(value)
	if value == "" || strings.HasPrefix(value, "credential:") {
		return ""
	}
	visible := func(part string) string {
		runes := []rune(part)
		if len(runes) <= 2 {
			return strings.Repeat("*", len(runes))
		}
		if len(runes) <= 4 {
			return string(runes[:1]) + "***"
		}
		n := 3
		if len(runes) < 8 {
			n = 2
		}
		return string(runes[:n]) + "****" + string(runes[len(runes)-n:])
	}
	if at := strings.Index(value, "@"); at > 0 {
		return visible(value[:at]) + value[at:]
	}
	return visible(value)
}

func (s *Service) SaveCloudAccount(ctx context.Context, cloudClientID, credential, credentialType, displayName string, reconnectID *int64) (*CloudAccountView, error) {
	RefreshCloudClientDefinitions(ctx, s.Store)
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
	if reconnectID != nil {
		var existing store.CloudAccount
		if err := s.Store.DB.WithContext(ctx).First(&existing, *reconnectID).Error; err != nil {
			return nil, NewError("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "网盘账号不存在。")
		}
		if existing.CloudClientID != cloudClientID {
			return nil, NewError("CLOUD_CLIENT_ACCOUNT_MISMATCH", "所选网盘账号与登录客户端不一致。")
		}
		if existing.Status != "expired" {
			return nil, NewError("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "该网盘账号当前无需重新登录。")
		}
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
			existing.Status = "connected"
			view := s.cloudAccountView(ctx, existing, s.clientEnabled(ctx, existing.CloudClientID))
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
	view := s.cloudAccountView(ctx, row, s.clientEnabled(ctx, row.CloudClientID))
	return &view, nil
}

func (s *Service) DeleteCloudAccount(ctx context.Context, id int64) error {
	var row store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		return NewError("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "账号不存在。")
	}
	var subscriptions int64
	if err := s.Store.DB.WithContext(ctx).Model(&store.Subscription{}).
		Where("target_cloud_account_id = ? AND status = 'active'", id).Count(&subscriptions).Error; err != nil {
		return err
	}
	if subscriptions > 0 {
		return NewError("ACCOUNT_IN_USE", "该账号仍被活跃订阅引用，请先修改订阅目标账号。")
	}
	var files int64
	if err := s.Store.DB.WithContext(ctx).Model(&store.CloudFile{}).
		Where("cloud_account_id = ? AND state = ?", id, "present").Count(&files).Error; err != nil {
		return err
	}
	if files > 0 {
		return s.Store.DB.WithContext(ctx).Model(&row).
			Updates(map[string]any{"status": "disabled", "updated_at": time.Now().UTC()}).Error
	}
	return s.Store.DB.WithContext(ctx).Delete(&row).Error
}

func (s *Service) RefreshCloudAccount(ctx context.Context, id int64) (*CloudAccountView, error) {
	var row store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).First(&row, id).Error; err != nil {
		return nil, NewError("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "账号不存在。")
	}
	now := time.Now().UTC()
	updates := map[string]any{"last_checked_at": now, "updated_at": now}
	if s.CloudValidate != nil {
		result, err := s.CloudValidate(ctx, id)
		if err != nil {
			var appErr *AppError
			if errors.As(err, &appErr) && appErr.Code == "CLOUD_CLIENT_AUTH_EXPIRED" {
				_ = s.Store.DB.WithContext(ctx).Model(&row).
					Updates(map[string]any{"status": "expired", "updated_at": now}).Error
				row.Status = "expired"
			}
			return nil, err
		}
		if value, ok := result["quotaTotal"].(float64); ok {
			total := int64(value)
			row.QuotaTotal = &total
			updates["quota_total"] = total
		}
		if value, ok := result["total"].(float64); ok {
			total := int64(value)
			row.QuotaTotal = &total
			updates["quota_total"] = total
		}
		if value, ok := result["quotaUsed"].(float64); ok {
			used := int64(value)
			row.QuotaUsed = &used
			updates["quota_used"] = used
		}
		if value, ok := result["used"].(float64); ok {
			used := int64(value)
			row.QuotaUsed = &used
			updates["quota_used"] = used
		}
		if text, _ := result["externalAccountId"].(string); strings.TrimSpace(text) != "" {
			row.ExternalAccountID = &text
			updates["external_account_id"] = text
		}
		if row.Status == "connected" {
			updates["status"] = "connected"
		}
	}
	_ = s.Store.DB.WithContext(ctx).Model(&row).Updates(updates).Error
	row.LastCheckedAt = &now
	view := s.cloudAccountView(ctx, row, s.clientEnabled(ctx, row.CloudClientID))
	return &view, nil
}

func (s *Service) SaveCloudAccountLogin(ctx context.Context, cloudClientID, credential, credentialType, displayName string, reconnectID *int64, externalAccountID string, quotaTotal, quotaUsed *int64) (*CloudAccountView, error) {
	externalAccountID = strings.TrimSpace(externalAccountID)
	if reconnectID != nil && externalAccountID != "" {
		var existing store.CloudAccount
		if err := s.Store.DB.WithContext(ctx).First(&existing, *reconnectID).Error; err != nil {
			return nil, NewError("CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE", "网盘账号不存在。")
		}
		if existing.ExternalAccountID != nil &&
			strings.TrimSpace(*existing.ExternalAccountID) != "" &&
			strings.TrimSpace(*existing.ExternalAccountID) != externalAccountID {
			return nil, NewError("CLOUD_CLIENT_ACCOUNT_MISMATCH", "登录账号与目标网盘账号不一致。")
		}
	}
	view, err := s.SaveCloudAccount(ctx, cloudClientID, credential, credentialType, displayName, reconnectID)
	if err != nil {
		return nil, err
	}
	updates := map[string]any{}
	if externalAccountID != "" {
		updates["external_account_id"] = externalAccountID
	}
	if quotaTotal != nil {
		updates["quota_total"] = *quotaTotal
	}
	if quotaUsed != nil {
		updates["quota_used"] = *quotaUsed
	}
	if len(updates) > 0 {
		if err := s.Store.DB.WithContext(ctx).Model(&store.CloudAccount{}).
			Where("id = ?", view.ID).Updates(updates).Error; err != nil {
			return nil, err
		}
		var row store.CloudAccount
		if err := s.Store.DB.WithContext(ctx).First(&row, view.ID).Error; err == nil {
			updated := s.cloudAccountView(ctx, row, s.clientEnabled(ctx, row.CloudClientID))
			return &updated, nil
		}
	}
	return view, nil
}

func (s *Service) clientEnabled(ctx context.Context, cloudClientID string) bool {
	installation, err := s.Store.GetPluginInstallation(ctx, cloudClientID)
	if err != nil {
		return false
	}
	return installation.Enabled && installation.Status == "installed"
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

func (s *Service) DefaultInspectionAccount(ctx context.Context) (store.CloudAccount, bool, error) {
	accounts, err := s.orderedInspectionAccounts(ctx)
	if err != nil {
		return store.CloudAccount{}, false, err
	}
	if len(accounts) == 0 {
		return store.CloudAccount{}, false, nil
	}
	return accounts[0], true, nil
}

func (s *Service) orderedInspectionAccounts(ctx context.Context) ([]store.CloudAccount, error) {
	RefreshCloudClientDefinitions(ctx, s.Store)
	var accounts []store.CloudAccount
	if err := s.Store.DB.WithContext(ctx).Where("status = ?", "connected").Find(&accounts).Error; err != nil {
		return nil, err
	}
	if len(accounts) == 0 {
		return nil, nil
	}

	order := s.GlobalDriveOrder(ctx)
	clientOrder, _ := stringSlice(order["cloudClientOrder"])
	accountOrder, _ := stringSlice(order["accountOrder"])
	clientRanks := make(map[string]int, len(clientOrder))
	for index, id := range clientOrder {
		if _, exists := clientRanks[id]; !exists {
			clientRanks[id] = index
		}
	}
	accountRanks := make(map[string]int, len(accountOrder))
	for index, id := range accountOrder {
		if _, exists := accountRanks[id]; !exists {
			accountRanks[id] = index
		}
	}

	sort.SliceStable(accounts, func(left, right int) bool {
		leftClientRank := cloudClientOrderRank(accounts[left].CloudClientID, clientRanks, len(clientOrder))
		rightClientRank := cloudClientOrderRank(accounts[right].CloudClientID, clientRanks, len(clientOrder))
		if leftClientRank != rightClientRank {
			return leftClientRank < rightClientRank
		}
		leftAccountRank, leftOrdered := accountRanks[strconv.FormatInt(accounts[left].ID, 10)]
		rightAccountRank, rightOrdered := accountRanks[strconv.FormatInt(accounts[right].ID, 10)]
		if leftOrdered != rightOrdered {
			return leftOrdered
		}
		if leftOrdered && leftAccountRank != rightAccountRank {
			return leftAccountRank < rightAccountRank
		}
		return accounts[left].ID < accounts[right].ID
	})

	output := make([]store.CloudAccount, 0, len(accounts))
	for _, account := range accounts {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		resolved, compatible, err := s.AccountCompatible(ctx, account.ID)
		if err == nil && compatible {
			output = append(output, resolved)
		}
	}
	return output, nil
}

func cloudClientOrderRank(clientID string, order map[string]int, orderedCount int) int {
	if rank, exists := order[clientID]; exists {
		return rank
	}
	for index, definition := range CloudClientDefinitions() {
		if definition.ID == clientID {
			return orderedCount + index
		}
	}
	return orderedCount + len(CloudClientDefinitions())
}

func (s *Service) SetCloudClientEnabled(ctx context.Context, pluginID string, enabled bool) error {
	RefreshCloudClientDefinitions(ctx, s.Store)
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
	RefreshCloudClientDefinitions(ctx, s.Store)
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
