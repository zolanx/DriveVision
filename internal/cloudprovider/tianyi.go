package cloudprovider

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const (
	tianyiWebBase      = "https://cloud.189.cn"
	tianyiAPIBase      = "https://api.cloud.189.cn"
	tianyiAuthBase     = "https://open.e.189.cn"
	tianyiAppID        = "8025431004"
	tianyiClientType   = "TELEPC"
	tianyiVersion      = "6.2"
	tianyiChannelID    = "web_cloud.189.cn"
	tianyiRootFolderID = "-11"
	tianyiUserAgent    = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36"
)

type tianyiProvider struct {
	sessions *sessionStore
}

func newTianyiProvider() *tianyiProvider {
	return &tianyiProvider{sessions: newSessionStore()}
}

func (p *tianyiProvider) ID() string { return "tianyi" }

type tianyiCredential struct {
	SessionKey    string `json:"sessionKey"`
	AccessToken   string `json:"accessToken"`
	RefreshToken  string `json:"refreshToken"`
	LoginName     string `json:"loginName"`
	SessionSecret string `json:"sessionSecret"`
}

func parseTianyiCredential(raw string) (*tianyiCredential, bool) {
	var credential tianyiCredential
	if err := json.Unmarshal([]byte(raw), &credential); err == nil && credential.SessionKey != "" {
		return &credential, true
	}
	return nil, false
}

func (p *tianyiProvider) webCall(ctx context.Context, credential *tianyiCredential, method, path string, params url.Values, form url.Values) (map[string]any, error) {
	if credential.SessionKey == "" {
		return nil, fail("CLOUD_CLIENT_AUTH_EXPIRED", "天翼登录已失效，请重新登录。")
	}
	if params == nil {
		params = url.Values{}
	}
	params.Set("noCach", fmt.Sprintf("%d", time.Now().UnixNano()))
	params.Set("sessionKey", credential.SessionKey)
	address := tianyiWebBase + path + "?" + params.Encode()
	client := newHTTPRequest("", "")
	client.headers.Set("User-Agent", tianyiUserAgent)
	client.headers.Set("Accept", "application/json;charset=UTF-8")
	client.headers.Set("Referer", tianyiWebBase+"/web/main/")
	client.attempts = 2
	var payload map[string]any
	var status int
	var err error
	if method == http.MethodPost {
		status, err = client.form(ctx, method, address, form, &payload)
	} else {
		status, err = client.json(ctx, method, address, nil, &payload)
	}
	if err != nil {
		return nil, err
	}
	if status == 429 {
		return nil, fail("RATE_LIMITED", "天翼接口触发限流，请稍后重试。")
	}
	code, _ := numberValue(firstValue(payload, "res_code", "errorCode"))
	message := firstString(payload["res_message"], payload["errorMsg"])
	if code != 0 {
		if strings.Contains(strings.ToLower(message), "session") || code == 500 || strings.Contains(message, "会话") {
			return nil, fail("CLOUD_CLIENT_AUTH_EXPIRED", "天翼登录已失效，请重新登录。")
		}
		if message == "" {
			message = fmt.Sprintf("天翼返回 HTTP %d。", status)
		}
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", message)
	}
	if status < 200 || status >= 300 {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", fmt.Sprintf("天翼返回 HTTP %d。", status))
	}
	return payload, nil
}

func tianyiData(payload map[string]any) map[string]any {
	if data := mapValue(payload["data"]); data != nil {
		return data
	}
	return payload
}

func (p *tianyiProvider) listFiles(ctx context.Context, credential *tianyiCredential, folderID string) ([]File, error) {
	if folderID == "" || folderID == "0" || folderID == "root" {
		folderID = tianyiRootFolderID
	}
	payload, err := p.webCall(ctx, credential, http.MethodGet, "/api/open/file/listFiles.action", url.Values{
		"folderId": {folderID}, "mediaType": {"0"}, "orderBy": {"lastOpTime"}, "descending": {"true"},
		"pageNum": {"1"}, "pageSize": {"1000"}, "iconOption": {"0"},
	}, nil)
	if err != nil {
		return nil, err
	}
	data := tianyiData(payload)
	listing := mapValue(data["fileListAO"])
	if listing == nil {
		listing = data
	}
	output := []File{}
	for _, item := range sliceValue(listing["folderList"]) {
		if file := normalizeTianyiFile(mapValue(item), true); file.FID != "" {
			output = append(output, file)
		}
	}
	for _, item := range sliceValue(listing["fileList"]) {
		if file := normalizeTianyiFile(mapValue(item), false); file.FID != "" {
			output = append(output, file)
		}
	}
	return output, nil
}

