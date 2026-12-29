package cloudprovider

import (
	"context"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	guangyaAuthHost = "https://account.guangyapan.com"
	guangyaClientID = "aMe-8VSlkrbQXpUR"
)

var guangyaAPIHost = "https://api.guangyapan.com"

type guangyaProvider struct {
	sessions *sessionStore
}

func newGuangyaProvider() *guangyaProvider {
	return &guangyaProvider{sessions: newSessionStore()}
}

func (p *guangyaProvider) ID() string { return "guangya" }

type guangyaCredential struct {
	AccessToken  string `json:"accessToken"`
	RefreshToken string `json:"refreshToken"`
	DeviceID     string `json:"deviceId"`
}

func parseGuangyaCredential(raw string) *guangyaCredential {
	var credential guangyaCredential
	if err := json.Unmarshal([]byte(raw), &credential); err == nil && credential.AccessToken != "" {
		if credential.DeviceID == "" {
			credential.DeviceID = guangyaDeviceID(credential.AccessToken)
		}
		return &credential
	}
	token := strings.TrimSpace(raw)
	if token == "" {
		return nil
	}
	return &guangyaCredential{AccessToken: token, DeviceID: guangyaDeviceID(token)}
}

func guangyaDeviceID(token string) string {
	source := "drivevision-guangya:" + token
	hash := fnv.New32a()
	_, _ = hash.Write([]byte(source))
	base := fmt.Sprintf("%08x", hash.Sum32())
	return strings.Repeat(base, 4)[:32]
}

func (p *guangyaProvider) api(ctx context.Context, credential *guangyaCredential, path string, body map[string]any) (map[string]any, int, error) {
	client := newHTTPRequest("", credential.AccessToken)
	if strings.HasPrefix(path, guangyaCollection) {
		protectOfflineRequest(client)
	}
	client.headers.Set("Content-Type", "application/json")
	client.headers.Set("dt", "4")
	client.headers.Set("did", credential.DeviceID)
	client.headers.Set("Referer", "https://www.guangyapan.com/")
	client.headers.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	var payload map[string]any
	status, err := client.json(ctx, http.MethodPost, guangyaAPIHost+path, body, &payload)
	if err != nil {
		return nil, status, err
	}
	return payload, status, nil
}

func (p *guangyaProvider) refresh(ctx context.Context, credential *guangyaCredential) (string, error) {
	if credential.RefreshToken == "" {
		return "", fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。")
	}
	client := newHTTPRequest("", "")
	client.headers.Set("Content-Type", "application/json")
	var payload map[string]any
	status, err := client.json(ctx, http.MethodPost, guangyaAuthHost+"/v1/auth/token", map[string]any{
		"client_id": guangyaClientID, "grant_type": "refresh_token", "refresh_token": credential.RefreshToken,
	}, &payload)
	if err != nil {
		return "", err
	}
	accessToken := firstString(payload["access_token"], payload["accessToken"])
	if status < 200 || status >= 300 || accessToken == "" {
		return "", fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。")
	}
	credential.AccessToken = accessToken
	if refresh := firstString(payload["refresh_token"], payload["refreshToken"]); refresh != "" {
		credential.RefreshToken = refresh
	}
	encoded, _ := json.Marshal(credential)
	return string(encoded), nil
}

