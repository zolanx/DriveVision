package cloudprovider

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type quarkConfig struct {
	id         string
	label      string
	baseURL    string
	referer    string
	userAgent  string
	commonQ    string
	shareHosts []string
	qrBase     string
	qrClient   string
	qrExtra    url.Values
	qrURL      func(token string) string
	qrUA       string
	cookieHost string
}

type quarkProvider struct {
	config   quarkConfig
	sessions *sessionStore
}

func newQuarkProvider() *quarkProvider {
	return &quarkProvider{
		config: quarkConfig{
			id:         "quark",
			label:      "夸克",
			baseURL:    "https://drive.quark.cn/1/clouddrive",
			referer:    "https://pan.quark.cn/",
			userAgent:  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.56 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch",
			commonQ:    "pr=ucpro&fr=pc&sys=win32&uc_param_str=",
			shareHosts: []string{"quark.cn"},
			qrBase:     "https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin",
			qrClient:   "386",
			qrExtra:    url.Values{"pr": {"ucpro"}, "fr": {"pc"}, "sys": {"win32"}, "v": {"1.2"}, "uc_param_str": {"utprfr"}},
			qrURL: func(token string) string {
				return "https://su.quark.cn/4_eMHBJ?token=" + url.QueryEscape(token) +
					"&client_id=386&sch=pckk@other_ch&sve=3.24.0&ssb=weblogin&uc_param_str=&uc_biz_str=S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0"
			},
			cookieHost: "https://pan.quark.cn/",
		},
		sessions: newSessionStore(),
	}
}

func newUCProvider() *quarkProvider {
	return &quarkProvider{
		config: quarkConfig{
			id:         "uc",
			label:      "UC",
			baseURL:    "https://pc-api.uc.cn/1/clouddrive",
			referer:    "https://drive.uc.cn/",
			userAgent:  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/2.5.56 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch",
			commonQ:    "pr=UCBrowser&fr=pc&sys=win32&uc_param_str=",
			shareHosts: []string{"uc.cn"},
			qrBase:     "https://api.open.uc.cn/cas/ajax/getTokenForQrcodeLogin",
			qrClient:   "381",
			qrExtra:    url.Values{"v": {"1.2"}},
			qrURL: func(token string) string {
				return "https://su.uc.cn/1_n0ZCv?uc_param_str=" +
					"dsdnfrpfbivesscpgimibtbmnijblauputogpintnwktprchmt" +
					"&token=" + url.QueryEscape(token) + "&client_id=381" +
					"&uc_biz_str=S%3Acustom%7CC%3Atitlebar_fix"
			},
			qrUA:       "Mozilla/5.0 (Linux; Android 8.0.0; SM-G955U Build/R16NW) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Mobile Safari/537.36",
			cookieHost: "https://drive.uc.cn/",
		},
		sessions: newSessionStore(),
	}
}

func (p *quarkProvider) ID() string { return p.config.id }

func (p *quarkProvider) LoginStart(ctx context.Context, sessionID string) (*LoginStartResult, error) {
	session := p.sessions.create(sessionID)
	requestID := randomHex(16)
	query := url.Values{}
	for key, values := range p.config.qrExtra {
		query[key] = values
	}
	query.Set("client_id", p.config.qrClient)
	query.Set("request_id", requestID)
	if p.config.id == "uc" {
		query.Set("__dt", fmt.Sprintf("%d", time.Now().UnixNano()%90000+1000))
		query.Set("__t", fmt.Sprintf("%d", time.Now().UnixMilli()))
	}
	address := p.config.qrBase + "?" + query.Encode()
	client := newHTTPRequest("", "").withJar(session.jar)
	client.headers.Set("Accept", "application/json, text/plain, */*")
	if p.config.qrUA != "" {
		client.headers.Set("User-Agent", p.config.qrUA)
	}
	var payload map[string]any
	status, err := func() (int, error) {
		if p.config.id == "uc" {
			values := url.Values{"client_id": {p.config.qrClient}, "v": {"1.2"}, "request_id": {requestID}}
			client.headers.Set("Content-Type", "application/x-www-form-urlencoded")
			return client.form(ctx, http.MethodPost, address, values, &payload)
		}
		return client.json(ctx, http.MethodGet, address, nil, &payload)
	}()
	if err != nil {
		return nil, err
	}
	token := stringValue(mapValue(mapValue(payload["data"])["members"])["token"])
	if status < 200 || status >= 300 || token == "" {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", p.config.label+"未返回登录 token。")
	}
	session.set("token", token)
	session.set("requestId", requestID)
	qrURL := p.config.qrURL(token)
	return &LoginStartResult{SessionID: sessionID, URL: qrURL, QRURL: qrURL}, nil
}