func (p *tianyiProvider) ListFiles(ctx context.Context, rawCredential, parentID string) ([]File, error) {
	credential, _, err := p.prepare(ctx, rawCredential)
	if err != nil {
		return nil, err
	}
	parentID = strings.TrimSpace(parentID)
	if parentID == "" || parentID == "0" || parentID == "root" {
		parentID = tianyiRootFolderID
	}
	files, err := p.listFiles(ctx, credential, parentID)
	if err != nil {
		return nil, err
	}
	return withParentID(files, parentID), nil
}

func (p *tianyiProvider) MoveFiles(ctx context.Context, rawCredential string, fileIDs []string, targetPath string) error {
	credential, _, err := p.prepare(ctx, rawCredential)
	if err != nil {
		return err
	}
	targetFolder, err := p.ensureFolder(ctx, credential, targetPath)
	if err != nil {
		return err
	}
	taskInfos := make([]map[string]any, 0, len(fileIDs))
	for _, fileID := range fileIDs {
		if strings.TrimSpace(fileID) == "" {
			continue
		}
		taskInfos = append(taskInfos, map[string]any{
			"fileId": fileID, "fileName": "", "isFolder": 0, "destParentId": targetFolder,
		})
	}
	if len(taskInfos) == 0 {
		return nil
	}
	encoded, _ := json.Marshal(taskInfos)
	created, err := p.webCall(ctx, credential, http.MethodPost, "/api/open/batch/createBatchTask.action", nil, url.Values{
		"type": {"MOVE"}, "taskInfos": {string(encoded)},
	})
	if err != nil {
		return err
	}
	taskID := stringValue(tianyiData(created)["taskId"])
	if taskID == "" {
		return fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼移动任务未返回 taskId。")
	}
	return p.pollTask(ctx, credential, taskID, "MOVE", targetFolder)
}

func (p *tianyiProvider) CopyFiles(ctx context.Context, rawCredential string, files []File, targetPath string) error {
	credential, _, err := p.prepare(ctx, rawCredential)
	if err != nil {
		return err
	}
	targetFolder, err := p.ensureFolder(ctx, credential, targetPath)
	if err != nil {
		return err
	}
	taskInfos := make([]map[string]any, 0, len(files))
	for _, file := range files {
		if strings.TrimSpace(file.FID) == "" {
			continue
		}
		taskInfos = append(taskInfos, map[string]any{
			"fileId": file.FID, "fileName": file.Name, "isFolder": 0,
			"destParentId": targetFolder,
		})
	}
	if len(taskInfos) == 0 {
		return nil
	}
	encoded, _ := json.Marshal(taskInfos)
	created, err := p.webCall(ctx, credential, http.MethodPost, "/api/open/batch/createBatchTask.action", nil, url.Values{
		"type": {"COPY"}, "targetFolderId": {targetFolder}, "taskInfos": {string(encoded)},
	})
	if err != nil {
		return err
	}
	taskID := stringValue(tianyiData(created)["taskId"])
	if taskID == "" {
		return fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼复制任务未返回 taskId。")
	}
	return p.pollTask(ctx, credential, taskID, "COPY", targetFolder)
}

func (p *tianyiProvider) DeleteFiles(ctx context.Context, rawCredential string, files []File) error {
	credential, _, err := p.prepare(ctx, rawCredential)
	if err != nil {
		return err
	}
	taskInfos := make([]map[string]any, 0, len(files))
	for _, file := range files {
		if strings.TrimSpace(file.FID) == "" {
			continue
		}
		taskInfos = append(taskInfos, map[string]any{
			"fileId": file.FID, "fileName": file.Name, "isFolder": 0,
		})
	}
	if len(taskInfos) == 0 {
		return nil
	}
	encoded, _ := json.Marshal(taskInfos)
	created, err := p.webCall(ctx, credential, http.MethodPost, "/api/open/batch/createBatchTask.action", nil, url.Values{
		"type": {"DELETE"}, "targetFolderId": {""}, "taskInfos": {string(encoded)},
	})
	if err != nil {
		return err
	}
	taskID := stringValue(tianyiData(created)["taskId"])
	if taskID == "" {
		return fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼删除任务未返回 taskId。")
	}
	return p.pollTask(ctx, credential, taskID, "DELETE", "")
}