func (p *guangyaProvider) call(ctx context.Context, credential *guangyaCredential, path string, body map[string]any, shareRequest bool) (map[string]any, string, error) {
	payload, status, err := p.api(ctx, credential, path, body)
	if err != nil {
		return nil, "", err
	}
	code, _ := numberValue(payload["code"])
	if status == 401 || code == 110 || code == 117 || code == 118 {
		updated, refreshErr := p.refresh(ctx, credential)
		if refreshErr != nil {
			return nil, "", refreshErr
		}
		payload, status, err = p.api(ctx, credential, path, body)
		if err != nil {
			return nil, updated, err
		}
		code, _ = numberValue(payload["code"])
		if status == 401 || code == 110 || code == 117 || code == 118 {
			return nil, updated, fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。")
		}
	}
	if status == 429 {
		return nil, "", fail("RATE_LIMITED", "光鸭接口触发限流，请稍后重试。")
	}
	if strings.HasPrefix(path, guangyaCollection) {
		if err := offlineResponseError(status, stringValue(payload["code"]), "光鸭"); err != nil {
			return nil, "", err
		}
		return mapValue(payload["data"]), "", nil
	}
	message := firstString(payload["msg"], payload["message"])
	success := (code == 0) && (message == "" || strings.EqualFold(message, "success"))
	if !success {
		if shareRequest {
			return nil, "", fail("SHARE_INVALID", messageOr(message, "光鸭分享不可访问。"))
		}
		return nil, "", fail("CLOUD_CLIENT_UPSTREAM_ERROR", messageOr(message, "光鸭接口返回错误。"))
	}
	if data := mapValue(payload["data"]); data != nil {
		return data, "", nil
	}
	return payload, "", nil
}

func normalizeGuangyaFile(item map[string]any) File {
	if item == nil {
		return File{}
	}
	fid := stringValue(item["fileId"])
	if fid == "" {
		return File{}
	}
	resType, _ := numberValue(item["resType"])
	return File{FID: fid, Name: stringValue(item["fileName"]), IsDir: resType == 2, Size: int64Value(item["fileSize"])}
}

func (p *guangyaProvider) listFiles(ctx context.Context, credential *guangyaCredential, parentID string) ([]File, error) {
	output := []File{}
	for page := 0; page < 100; page++ {
		data, _, err := p.call(ctx, credential, "/userres/v1/file/get_file_list", map[string]any{
			"parentId": parentID, "page": page, "pageSize": 100, "orderBy": 3, "sortType": 1, "fileTypes": []string{},
		}, false)
		if err != nil {
			return nil, err
		}
		list := sliceValue(data["list"])
		for _, item := range list {
			if file := normalizeGuangyaFile(mapValue(item)); file.FID != "" {
				output = append(output, file)
			}
		}
		if len(list) < 100 {
			break
		}
	}
	return output, nil
}

func (p *guangyaProvider) ListFiles(ctx context.Context, rawCredential, parentID string) ([]File, error) {
	credential := parseGuangyaCredential(rawCredential)
	if credential == nil {
		return nil, fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。")
	}
	parentID = normalizeRootID(parentID, "")
	files, err := p.listFiles(ctx, credential, parentID)
	if err != nil {
		return nil, err
	}
	return withParentID(files, parentID), nil
}

func (p *guangyaProvider) ensureFolder(ctx context.Context, credential *guangyaCredential, path string) (string, error) {
	parent := ""
	for _, segment := range strings.Split(strings.Trim(path, "/"), "/") {
		if segment == "" {
			continue
		}
		files, err := p.listFiles(ctx, credential, parent)
		if err != nil {
			return "", err
		}
		if existing := findFolder(files, segment); existing != nil {
			parent = existing.FID
			continue
		}
		data, _, err := p.call(ctx, credential, "/nd.bizuserres.s/v1/file/create_dir", map[string]any{
			"parentId": parent, "dirName": segment,
		}, false)
		if err != nil {
			return "", err
		}
		created := firstString(data["fileId"], data["id"])
		if created == "" {
			return "", fail("CLOUD_CLIENT_UPSTREAM_ERROR", "光鸭创建目录失败。")
		}
		parent = created
	}
	return parent, nil
}