func (p *quarkProvider) LoginPoll(ctx context.Context, sessionID string) (*LoginPollResult, error) {
	session := p.sessions.get(sessionID)
	if session == nil || !session.valid() || session.get("token") == "" {
		return &LoginPollResult{Status: "expired"}, nil
	}
	query := url.Values{"client_id": {p.config.qrClient}, "v": {"1.2"}, "token": {session.get("token")}}
	if p.config.id == "uc" {
		query.Set("__dt", fmt.Sprintf("%d", time.Now().UnixNano()%90000+1000))
		query.Set("__t", fmt.Sprintf("%d", time.Now().UnixMilli()))
		query.Set("request_id", session.get("requestId"))
	} else {
		query.Set("pr", "ucpro")
		query.Set("fr", "pc")
		query.Set("sys", "win32")
		query.Set("uc_param_str", "utprfr")
	}
	base := "https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken"
	if p.config.id == "uc" {
		base = "https://api.open.uc.cn/cas/ajax/getServiceTicketByQrcodeToken"
	}
	client := newHTTPRequest("", "").withJar(session.jar)
	client.headers.Set("Accept", "application/json, text/plain, */*")
	client.headers.Set("Referer", p.config.referer)
	if p.config.qrUA != "" {
		client.headers.Set("User-Agent", p.config.qrUA)
	}
	var payload map[string]any
	if _, err := client.json(ctx, http.MethodGet, base+"?"+query.Encode(), nil, &payload); err != nil {
		return nil, err
	}
	status, _ := numberValue(payload["status"])
	switch status {
	case 50004001:
		return &LoginPollResult{Status: "pending"}, nil
	case 50004002:
		p.sessions.remove(sessionID)
		return &LoginPollResult{Status: "expired"}, nil
	case 2000000:
	default:
		return &LoginPollResult{Status: "pending"}, nil
	}
	ticket := stringValue(mapValue(mapValue(payload["data"])["members"])["service_ticket"])
	if ticket == "" {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", p.config.label+"登录未返回 service ticket。")
	}
	infoURL := "https://pan.quark.cn/account/info?st=" + url.QueryEscape(ticket)
	if p.config.id == "uc" {
		infoURL = "https://drive.uc.cn/account/info?st=" + url.QueryEscape(ticket)
	}
	infoClient := newHTTPRequest("", "").withJar(session.jar)
	infoClient.headers.Set("Referer", p.config.referer)
	if p.config.qrUA != "" {
		infoClient.headers.Set("User-Agent", p.config.qrUA)
	}
	response, err := infoClient.do(ctx, http.MethodGet, infoURL, nil, "")
	if err != nil {
		return nil, err
	}
	_ = response.Body.Close()
	cookie := cookieHeader(session.jar, p.config.cookieHost)
	if cookie == "" {
		return nil, fail("CLOUD_CLIENT_AUTH_EXPIRED", p.config.label+"未返回有效登录凭据，请重新扫码。")
	}
	quota, err := p.Validate(ctx, cookie)
	if err != nil {
		return nil, err
	}
	p.sessions.remove(sessionID)
	return &LoginPollResult{
		Status: "success", Credential: cookie, CredentialType: "cookie",
		DisplayName: quota.DisplayName, ExternalAccountID: quota.ExternalAccountID,
		QuotaTotal: quota.Total, QuotaUsed: quota.Used,
	}, nil
}