func (p *tianyiProvider) RenameFile(ctx context.Context, rawCredential, fileID, newName string) error {
	if strings.TrimSpace(fileID) == "" || strings.TrimSpace(newName) == "" {
		return fail("VALIDATION_ERROR", "重命名参数不合法。")
	}
	credential, _, err := p.prepare(ctx, rawCredential)
	if err != nil {
		return err
	}
	_, err = p.webCall(ctx, credential, http.MethodPost, "/api/open/file/renameFile.action", nil, url.Values{
		"fileId": {fileID}, "destFileName": {newName},
	})
	return err
}

func normalizeTianyiFile(item map[string]any, isDir bool) File {
	if item == nil {
		return File{}
	}
	fid := firstString(item["id"], item["fileId"])
	name := firstString(item["name"], item["fileName"])
	return File{FID: fid, Name: name, IsDir: isDir, Size: int64Value(item["size"]), MD5: stringValue(item["md5"])}
}

func (p *tianyiProvider) ensureFolder(ctx context.Context, credential *tianyiCredential, path string) (string, error) {
	parent := tianyiRootFolderID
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
		payload, err := p.webCall(ctx, credential, http.MethodPost, "/api/open/file/createFolder.action", nil, url.Values{
			"parentFolderId": {parent}, "folderName": {segment},
		})
		if err != nil {
			return "", err
		}
		data := tianyiData(payload)
		created := firstString(data["id"], data["fileId"])
		if created == "" {
			return "", fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼创建目录失败。")
		}
		parent = created
	}
	return parent, nil
}