func (p *guangyaProvider) Transfer(ctx context.Context, rawCredential, shareURL, accessCode, targetPath string) (*TransferResult, error) {
	credential := parseGuangyaCredential(rawCredential)
	if credential == nil {
		return nil, fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。")
	}
	shareID, shareCode, err := parseShare(shareURL, []string{"guangyapan.com"}, "光鸭")
	if err != nil {
		return nil, err
	}
	if accessCode == "" {
		accessCode = shareCode
	}
	tokenData, updated, err := p.call(ctx, credential, "/userres/v1/get_share_access_token", map[string]any{
		"shareId": shareID, "code": accessCode,
	}, true)
	if err != nil {
		return nil, err
	}
	accessToken := firstString(tokenData["accessToken"], tokenData["access_token"])
	if accessToken == "" {
		return nil, fail("SHARE_INVALID", "光鸭分享访问令牌缺失。")
	}
	files := []File{}
	cursor := int64(0)
	for page := 0; page < 50; page++ {
		body := map[string]any{
			"pageSize": 100, "accessToken": accessToken, "orderBy": 0, "sortType": 0, "parentId": "",
		}
		if cursor > 0 {
			body["cursor"] = cursor
		}
		data, next, err := p.call(ctx, credential, "/userres/v1/get_share_page_files_list", body, true)
		if err != nil {
			return nil, err
		}
		updated = next
		list := sliceValue(data["list"])
		for _, item := range list {
			if file := normalizeGuangyaFile(mapValue(item)); file.FID != "" {
				files = append(files, file)
			}
		}
		nextCursor, _ := numberValue(data["cursor"])
		if len(list) == 0 || nextCursor <= 0 || nextCursor == cursor || data["hasMore"] == false {
			break
		}
		cursor = nextCursor
	}
	if len(files) == 0 {
		return nil, fail("SHARE_INVALID", "分享中没有可转存的文件。")
	}
	targetFolder, err := p.ensureFolder(ctx, credential, targetPath)
	if err != nil {
		return nil, err
	}
	fileIDs := make([]string, 0, len(files))
	for _, file := range files {
		fileIDs = append(fileIDs, file.FID)
	}
	taskData, _, err := p.call(ctx, credential, "/userres/v1/restore_share", map[string]any{
		"accessToken": accessToken, "fileIds": fileIDs, "parentId": targetFolder,
	}, true)
	if err != nil {
		return nil, err
	}
	taskID := firstString(taskData["taskId"], taskData["task_id"])
	if taskID != "" {
		if err := p.waitTask(ctx, credential, taskID); err != nil {
			return nil, err
		}
	}
	transferred, err := waitForTransferredTargetFiles(ctx, targetFolder, files, 10, func(ctx context.Context, parentID string) ([]File, error) {
		return p.listFiles(ctx, credential, parentID)
	})
	if err != nil {
		return nil, err
	}
	if len(transferred) == 0 {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "光鸭转存后未找到目标文件。")
	}
	return &TransferResult{Files: transferred, ShareID: shareID, AccessToken: accessToken, UpdatedCredential: updated}, nil
}

func (p *guangyaProvider) waitTask(ctx context.Context, credential *guangyaCredential, taskID string) error {
	for index := 0; index < 60; index++ {
		data, _, err := p.call(ctx, credential, "/userres/v1/get_task_status", map[string]any{"taskId": taskID}, false)
		if err != nil {
			return err
		}
		status, _ := numberValue(data["status"])
		if status == 2 {
			return nil
		}
		if status != 1 {
			return fail("CLOUD_CLIENT_UPSTREAM_ERROR", "光鸭任务执行失败。")
		}
		sleep(ctx, time.Second)
	}
	return fail("CLOUD_CLIENT_UPSTREAM_ERROR", "光鸭任务轮询超时。")
}

func (p *guangyaProvider) waitTaskIfNeeded(ctx context.Context, credential *guangyaCredential, data map[string]any) error {
	taskID := firstString(data["taskId"], data["task_id"])
	if taskID == "" {
		return nil
	}
	return p.waitTask(ctx, credential, taskID)
}