type quarkResponse struct {
	Status  int64
	Code    int64
	Message string
	Data    json.RawMessage
}

func (p *quarkProvider) call(ctx context.Context, client *httpRequest, method, path string, query url.Values, body any) (json.RawMessage, error) {
	address := p.config.baseURL + path
	if query != nil && len(query) > 0 {
		address += "?" + query.Encode()
	}
	var payload map[string]any
	if _, err := client.json(ctx, method, address, body, &payload); err != nil {
		return nil, err
	}
	status, _ := numberValue(payload["status"])
	code, hasCode := numberValue(payload["code"])
	message := firstString(payload["message"], payload["msg"])
	if status != 0 && status != 200 {
		return nil, mapQuarkError(p.config.label, message)
	}
	if hasCode && code != 0 {
		return nil, mapQuarkError(p.config.label, message)
	}
	data, _ := json.Marshal(payload["data"])
	if string(data) == "null" {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", p.config.label+"接口未返回数据。")
	}
	return data, nil
}

func mapQuarkError(label, message string) error {
	lower := strings.ToLower(message)
	switch {
	case strings.Contains(message, "登录") || strings.Contains(lower, "auth") || strings.Contains(lower, "token"):
		return fail("CLOUD_CLIENT_AUTH_EXPIRED", label+"登录已失效，请重新登录。")
	case strings.Contains(message, "空间") || strings.Contains(message, "容量") || strings.Contains(lower, "quota"):
		return fail("QUOTA_EXCEEDED", label+"账号空间不足。")
	case strings.Contains(message, "分享") || strings.Contains(message, "失效") || strings.Contains(message, "提取码"):
		return fail("SHARE_INVALID", "分享链接已失效或不兼容。")
	case strings.Contains(message, "频繁") || strings.Contains(message, "限流") || strings.Contains(lower, "rate"):
		return fail("RATE_LIMITED", label+"接口触发限流，请稍后重试。")
	}
	if message == "" {
		message = label + "接口返回错误。"
	}
	return fail("CLOUD_CLIENT_UPSTREAM_ERROR", message)
}

func (p *quarkProvider) clientFor(credential string) *httpRequest {
	client := newHTTPRequest(credential, "")
	client.headers.Set("Accept", "application/json")
	client.headers.Set("Referer", p.config.referer)
	client.headers.Set("User-Agent", p.config.userAgent)
	client.attempts = 3
	return client
}

func (p *quarkProvider) listFiles(ctx context.Context, client *httpRequest, parentID string) ([]File, error) {
	output := []File{}
	for page := 1; page <= 100; page++ {
		query := url.Values{
			"pr": {"ucpro"}, "fr": {"pc"}, "sys": {"win32"}, "uc_param_str": {""},
			"pdir_fid": {parentID}, "_page": {fmt.Sprintf("%d", page)}, "_size": {"100"},
			"_sort": {"file_type:asc,file_name:asc"}, "_fetch_total": {"1"},
		}
		if p.config.id == "uc" {
			query.Set("pr", "UCBrowser")
		}
		data, err := p.call(ctx, client, http.MethodGet, "/file/sort", query, nil)
		if err != nil {
			return nil, err
		}
		var payload struct {
			List []map[string]any `json:"list"`
		}
		_ = json.Unmarshal(data, &payload)
		for _, item := range payload.List {
			output = append(output, File{
				FID: stringValue(item["fid"]), Name: stringValue(item["file_name"]),
				IsDir: item["dir"] == true, Size: int64Value(item["size"]),
				ETag: stringValue(item["share_fid_token"]),
			})
		}
		if len(payload.List) < 100 {
			break
		}
	}
	return output, nil
}

func (p *quarkProvider) ListFiles(ctx context.Context, credential, parentID string) ([]File, error) {
	parentID = normalizeRootID(parentID, "0")
	files, err := p.listFiles(ctx, p.clientFor(credential), parentID)
	if err != nil {
		return nil, err
	}
	return withParentID(files, parentID), nil
}