func (p *tianyiProvider) Transfer(ctx context.Context, rawCredential, shareURL, accessCode, targetPath string) (*TransferResult, error) {
	credential, updated, err := p.prepare(ctx, rawCredential)
	if err != nil {
		return nil, err
	}
	shareCode, sharePwd, err := parseShare(shareURL, []string{"cloud.189.cn"}, "天翼")
	if err != nil {
		return nil, err
	}
	if accessCode == "" {
		accessCode = sharePwd
	}
	infoPayload, err := p.webCall(ctx, credential, http.MethodGet, "/api/open/share/getShareInfoByCodeV2.action",
		url.Values{"shareCode": {shareCode}}, nil)
	if err != nil {
		return nil, err
	}
	info := tianyiData(infoPayload)
	shareID := stringValue(info["shareId"])
	shareFileID := stringValue(info["fileId"])
	shareMode := stringValue(info["shareMode"])
	if shareMode == "" {
		shareMode = "1"
	}
	if shareID == "" || shareFileID == "" {
		return nil, fail("SHARE_INVALID", "天翼分享链接无效或已失效。")
	}
	listPayload, err := p.webCall(ctx, credential, http.MethodGet, "/api/open/share/listShareDir.action", url.Values{
		"shareId": {shareID}, "fileId": {shareFileID}, "isFolder": {"true"}, "shareMode": {shareMode},
		"accessCode": {accessCode}, "orderBy": {"lastOpTime"}, "descending": {"true"},
		"pageNum": {"1"}, "pageSize": {"1000"}, "iconOption": {"0"},
	}, nil)
	if err != nil {
		return nil, err
	}
	listing := mapValue(tianyiData(listPayload)["fileListAO"])
	files := []File{}
	for _, item := range sliceValue(listing["folderList"]) {
		if file := normalizeTianyiFile(mapValue(item), true); file.FID != "" {
			files = append(files, file)
		}
	}
	for _, item := range sliceValue(listing["fileList"]) {
		if file := normalizeTianyiFile(mapValue(item), false); file.FID != "" {
			files = append(files, file)
		}
	}
	if len(files) == 0 {
		return nil, fail("SHARE_INVALID", "分享中没有可转存的文件。")
	}
	targetFolder, err := p.ensureFolder(ctx, credential, targetPath)
	if err != nil {
		return nil, err
	}
	taskInfos := make([]map[string]any, 0, len(files))
	for _, file := range files {
		entry := map[string]any{"fileId": file.FID, "fileName": file.Name, "isFolder": boolInt(file.IsDir)}
		if file.MD5 != "" {
			entry["md5"] = file.MD5
		}
		taskInfos = append(taskInfos, entry)
	}
	encoded, _ := json.Marshal(taskInfos)
	created, err := p.webCall(ctx, credential, http.MethodPost, "/api/open/batch/createBatchTask.action", nil, url.Values{
		"type": {"SHARE_SAVE"}, "taskInfos": {string(encoded)}, "targetFolderId": {targetFolder}, "shareId": {shareID},
	})
	if err != nil {
		return nil, err
	}
	taskID := stringValue(tianyiData(created)["taskId"])
	if taskID == "" {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼转存任务未返回 taskId。")
	}
	if err := p.pollTask(ctx, credential, taskID, "SHARE_SAVE", targetFolder); err != nil {
		return nil, err
	}
	transferred, err := waitForTransferredTargetFiles(ctx, targetFolder, files, 10, func(ctx context.Context, parentID string) ([]File, error) {
		return p.listFiles(ctx, credential, parentID)
	})
	if err != nil {
		return nil, err
	}
	if len(transferred) == 0 {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼转存后未找到目标文件。")
	}
	return &TransferResult{Files: transferred, ShareID: shareCode, UpdatedCredential: updated}, nil
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func (p *tianyiProvider) pollTask(ctx context.Context, credential *tianyiCredential, taskID, taskType, targetFolder string) error {
	for index := 0; index < 60; index++ {
		payload, err := p.webCall(ctx, credential, http.MethodPost, "/api/open/batch/checkBatchTask.action", nil,
			url.Values{"type": {taskType}, "taskId": {taskID}})
		if err != nil {
			return err
		}
		data := tianyiData(payload)
		status, _ := numberValue(data["taskStatus"])
		if status == 4 {
			failed, _ := numberValue(data["failedCount"])
			if failed > 0 {
				return fail("CLOUD_CLIENT_UPSTREAM_ERROR", fmt.Sprintf("天翼转存有 %d 个文件失败或被拦截。", failed))
			}
			return nil
		}
		if status == 2 && taskType == "SHARE_SAVE" {
			conflict, err := p.webCall(ctx, credential, http.MethodPost, "/api/open/batch/getConflictTaskInfo.action", nil,
				url.Values{"taskId": {taskID}, "type": {taskType}})
			if err != nil {
				return err
			}
			conflictData := tianyiData(conflict)
			infos := []map[string]any{}
			for _, item := range sliceValue(conflictData["taskInfos"]) {
				entry := mapValue(item)
				if entry == nil {
					continue
				}
				entry["dealWay"] = 1
				entry["isConflict"] = 1
				infos = append(infos, entry)
			}
			encoded, _ := json.Marshal(infos)
			folder := stringValue(conflictData["targetFolderId"])
			if folder == "" {
				folder = targetFolder
			}
			if _, err := p.webCall(ctx, credential, http.MethodPost, "/api/open/batch/manageBatchTask.action", nil, url.Values{
				"taskId": {taskID}, "type": {taskType}, "targetFolderId": {folder}, "taskInfos": {string(encoded)},
			}); err != nil {
				return err
			}
		}
		sleep(ctx, 2*time.Second)
	}
	return fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼转存任务轮询超时。")
}

func (p *tianyiProvider) Stream(context.Context, string, string) (*StreamSource, error) {
	return nil, fail("CLOUD_CLIENT_NOT_SUPPORTED", "天翼暂不支持 STRM 播放。")
}

func (p *tianyiProvider) Validate(ctx context.Context, rawCredential string) (*Quota, error) {
	credential, _, err := p.prepare(ctx, rawCredential)
	if err != nil {
		return nil, err
	}
	payload, err := p.webCall(ctx, credential, http.MethodGet, "/api/open/user/getUserInfo.action", nil, nil)
	if err != nil {
		return nil, err
	}
	data := tianyiData(payload)
	quota := &Quota{DisplayName: firstString(data["loginName"], data["nickName"]),
		ExternalAccountID: stringValue(data["loginName"])}
	if total, ok := numberValue(data["capacity"]); ok {
		quota.Total = &total
	}
	if available, ok := numberValue(data["available"]); ok && quota.Total != nil {
		used := *quota.Total - available
		if used < 0 {
			used = 0
		}
		quota.Used = &used
	}
	return quota, nil
}

// prepare converts a plain SSON credential into a session credential.
func (p *tianyiProvider) prepare(ctx context.Context, raw string) (*tianyiCredential, string, error) {
	if credential, ok := parseTianyiCredential(raw); ok {
		return credential, "", nil
	}
	sson := strings.TrimSpace(raw)
	if strings.Contains(strings.ToLower(sson), "sson=") {
		for _, part := range strings.Split(sson, ";") {
			part = strings.TrimSpace(part)
			if strings.HasPrefix(strings.ToUpper(part), "SSON=") {
				sson = strings.TrimSpace(part[5:])
				break
			}
		}
	}
	jar, _ := cookiejar.New(nil)
	client := newHTTPRequest("", "").withJar(jar)
	client.headers.Set("User-Agent", tianyiUserAgent)
	params, err := p.loginParams(ctx, client)
	if err != nil {
		return nil, "", err
	}
	query := url.Values{
		"appId": {tianyiAppID}, "clientType": {"10020"}, "paramId": {params["paramId"]},
		"returnUrl": {"https://m.cloud.189.cn/zhuanti/2020/loginErrorPc/index.html"},
		"timeStamp": {fmt.Sprintf("%d", time.Now().UnixMilli())},
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet,
		tianyiAuthBase+"/api/logbox/oauth2/loginBySsoCooike.do?"+query.Encode(), nil)
	if err != nil {
		return nil, "", err
	}
	request.Header.Set("User-Agent", tianyiUserAgent)
	request.Header.Set("Referer", tianyiAuthBase)
	request.Header.Set("reqid", params["reqId"])
	request.Header.Set("lt", params["lt"])
	request.Header.Set("Cookie", "SSON="+sson)
	response, err := client.client.Do(request)
	if err != nil {
		return nil, "", fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼 SSON 登录失败。")
	}
	defer response.Body.Close()
	redirect := response.Header.Get("Location")
	if redirect == "" {
		return nil, "", fail("CLOUD_CLIENT_AUTH_EXPIRED", "天翼 SSON 已失效，请重新获取。")
	}
	credential, err := p.exchangeSession(ctx, client, redirect)
	if err != nil {
		return nil, "", err
	}
	encoded, _ := json.Marshal(credential)
	return credential, string(encoded), nil
}

func (p *tianyiProvider) exchangeSession(ctx context.Context, client *httpRequest, redirect string) (*tianyiCredential, error) {
	query := url.Values{
		"clientType": {tianyiClientType}, "version": {tianyiVersion}, "channelId": {tianyiChannelID},
		"rand": {fmt.Sprintf("%d", time.Now().UnixMilli())}, "redirectURL": {redirect},
	}
	var payload map[string]any
	status, err := client.json(ctx, http.MethodPost, tianyiAPIBase+"/getSessionForPC.action?"+query.Encode(), nil, &payload)
	if err != nil {
		return nil, err
	}
	sessionKey := stringValue(payload["sessionKey"])
	if status < 200 || status >= 300 || sessionKey == "" {
		return nil, fail("CLOUD_CLIENT_AUTH_EXPIRED", "天翼登录会话交换失败，请重新登录。")
	}
	return &tianyiCredential{
		SessionKey: sessionKey, AccessToken: stringValue(payload["accessToken"]),
		RefreshToken: stringValue(payload["refreshToken"]), LoginName: stringValue(payload["loginName"]),
		SessionSecret: stringValue(payload["sessionSecret"]),
	}, nil
}

func (p *tianyiProvider) loginParams(ctx context.Context, client *httpRequest) (map[string]string, error) {
	query := url.Values{
		"appId": {tianyiAppID}, "clientType": {"10020"},
		"returnURL": {"https://m.cloud.189.cn/zhuanti/2020/loginErrorPc/index.html"},
		"timeStamp": {fmt.Sprintf("%d", time.Now().UnixMilli())},
	}
	response, err := client.do(ctx, http.MethodGet, tianyiWebBase+"/api/portal/unifyLoginForPC.action?"+query.Encode(), nil, "")
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	body := make([]byte, 0)
	buffer := make([]byte, 64<<10)
	for {
		count, readErr := response.Body.Read(buffer)
		body = append(body, buffer[:count]...)
		if readErr != nil {
			break
		}
		if len(body) > 1<<20 {
			break
		}
	}
	text := string(body)
	extract := func(pattern string) string {
		matches := regexp.MustCompile(pattern).FindStringSubmatch(text)
		if len(matches) < 2 {
			return ""
		}
		return matches[1]
	}
	params := map[string]string{
		"lt":      extract(`lt\s*=\s*"(.+?)"`),
		"paramId": extract(`paramId\s*=\s*"(.+?)"`),
		"reqId":   extract(`reqId\s*=\s*"(.+?)"`),
	}
	if params["lt"] == "" || params["paramId"] == "" || params["reqId"] == "" {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼登录页初始化失败。")
	}
	return params, nil
}

func (p *tianyiProvider) LoginStart(ctx context.Context, sessionID string) (*LoginStartResult, error) {
	session := p.sessions.create(sessionID)
	client := newHTTPRequest("", "").withJar(session.jar)
	client.headers.Set("User-Agent", tianyiUserAgent)
	params, err := p.loginParams(ctx, client)
	if err != nil {
		return nil, err
	}
	var payload map[string]any
	status, err := client.form(ctx, http.MethodPost, tianyiAuthBase+"/api/logbox/oauth2/getUUID.do",
		url.Values{"appId": {tianyiAppID}}, &payload)
	if err != nil {
		return nil, err
	}
	uuid := stringValue(payload["uuid"])
	if status < 200 || status >= 300 || uuid == "" {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "天翼未返回登录二维码。")
	}
	session.set("uuid", uuid)
	session.set("encryuuid", stringValue(payload["encryuuid"]))
	session.set("paramId", params["paramId"])
	session.set("reqId", params["reqId"])
	session.set("lt", params["lt"])
	return &LoginStartResult{SessionID: sessionID, URL: uuid, QRURL: uuid}, nil
}