func (p *guangyaProvider) MoveFiles(ctx context.Context, rawCredential string, fileIDs []string, targetPath string) error {
	credential := parseGuangyaCredential(rawCredential)
	if credential == nil {
		return fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。")
	}
	targetFolder, err := p.ensureFolder(ctx, credential, targetPath)
	if err != nil {
		return err
	}
	data, _, err := p.call(ctx, credential, "/userres/v1/file/move_file", map[string]any{
		"fileIds": fileIDs, "parentId": targetFolder,
	}, false)
	if err != nil {
		return err
	}
	return p.waitTaskIfNeeded(ctx, credential, data)
}

func (p *guangyaProvider) CopyFiles(ctx context.Context, rawCredential string, files []File, targetPath string) error {
	credential := parseGuangyaCredential(rawCredential)
	if credential == nil {
		return fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。")
	}
	targetFolder, err := p.ensureFolder(ctx, credential, targetPath)
	if err != nil {
		return err
	}
	fileIDs := make([]string, 0, len(files))
	for _, file := range files {
		if strings.TrimSpace(file.FID) != "" {
			fileIDs = append(fileIDs, file.FID)
		}
	}
	if len(fileIDs) == 0 {
		return nil
	}
	data, _, err := p.call(ctx, credential, "/userres/v1/file/copy_file", map[string]any{
		"fileIds": fileIDs, "parentId": targetFolder,
	}, false)
	if err != nil {
		return err
	}
	return p.waitTaskIfNeeded(ctx, credential, data)
}

func (p *guangyaProvider) DeleteFiles(ctx context.Context, rawCredential string, files []File) error {
	credential := parseGuangyaCredential(rawCredential)
	if credential == nil {
		return fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。")
	}
	fileIDs := make([]string, 0, len(files))
	for _, file := range files {
		if strings.TrimSpace(file.FID) != "" {
			fileIDs = append(fileIDs, file.FID)
		}
	}
	if len(fileIDs) == 0 {
		return nil
	}
	data, _, err := p.call(ctx, credential, "/userres/v1/file/delete_file", map[string]any{"fileIds": fileIDs}, false)
	if err != nil {
		return err
	}
	return p.waitTaskIfNeeded(ctx, credential, data)
}

func (p *guangyaProvider) RenameFile(ctx context.Context, rawCredential, fileID, newName string) error {
	credential := parseGuangyaCredential(rawCredential)
	if credential == nil {
		return fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。")
	}
	if strings.TrimSpace(fileID) == "" || strings.TrimSpace(newName) == "" {
		return fail("VALIDATION_ERROR", "光鸭重命名参数不合法。")
	}
	data, _, err := p.call(ctx, credential, "/userres/v1/file/rename", map[string]any{
		"fileId": fileID, "newName": newName,
	}, false)
	if err != nil {
		return err
	}
	return p.waitTaskIfNeeded(ctx, credential, data)
}

func (p *guangyaProvider) Stream(ctx context.Context, rawCredential, fileID string) (*StreamSource, error) {
	credential := parseGuangyaCredential(rawCredential)
	if credential == nil {
		return nil, fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。")
	}
	data, _, err := p.call(ctx, credential, "/userres/v1/get_res_download_url", map[string]any{"fileId": fileID}, false)
	if err != nil {
		return nil, err
	}
	address := firstString(data["signedURL"], data["signedUrl"], data["downloadUrl"], data["url"])
	if address == "" {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "光鸭未返回播放地址。")
	}
	return &StreamSource{
		URL: address,
		Headers: map[string]string{
			"Referer":    "https://www.guangyapan.com/",
			"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
		},
	}, nil
}