func (p *quarkProvider) MoveFiles(ctx context.Context, credential string, fileIDs []string, targetPath string) error {
	client := p.clientFor(credential)
	targetFolder, err := p.ensureFolder(ctx, client, targetPath)
	if err != nil {
		return err
	}
	common := url.Values{"pr": {"ucpro"}, "fr": {"pc"}, "sys": {"win32"}, "uc_param_str": {""}}
	if p.config.id == "uc" {
		common.Set("pr", "UCBrowser")
	}
	ids := make([]string, 0, len(fileIDs))
	for _, fileID := range fileIDs {
		if strings.TrimSpace(fileID) != "" {
			ids = append(ids, fileID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	data, err := p.call(ctx, client, http.MethodPost, "/file/move", common, map[string]any{
		"action_type": 1, "to_pdir_fid": targetFolder, "filelist": ids, "exclude_fids": []string{},
	})
	if err != nil {
		return err
	}
	var task struct {
		TaskID string `json:"task_id"`
	}
	_ = json.Unmarshal(data, &task)
	if task.TaskID != "" {
		return p.waitTask(ctx, client, task.TaskID)
	}
	return nil
}

func (p *quarkProvider) CopyFiles(ctx context.Context, credential string, files []File, targetPath string) error {
	client := p.clientFor(credential)
	targetFolder, err := p.ensureFolder(ctx, client, targetPath)
	if err != nil {
		return err
	}
	common := url.Values{"pr": {"ucpro"}, "fr": {"pc"}, "sys": {"win32"}, "uc_param_str": {""}}
	if p.config.id == "uc" {
		common.Set("pr", "UCBrowser")
	}
	ids := make([]string, 0, len(files))
	for _, file := range files {
		if strings.TrimSpace(file.FID) != "" {
			ids = append(ids, file.FID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	data, err := p.call(ctx, client, http.MethodPost, "/file/copy", common, map[string]any{
		"action_type": 2, "to_pdir_fid": targetFolder, "filelist": ids, "copy_source": 1,
	})
	if err != nil {
		return err
	}
	var task struct {
		TaskID string `json:"task_id"`
	}
	_ = json.Unmarshal(data, &task)
	if task.TaskID != "" {
		return p.waitTask(ctx, client, task.TaskID)
	}
	return nil
}

func (p *quarkProvider) DeleteFiles(ctx context.Context, credential string, files []File) error {
	client := p.clientFor(credential)
	common := url.Values{"pr": {"ucpro"}, "fr": {"pc"}, "sys": {"win32"}, "uc_param_str": {""}}
	if p.config.id == "uc" {
		common.Set("pr", "UCBrowser")
	}
	ids := make([]string, 0, len(files))
	for _, file := range files {
		if strings.TrimSpace(file.FID) != "" {
			ids = append(ids, file.FID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	data, err := p.call(ctx, client, http.MethodPost, "/file/delete", common, map[string]any{
		"action_type": 2, "filelist": ids, "exclude_fids": []string{},
	})
	if err != nil {
		return err
	}
	var task struct {
		TaskID string `json:"task_id"`
	}
	_ = json.Unmarshal(data, &task)
	if task.TaskID != "" {
		return p.waitTask(ctx, client, task.TaskID)
	}
	return nil
}

func (p *quarkProvider) RenameFile(ctx context.Context, credential, fileID, newName string) error {
	if strings.TrimSpace(fileID) == "" || strings.TrimSpace(newName) == "" {
		return fail("VALIDATION_ERROR", "重命名参数不合法。")
	}
	common := url.Values{"pr": {"ucpro"}, "fr": {"pc"}, "sys": {"win32"}, "uc_param_str": {""}}
	if p.config.id == "uc" {
		common.Set("pr", "UCBrowser")
	}
	_, err := p.call(ctx, p.clientFor(credential), http.MethodPost, "/file/rename", common, map[string]any{
		"fid": fileID, "file_name": newName,
	})
	return err
}

func (p *quarkProvider) ensureFolder(ctx context.Context, client *httpRequest, path string) (string, error) {
	parent := "0"
	for _, segment := range strings.Split(strings.Trim(path, "/"), "/") {
		if segment == "" {
			continue
		}
		files, err := p.listFiles(ctx, client, parent)
		if err != nil {
			return "", err
		}
		if existing := findFolder(files, segment); existing != nil {
			parent = existing.FID
			continue
		}
		data, err := p.call(ctx, client, http.MethodPost, "/file", url.Values{
			"pr": {"ucpro"}, "fr": {"pc"}, "sys": {"win32"}, "uc_param_str": {""},
		}, map[string]any{"pdir_fid": parent, "file_name": segment, "dir_path": "", "dir_init_lock": false})
		if err != nil {
			return "", err
		}
		var created struct {
			FID string `json:"fid"`
		}
		_ = json.Unmarshal(data, &created)
		if created.FID == "" {
			return "", fail("CLOUD_CLIENT_UPSTREAM_ERROR", p.config.label+"创建目录失败。")
		}
		parent = created.FID
	}
	return parent, nil
}

func (p *quarkProvider) Transfer(ctx context.Context, credential, shareURL, accessCode, targetPath string) (*TransferResult, error) {
	shareID, shareCode, err := parseShare(shareURL, p.config.shareHosts, p.config.label)
	if err != nil {
		return nil, err
	}
	if accessCode == "" {
		accessCode = shareCode
	}
	client := p.clientFor(credential)
	common := url.Values{"pr": {"ucpro"}, "fr": {"pc"}, "sys": {"win32"}, "uc_param_str": {""}}
	if p.config.id == "uc" {
		common.Set("pr", "UCBrowser")
	}
	tokenData, err := p.call(ctx, client, http.MethodPost, "/share/sharepage/token", common, map[string]any{
		"pwd_id": shareID, "passcode": accessCode, "support_visit_limit_private_share": true,
	})
	if err != nil {
		return nil, err
	}
	var token struct {
		SToken string `json:"stoken"`
	}
	_ = json.Unmarshal(tokenData, &token)
	if token.SToken == "" {
		return nil, fail("SHARE_INVALID", "分享链接无效或提取码错误。")
	}
	detailQuery := url.Values{}
	for key, values := range common {
		detailQuery[key] = values
	}
	detailQuery.Set("pwd_id", shareID)
	detailQuery.Set("stoken", token.SToken)
	detailQuery.Set("pdir_fid", "0")
	detailQuery.Set("force", "0")
	detailQuery.Set("_page", "1")
	detailQuery.Set("_size", "100")
	detailQuery.Set("_fetch_total", "1")
	detailQuery.Set("_sort", "file_type:asc,file_name:asc")
	detailData, err := p.call(ctx, client, http.MethodGet, "/share/sharepage/detail", detailQuery, nil)
	if err != nil {
		return nil, err
	}
	var detail struct {
		Title string           `json:"title"`
		List  []map[string]any `json:"list"`
	}
	_ = json.Unmarshal(detailData, &detail)
	files := make([]File, 0, len(detail.List))
	fidList := make([]string, 0, len(detail.List))
	tokenList := make([]string, 0, len(detail.List))
	for _, item := range detail.List {
		fid := stringValue(item["fid"])
		shareToken := stringValue(item["share_fid_token"])
		if fid == "" || shareToken == "" {
			continue
		}
		files = append(files, File{
			FID: fid, Name: stringValue(item["file_name"]), IsDir: item["dir"] == true,
			Size: int64Value(item["size"]),
		})
		fidList = append(fidList, fid)
		tokenList = append(tokenList, shareToken)
	}
	if len(files) == 0 {
		return nil, fail("SHARE_INVALID", "分享中没有可转存的文件。")
	}
	targetFolder, err := p.ensureFolder(ctx, client, targetPath)
	if err != nil {
		return nil, err
	}
	saveData, err := p.call(ctx, client, http.MethodPost, "/share/sharepage/save", common, map[string]any{
		"fid_list": fidList, "fid_token_list": tokenList, "to_pdir_fid": targetFolder,
		"pwd_id": shareID, "stoken": token.SToken, "pdir_fid": "0", "scene": "link",
	})
	if err != nil {
		return nil, err
	}
	var saved struct {
		TaskID string `json:"task_id"`
	}
	_ = json.Unmarshal(saveData, &saved)
	if saved.TaskID != "" {
		if err := p.waitTask(ctx, client, saved.TaskID); err != nil {
			return nil, err
		}
	}
	transferred, err := p.transferredQuarkFiles(ctx, client, targetFolder, files)
	if err != nil {
		return nil, err
	}
	return &TransferResult{Files: transferred, ShareID: shareID, AccessToken: token.SToken}, nil
}

func (p *quarkProvider) transferredQuarkFiles(ctx context.Context, client *httpRequest, targetFolder string, expected []File) ([]File, error) {
	for attempt := 1; attempt <= 5; attempt++ {
		files, err := p.matchTransferredQuarkFiles(ctx, client, targetFolder, expected)
		if err != nil {
			return nil, err
		}
		if len(files) > 0 {
			return files, nil
		}
		if attempt < 5 {
			sleep(ctx, time.Duration(attempt)*500*time.Millisecond)
		}
	}
	return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", p.config.label+"转存后未找到目标文件。")
}

func (p *quarkProvider) matchTransferredQuarkFiles(ctx context.Context, client *httpRequest, targetFolder string, expected []File) ([]File, error) {
	type fileKey struct {
		name  string
		isDir bool
	}
	entries, err := p.listFiles(ctx, client, targetFolder)
	if err != nil {
		return nil, err
	}
	available := map[fileKey][]File{}
	for _, entry := range entries {
		key := fileKey{name: entry.Name, isDir: entry.IsDir}
		available[key] = append(available[key], entry)
	}
	output := []File{}
	visited := map[string]bool{}
	var walk func(File) error
	walk = func(folder File) error {
		if folder.FID == "" || visited[folder.FID] {
			return nil
		}
		visited[folder.FID] = true
		children, err := p.listFiles(ctx, client, folder.FID)
		if err != nil {
			return err
		}
		for _, child := range children {
			if child.IsDir {
				if err := walk(child); err != nil {
					return err
				}
				continue
			}
			child.ParentID = folder.FID
			output = append(output, child)
		}
		return nil
	}
	for _, want := range expected {
		key := fileKey{name: want.Name, isDir: want.IsDir}
		matches := available[key]
		if len(matches) == 0 {
			continue
		}
		matched := matches[0]
		available[key] = matches[1:]
		if matched.IsDir {
			if err := walk(matched); err != nil {
				return nil, err
			}
			continue
		}
		output = append(output, matched)
	}
	return output, nil
}

func (p *quarkProvider) waitTask(ctx context.Context, client *httpRequest, taskID string) error {
	for retry := 0; retry < 60; retry++ {
		query := url.Values{"task_id": {taskID}, "retry_index": {fmt.Sprintf("%d", retry)}}
		query.Set("pr", "ucpro")
		query.Set("fr", "pc")
		query.Set("sys", "win32")
		query.Set("uc_param_str", "")
		if p.config.id == "uc" {
			query.Set("pr", "UCBrowser")
		}
		data, err := p.call(ctx, client, http.MethodGet, "/task", query, nil)
		if err != nil {
			return err
		}
		var payload struct {
			Status int64 `json:"status"`
		}
		_ = json.Unmarshal(data, &payload)
		if payload.Status == 2 {
			return nil
		}
		if payload.Status == 3 {
			return fail("CLOUD_CLIENT_UPSTREAM_ERROR", p.config.label+"任务执行失败。")
		}
		sleep(ctx, time.Second)
	}
	return fail("CLOUD_CLIENT_UPSTREAM_ERROR", p.config.label+"任务轮询超时。")
}

func (p *quarkProvider) Stream(ctx context.Context, credential, fileID string) (*StreamSource, error) {
	client := p.clientFor(credential)
	common := url.Values{"pr": {"ucpro"}, "fr": {"pc"}, "sys": {"win32"}, "uc_param_str": {""}}
	if p.config.id == "uc" {
		common.Set("pr", "UCBrowser")
	}
	data, err := p.call(ctx, client, http.MethodPost, "/file/download", common, map[string]any{"fids": []string{fileID}})
	if err != nil {
		return nil, err
	}
	var directURL string
	var records []map[string]any
	if err := json.Unmarshal(data, &records); err == nil && len(records) > 0 {
		directURL = firstString(records[0]["download_url"], records[0]["downloadUrl"], records[0]["url"])
	}
	if directURL == "" {
		var record map[string]any
		_ = json.Unmarshal(data, &record)
		if nested := mapValue(record["urls"]); nested != nil {
			directURL = firstString(nested["download_url"], nested["downloadUrl"], nested["url"])
		}
		if directURL == "" {
			directURL = firstString(record["download_url"], record["downloadUrl"], record["url"])
		}
	}
	if directURL == "" {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", p.config.label+"未返回可播放地址。")
	}
	return &StreamSource{
		URL: directURL,
		Headers: map[string]string{
			"Referer": p.config.referer, "User-Agent": p.config.userAgent, "Cookie": credential,
		},
	}, nil
}

func (p *quarkProvider) Validate(ctx context.Context, credential string) (*Quota, error) {
	client := p.clientFor(credential)
	common := url.Values{"pr": {"ucpro"}, "fr": {"pc"}, "sys": {"win32"}, "uc_param_str": {""}}
	if p.config.id == "uc" {
		common.Set("pr", "UCBrowser")
	}
	data, err := p.call(ctx, client, http.MethodGet, "/member", common, nil)
	if err != nil {
		return nil, err
	}
	var payload map[string]any
	_ = json.Unmarshal(data, &payload)
	total, hasTotal := numberValue(firstValue(payload, "total_capacity", "totalCapacity", "capacity"))
	used, hasUsed := numberValue(firstValue(payload, "use_capacity", "useCapacity", "used_capacity", "usedCapacity", "used"))
	quota := &Quota{DisplayName: firstString(payload["nickname"], payload["nick_name"], payload["name"]),
		ExternalAccountID: firstString(payload["member_id"], payload["user_id"], payload["uid"])}
	if hasTotal {
		quota.Total = &total
	}
	if hasUsed {
		quota.Used = &used
	}
	return quota, nil
}

func firstValue(record map[string]any, keys ...string) any {
	for _, key := range keys {
		if value, ok := record[key]; ok && value != nil {
			return value
		}
	}
	return nil
}

func int64Value(value any) int64 {
	parsed, _ := numberValue(value)
	return parsed
}

func parseShare(shareURL string, hosts []string, label string) (string, string, error) {
	parsed, err := url.Parse(strings.TrimSpace(shareURL))
	if err != nil {
		return "", "", fail("SHARE_INVALID", "分享链接格式不正确。")
	}
	hostname := strings.ToLower(parsed.Hostname())
	allowed := false
	for _, host := range hosts {
		if hostname == host || strings.HasSuffix(hostname, "."+host) {
			allowed = true
			break
		}
	}
	if !allowed {
		return "", "", fail("SHARE_INVALID", "不是"+label+"分享链接。")
	}
	segments := strings.Split(strings.Trim(parsed.Path, "/"), "/")
	shareID := ""
	for index, segment := range segments {
		if segment == "s" && index+1 < len(segments) {
			shareID = segments[index+1]
			break
		}
	}
	if shareID == "" {
		return "", "", fail("SHARE_INVALID", label+"分享链接无效。")
	}
	query := parsed.Query()
	code := firstString(query.Get("pwd"), query.Get("code"), query.Get("passcode"))
	return shareID, code, nil
}

func randomHex(size int) string {
	buffer := make([]byte, size)
	if _, err := rand.Read(buffer); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buffer)
}