func (p *tianyiProvider) LoginPoll(ctx context.Context, sessionID string) (*LoginPollResult, error) {
	session := p.sessions.get(sessionID)
	if session == nil || !session.valid() || session.get("uuid") == "" {
		return &LoginPollResult{Status: "expired"}, nil
	}
	client := newHTTPRequest("", "").withJar(session.jar)
	client.headers.Set("User-Agent", tianyiUserAgent)
	client.headers.Set("Referer", tianyiAuthBase)
	client.headers.Set("reqid", session.get("reqId"))
	client.headers.Set("lt", session.get("lt"))
	form := url.Values{
		"appId": {tianyiAppID}, "clientType": {"10020"},
		"returnUrl": {"https://m.cloud.189.cn/zhuanti/2020/loginErrorPc/index.html"},
		"paramId":   {session.get("paramId")}, "uuid": {session.get("uuid")},
		"encryuuid": {session.get("encryuuid")}, "date": {time.Now().Format("2006-01-02")},
		"timeStamp": {fmt.Sprintf("%d", time.Now().UnixMilli())},
	}
	var payload map[string]any
	if _, err := client.form(ctx, http.MethodPost, tianyiAuthBase+"/api/logbox/oauth2/qrcodeLoginState.do", form, &payload); err != nil {
		return nil, err
	}
	status, _ := numberValue(payload["status"])
	switch status {
	case 0:
		redirect := firstString(payload["redirectUrl"], payload["toUrl"])
		if redirect == "" {
			return &LoginPollResult{Status: "pending"}, nil
		}
		credential, err := p.exchangeSession(ctx, client, redirect)
		if err != nil {
			return nil, err
		}
		encoded, _ := json.Marshal(credential)
		quota, err := p.Validate(ctx, string(encoded))
		if err != nil {
			return nil, err
		}
		p.sessions.remove(sessionID)
		return &LoginPollResult{
			Status: "success", Credential: string(encoded), CredentialType: "sson",
			DisplayName: quota.DisplayName, ExternalAccountID: quota.ExternalAccountID,
			QuotaTotal: quota.Total, QuotaUsed: quota.Used,
		}, nil
	case -11002:
		return &LoginPollResult{Status: "scanned"}, nil
	case -11001:
		p.sessions.remove(sessionID)
		return &LoginPollResult{Status: "expired"}, nil
	default:
		return &LoginPollResult{Status: "pending"}, nil
	}
}