func (p *guangyaProvider) Validate(ctx context.Context, rawCredential string) (*Quota, error) {
	credential := parseGuangyaCredential(rawCredential)
	if credential == nil {
		return nil, fail("CLOUD_CLIENT_AUTH_EXPIRED", "光鸭登录已失效，请重新登录。")
	}
	data, _, err := p.call(ctx, credential, "/assets/v1/get_assets", map[string]any{}, false)
	if err != nil {
		return nil, err
	}
	quota := &Quota{}
	if total, ok := numberValue(firstValue(data, "totalSpaceSize", "totalSpace")); ok {
		quota.Total = &total
	}
	if used, ok := numberValue(firstValue(data, "usedSpaceSize", "usedSpace")); ok {
		quota.Used = &used
	}
	client := newHTTPRequest("", credential.AccessToken)
	client.headers.Set("did", credential.DeviceID)
	client.headers.Set("User-Agent", "Mozilla/5.0")
	var me map[string]any
	if _, err := client.json(ctx, http.MethodGet, guangyaAuthHost+"/v1/user/me", nil, &me); err == nil {
		quota.ExternalAccountID = stringValue(me["sub"])
	}
	return quota, nil
}

func (p *guangyaProvider) LoginStart(ctx context.Context, sessionID string) (*LoginStartResult, error) {
	session := p.sessions.create(sessionID)
	client := newHTTPRequest("", "")
	client.headers.Set("Content-Type", "application/json")
	var payload map[string]any
	status, err := client.json(ctx, http.MethodPost, guangyaAuthHost+"/v1/auth/device/code",
		map[string]any{"client_id": guangyaClientID}, &payload)
	if err != nil {
		return nil, err
	}
	deviceCode := stringValue(payload["device_code"])
	verifyURL := stringValue(payload["verification_url"])
	if status < 200 || status >= 300 || deviceCode == "" || verifyURL == "" {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "光鸭未返回登录二维码。")
	}
	session.set("deviceCode", deviceCode)
	session.set("deviceId", randomHex(16))
	return &LoginStartResult{SessionID: sessionID, URL: verifyURL, QRURL: verifyURL}, nil
}

func (p *guangyaProvider) LoginPoll(ctx context.Context, sessionID string) (*LoginPollResult, error) {
	session := p.sessions.get(sessionID)
	if session == nil || !session.valid() || session.get("deviceCode") == "" {
		return &LoginPollResult{Status: "expired"}, nil
	}
	client := newHTTPRequest("", "")
	client.headers.Set("Content-Type", "application/json")
	var payload map[string]any
	status, err := client.json(ctx, http.MethodPost, guangyaAuthHost+"/v1/auth/token", map[string]any{
		"client_id":   guangyaClientID,
		"grant_type":  "urn:ietf:params:oauth:grant-type:device_code",
		"device_code": session.get("deviceCode"),
	}, &payload)
	if err != nil {
		return nil, err
	}
	if status >= 200 && status < 300 {
		accessToken := firstString(payload["access_token"], payload["accessToken"])
		refreshToken := firstString(payload["refresh_token"], payload["refreshToken"])
		if accessToken == "" || refreshToken == "" {
			return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "光鸭登录未返回完整令牌。")
		}
		credential := &guangyaCredential{AccessToken: accessToken, RefreshToken: refreshToken, DeviceID: session.get("deviceId")}
		encoded, _ := json.Marshal(credential)
		quota, err := p.Validate(ctx, string(encoded))
		if err != nil {
			return nil, err
		}
		p.sessions.remove(sessionID)
		return &LoginPollResult{
			Status: "success", Credential: string(encoded), CredentialType: "token",
			DisplayName: quota.DisplayName, ExternalAccountID: quota.ExternalAccountID,
			QuotaTotal: quota.Total, QuotaUsed: quota.Used,
		}, nil
	}
	code := firstString(payload["error"])
	switch code {
	case "authorization_pending", "slow_down":
		return &LoginPollResult{Status: "pending"}, nil
	case "expired_token", "access_denied":
		p.sessions.remove(sessionID)
		return &LoginPollResult{Status: "expired"}, nil
	}
	return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", messageOr(firstString(payload["error_description"]), "光鸭扫码登录失败。"))
}

var _ = url.Values{}
