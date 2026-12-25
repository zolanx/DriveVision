package cloudprovider

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	pan115UserAgent   = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
	pan115QRUserAgent = "Mozilla/5.0 115Browser/27.0.5.7"
)

var (
	pan115WebBase      = "https://webapi.115.com"
	pan115UserBase     = "https://my.115.com"
	pan115QRCodeBase   = "https://qrcodeapi.115.com"
	pan115PassportBase = "https://passportapi.115.com"
)

type pan115Provider struct {
	sessions *sessionStore
}

func newPan115Provider() *pan115Provider {
	return &pan115Provider{sessions: newSessionStore()}
}

func (p *pan115Provider) ID() string { return "pan115" }

type pan115Envelope struct {
	State   any             `json:"state"`
	Errno   pan115Number    `json:"errno"`
	ErrNo   pan115Number    `json:"errNo"`
	ErrCode pan115Number    `json:"errcode"`
	Code    pan115Number    `json:"code"`
	Error   string          `json:"error"`
	Msg     string          `json:"msg"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
	Count   pan115Number    `json:"count"`
	CID     pan115Number    `json:"cid"`
}

// pan115Number accepts numbers, numeric strings, empty strings and null.
type pan115Number string

func (n *pan115Number) UnmarshalJSON(data []byte) error {
	text := strings.TrimSpace(string(data))
	if text == "" || text == "null" {
		*n = ""
		return nil
	}
	if strings.HasPrefix(text, `"`) {
		var decoded string
		if err := json.Unmarshal(data, &decoded); err != nil {
			return err
		}
		*n = pan115Number(strings.TrimSpace(decoded))
		return nil
	}
	*n = pan115Number(text)
	return nil
}

func (n pan115Number) Int64() (int64, error) {
	return json.Number(strings.TrimSpace(string(n))).Int64()
}

func (n pan115Number) String() string {
	return strings.TrimSpace(string(n))
}

func (p *pan115Provider) request(ctx context.Context, credential, method, address string, query, form url.Values, referer string) (*pan115Envelope, error) {
	if len(query) > 0 {
		address += "?" + query.Encode()
	}
	client := newHTTPRequest(credential, "")
	client.headers.Set("Accept", "application/json, text/plain, */*")
	client.headers.Set("User-Agent", pan115UserAgent)
	if referer != "" {
		client.headers.Set("Referer", referer)
	}
	client.attempts = 2
	var payload pan115Envelope
	var status int
	var err error
	if method == http.MethodPost && form != nil {
		status, err = client.form(ctx, method, address, form, &payload)
	} else {
		status, err = client.json(ctx, method, address, nil, &payload)
	}
	if err != nil {
		return nil, err
	}
	if status == 401 || status == 407 {
		return nil, fail("CLOUD_CLIENT_AUTH_EXPIRED", "115 登录已失效，请重新登录。")
	}
	if status == 403 || status == 405 || status == 429 {
		return nil, fail("RATE_LIMITED", "115 接口触发风控拦截，请稍后重试。")
	}
	if status < 200 || status >= 300 {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", fmt.Sprintf("115 返回 HTTP %d。", status))
	}
	if errno := pan115Code(&payload); errno != 0 {
		return nil, pan115Error(errno, firstString(payload.Error, payload.Msg, payload.Message))
	}
	if payload.State != nil {
		if boolean, ok := payload.State.(bool); ok && !boolean {
			return nil, pan115Error(pan115Code(&payload), firstString(payload.Error, payload.Msg, payload.Message))
		}
	}
	return &payload, nil
}

func pan115Code(payload *pan115Envelope) int64 {
	for _, value := range []pan115Number{payload.Errno, payload.ErrNo, payload.ErrCode, payload.Code} {
		if number, err := value.Int64(); err == nil {
			return number
		}
	}
	return 0
}

func pan115Error(code int64, message string) error {
	switch {
	case code == 99 || code == 911 || code == 990001 || code == 40101004 || code == 40101017 || code == 40101032:
		return fail("CLOUD_CLIENT_AUTH_EXPIRED", "115 登录已失效，请重新登录。")
	case code == 4100008 || code == 4100009 || code == 4100010 || code == 4100026:
		if code == 4100008 {
			return fail("SHARE_INVALID", "分享需要提取码或提取码错误。")
		}
		return fail("SHARE_INVALID", "分享链接已失效或提取码错误。")
	case code == 91005:
		return fail("QUOTA_EXCEEDED", "115 账号空间不足。")
	case code == 4100030 || code == 51012 || code == 590075 || code == 990005 || code == 990009 || code == 990019:
		return fail("RATE_LIMITED", "115 接口繁忙，请稍后重试。")
	}
	if strings.Contains(message, "分享") && (strings.Contains(message, "失效") || strings.Contains(message, "不存在") || strings.Contains(message, "提取码")) {
		return fail("SHARE_INVALID", "分享链接已失效或提取码错误。")
	}
	if strings.Contains(message, "空间") || strings.Contains(message, "容量") {
		return fail("QUOTA_EXCEEDED", "115 账号空间不足。")
	}
	if strings.Contains(message, "频繁") || strings.Contains(message, "限流") || strings.Contains(message, "风控") {
		return fail("RATE_LIMITED", "115 接口繁忙，请稍后重试。")
	}
	if message == "" {
		message = "115 接口返回错误。"
	}
	return fail("CLOUD_CLIENT_UPSTREAM_ERROR", message)
}

func isPan115AlreadyReceived(err error) bool {
	if err == nil {
		return false
	}
	message := err.Error()
	return strings.Contains(message, "无需重复接收") || strings.Contains(message, "已接收")
}

func (p *pan115Provider) listFiles(ctx context.Context, credential, parentID string) ([]File, error) {
	output := []File{}
	offset := 0
	for page := 0; page < 100; page++ {
		query := url.Values{
			"aid": {"1"}, "cid": {parentID}, "offset": {fmt.Sprintf("%d", offset)}, "limit": {"1150"},
			"show_dir": {"1"}, "snap": {"0"}, "natsort": {"0"}, "record_open_time": {"1"},
			"format": {"json"}, "fc_mix": {"0"},
		}
		payload, err := p.request(ctx, credential, http.MethodGet, pan115WebBase+"/files", query, nil, "https://115.com/")
		if err != nil {
			return nil, err
		}
		var items []map[string]any
		_ = json.Unmarshal(payload.Data, &items)
		for _, item := range items {
			output = append(output, normalizePan115File(item))
		}
		offset += len(items)
		count, _ := payload.Count.Int64()
		if len(items) == 0 || (count > 0 && int64(offset) >= count) {
			break
		}
	}
	return output, nil
}

func (p *pan115Provider) ListFiles(ctx context.Context, credential, parentID string) ([]File, error) {
	parentID = normalizeRootID(parentID, "0")
	files, err := p.listFiles(ctx, credential, parentID)
	if err != nil {
		return nil, err
	}
	return withParentID(files, parentID), nil
}

func (p *pan115Provider) MoveFiles(ctx context.Context, credential string, fileIDs []string, targetPath string) error {
	targetFolder, err := p.ensureFolder(ctx, credential, targetPath)
	if err != nil {
		return err
	}
	form := url.Values{"pid": {targetFolder}}
	count := 0
	for _, fileID := range fileIDs {
		fileID = strings.TrimSpace(fileID)
		if fileID == "" {
			continue
		}
		form.Set(fmt.Sprintf("fid[%d]", count), fileID)
		count++
	}
	if count == 0 {
		return nil
	}
	_, err = p.request(ctx, credential, http.MethodPost, pan115WebBase+"/files/move", nil, form, "https://115.com/")
	return err
}

func (p *pan115Provider) CopyFiles(ctx context.Context, credential string, files []File, targetPath string) error {
	targetFolder, err := p.ensureFolder(ctx, credential, targetPath)
	if err != nil {
		return err
	}
	form := url.Values{"pid": {targetFolder}}
	count := 0
	for _, file := range files {
		fileID := strings.TrimSpace(file.FID)
		if fileID == "" {
			continue
		}
		form.Set(fmt.Sprintf("fid[%d]", count), fileID)
		count++
	}
	if count == 0 {
		return nil
	}
	_, err = p.request(ctx, credential, http.MethodPost, pan115WebBase+"/files/copy", nil, form, "https://115.com/")
	return err
}

func (p *pan115Provider) DeleteFiles(ctx context.Context, credential string, files []File) error {
	form := url.Values{}
	count := 0
	for _, file := range files {
		fileID := strings.TrimSpace(file.FID)
		if fileID == "" {
			continue
		}
		form.Set(fmt.Sprintf("fid[%d]", count), fileID)
		count++
	}
	if count == 0 {
		return nil
	}
	_, err := p.request(ctx, credential, http.MethodPost, pan115WebBase+"/rb/delete", nil, form, "https://115.com/")
	return err
}

func (p *pan115Provider) RenameFile(ctx context.Context, credential, fileID, newName string) error {
	if strings.TrimSpace(fileID) == "" || strings.TrimSpace(newName) == "" {
		return fail("VALIDATION_ERROR", "重命名参数不合法。")
	}
	form := url.Values{}
	form.Set("files_new_name["+fileID+"]", newName)
	_, err := p.request(ctx, credential, http.MethodPost, pan115WebBase+"/files/batch_rename", nil, form, "https://115.com/")
	return err
}

func normalizePan115File(item map[string]any) File {
	fid := stringValue(item["fid"])
	isDir := fid == ""
	if isDir {
		fid = stringValue(item["cid"])
	}
	name := firstString(item["n"], item["file_name"])
	if name == "" {
		name = "未命名"
	}
	return File{FID: fid, Name: name, IsDir: isDir, Size: int64Value(firstValue(item, "s", "fs"))}
}

func (p *pan115Provider) ensureFolder(ctx context.Context, credential, path string) (string, error) {
	parent := "0"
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
		payload, err := p.request(ctx, credential, http.MethodPost, pan115WebBase+"/files/add", nil,
			url.Values{"pid": {parent}, "cname": {segment}}, "https://115.com/")
		if err != nil {
			return "", err
		}
		var data map[string]any
		_ = json.Unmarshal(payload.Data, &data)
		created := firstString(data["cid"], stringValue(payload.CID))
		if created == "" {
			return "", fail("CLOUD_CLIENT_UPSTREAM_ERROR", "115 创建目录失败。")
		}
		parent = created
	}
	return parent, nil
}

func (p *pan115Provider) transferredPan115Files(ctx context.Context, credential, targetFolder string, expected []File) ([]File, error) {
	for attempt := 1; attempt <= 5; attempt++ {
		files, err := p.matchTransferredPan115Files(ctx, credential, targetFolder, expected)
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
	return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "115 转存后未找到目标文件。")
}

func (p *pan115Provider) matchTransferredPan115Files(ctx context.Context, credential, targetFolder string, expected []File) ([]File, error) {
	type fileKey struct {
		name  string
		isDir bool
	}
	entries, err := p.listFiles(ctx, credential, targetFolder)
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
		children, err := p.listFiles(ctx, credential, folder.FID)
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

func (p *pan115Provider) Transfer(ctx context.Context, credential, shareURL, accessCode, targetPath string) (*TransferResult, error) {
	shareID, shareCode, err := parseShare(shareURL, []string{"115.com", "115cdn.com", "anxia.com"}, "115")
	if err != nil {
		return nil, err
	}
	if accessCode == "" {
		accessCode = shareCode
	}
	referer := "https://115cdn.com/s/" + shareID
	if accessCode != "" {
		referer += "?pwd=" + url.QueryEscape(accessCode)
	}
	query := url.Values{
		"share_code": {shareID}, "receive_code": {accessCode}, "cid": {"0"},
		"limit": {"1500"}, "offset": {"0"}, "asc": {"0"}, "format": {"json"},
	}
	payload, err := p.request(ctx, credential, http.MethodGet, pan115WebBase+"/share/snap", query, nil, referer)
	if err != nil {
		return nil, err
	}
	var data struct {
		ShareInfo struct {
			ReceiveCode string `json:"receive_code"`
		} `json:"shareinfo"`
		List []map[string]any `json:"list"`
	}
	_ = json.Unmarshal(payload.Data, &data)
	if accessCode == "" {
		accessCode = data.ShareInfo.ReceiveCode
	}
	files := make([]File, 0, len(data.List))
	fileIDs := make([]string, 0, len(data.List))
	for _, item := range data.List {
		fid := firstString(item["fid"], item["cid"])
		if fid == "" {
			continue
		}
		name := firstString(item["n"], item["file_name"])
		if name == "" {
			name = "未命名"
		}
		isDir := int64Value(item["fc"]) == 0
		files = append(files, File{FID: fid, Name: name, IsDir: isDir, Size: int64Value(firstValue(item, "s", "fs"))})
		fileIDs = append(fileIDs, fid)
	}
	if len(files) == 0 {
		return nil, fail("SHARE_INVALID", "分享中没有可转存的文件。")
	}
	targetFolder, err := p.ensureFolder(ctx, credential, targetPath)
	if err != nil {
		return nil, err
	}
	if _, err := p.request(ctx, credential, http.MethodPost, pan115WebBase+"/share/receive", nil, url.Values{
		"share_code": {shareID}, "receive_code": {accessCode},
		"file_id": {strings.Join(fileIDs, ",")}, "cid": {targetFolder}, "is_check": {"0"},
	}, referer); err != nil && !isPan115AlreadyReceived(err) {
		return nil, err
	}
	transferred, err := p.transferredPan115Files(ctx, credential, targetFolder, files)
	if err != nil {
		return nil, err
	}
	return &TransferResult{Files: transferred, ShareID: shareID}, nil
}

func (p *pan115Provider) Stream(context.Context, string, string) (*StreamSource, error) {
	return nil, fail("CLOUD_CLIENT_NOT_SUPPORTED", "115 暂不支持 STRM 播放，请使用夸克或 UC 账号。")
}

func (p *pan115Provider) Validate(ctx context.Context, credential string) (*Quota, error) {
	payload, err := p.request(ctx, credential, http.MethodGet, pan115WebBase+"/files/index_info",
		url.Values{"count_space_nums": {"0"}}, nil, "https://115.com/")
	if err != nil {
		return nil, err
	}
	var info map[string]any
	_ = json.Unmarshal(payload.Data, &info)
	space := mapValue(info["space_info"])
	if space == nil {
		space = info
	}
	quota := &Quota{}
	if total, ok := numberValue(sizeField(space["all_total"])); ok {
		quota.Total = &total
	}
	if used, ok := numberValue(sizeField(space["all_use"])); ok {
		quota.Used = &used
	}
	if quota.Used == nil && quota.Total != nil {
		if remain, ok := numberValue(sizeField(space["all_remain"])); ok {
			used := *quota.Total - remain
			if used < 0 {
				used = 0
			}
			quota.Used = &used
		}
	}
	userPayload, err := p.request(ctx, credential, http.MethodGet, pan115UserBase+"/",
		url.Values{"ct": {"ajax"}, "ac": {"nav"}}, nil, "https://115.com/")
	if err == nil {
		var user map[string]any
		_ = json.Unmarshal(userPayload.Data, &user)
		quota.DisplayName = firstString(user["user_name"], user["nick_name"], user["uname"])
		quota.ExternalAccountID = firstString(user["user_id"], user["uid"])
	}
	return quota, nil
}

func sizeField(value any) any {
	if record := mapValue(value); record != nil {
		return record["size"]
	}
	return value
}

func (p *pan115Provider) LoginStart(ctx context.Context, sessionID string) (*LoginStartResult, error) {
	return p.LoginStartWithClient(ctx, sessionID, "alipaymini")
}

func (p *pan115Provider) LoginStartWithClient(ctx context.Context, sessionID, requestedClient string) (*LoginStartResult, error) {
	session := p.sessions.create(sessionID)
	client := newHTTPRequest("", "")
	client.headers.Set("Accept", "application/json, text/plain, */*")
	client.headers.Set("Referer", "https://115.com/")
	client.headers.Set("User-Agent", pan115QRUserAgent)
	var payload map[string]any
	status, err := client.json(ctx, http.MethodGet, pan115QRCodeBase+"/api/1.0/web/1.0/token/", nil, &payload)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "115 登录二维码获取失败。")
	}
	data := mapValue(payload["data"])
	if data == nil {
		data = payload
	}
	uid := stringValue(data["uid"])
	timestamp := stringValue(data["time"])
	sign := stringValue(data["sign"])
	if uid == "" || timestamp == "" || sign == "" {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "115 未返回完整的二维码参数。")
	}
	session.set("uid", uid)
	session.set("time", timestamp)
	session.set("sign", sign)
	qrClient := normalizePan115QRClient(requestedClient)
	session.set("client", qrClient)
	qrURL := "https://115.com/scan/dg-" + url.QueryEscape(uid)
	return &LoginStartResult{SessionID: sessionID, URL: qrURL, QRURL: qrURL, Client: qrClient}, nil
}

func normalizePan115QRClient(value string) string {
	switch strings.TrimSpace(value) {
	case "alipaymini", "wechatmini", "ios", "android", "harmony", "115ipad", "tv", "web":
		return strings.TrimSpace(value)
	default:
		return "alipaymini"
	}
}

func (p *pan115Provider) LoginPoll(ctx context.Context, sessionID string) (*LoginPollResult, error) {
	session := p.sessions.get(sessionID)
	if session == nil || !session.valid() || session.get("uid") == "" {
		return &LoginPollResult{Status: "expired"}, nil
	}
	query := url.Values{
		"uid": {session.get("uid")}, "time": {session.get("time")},
		"sign": {session.get("sign")}, "_": {fmt.Sprintf("%d", time.Now().Unix())},
	}
	client := newHTTPRequest("", "")
	client.client.Timeout = 45 * time.Second
	client.headers.Set("Accept", "application/json, text/plain, */*")
	client.headers.Set("Referer", "https://115.com/")
	client.headers.Set("User-Agent", pan115QRUserAgent)
	var payload map[string]any
	if _, err := client.json(ctx, http.MethodGet, pan115QRCodeBase+"/get/status/?"+query.Encode(), nil, &payload); err != nil {
		return nil, err
	}
	data := mapValue(payload["data"])
	if data == nil {
		data = payload
	}
	status, hasStatus := numberValue(data["status"])
	if !hasStatus {
		if state, ok := numberValue(payload["state"]); ok && state == 0 {
			p.sessions.remove(sessionID)
			return &LoginPollResult{Status: "expired"}, nil
		}
		return &LoginPollResult{Status: "pending"}, nil
	}
	switch status {
	case 0:
		return &LoginPollResult{Status: "pending"}, nil
	case 1:
		return &LoginPollResult{Status: "scanned"}, nil
	case 2:
		credential, err := p.exchangeLogin(ctx, sessionID)
		if err != nil {
			return nil, err
		}
		quota, err := p.Validate(ctx, credential)
		if err != nil {
			return nil, err
		}
		p.sessions.remove(sessionID)
		return &LoginPollResult{
			Status: "success", Credential: credential, CredentialType: "cookie",
			DisplayName: quota.DisplayName, ExternalAccountID: quota.ExternalAccountID,
			QuotaTotal: quota.Total, QuotaUsed: quota.Used,
		}, nil
	default:
		p.sessions.remove(sessionID)
		return &LoginPollResult{Status: "expired"}, nil
	}
}

func (p *pan115Provider) exchangeLogin(ctx context.Context, sessionID string) (string, error) {
	session := p.sessions.get(sessionID)
	if session == nil {
		return "", fail("CLOUD_CLIENT_AUTH_EXPIRED", "115 登录会话已失效，请重新扫码。")
	}
	clientName := session.get("client")
	if clientName == "" {
		clientName = "alipaymini"
	}
	userAgent := pan115QRUserAgent
	if clientName == "ios" {
		userAgent = "UPhone/1.0.0"
	}
	client := newHTTPRequest("", "")
	client.headers.Set("Accept", "application/json, text/plain, */*")
	client.headers.Set("Referer", "https://115.com/")
	client.headers.Set("User-Agent", userAgent)
	var payload map[string]any
	status, err := client.form(ctx, http.MethodPost,
		pan115PassportBase+"/app/1.0/"+url.PathEscape(clientName)+"/1.0/login/qrcode",
		url.Values{"account": {session.get("uid")}, "app": {clientName}}, &payload)
	if err != nil {
		return "", err
	}
	if status < 200 || status >= 300 {
		return "", fail("CLOUD_CLIENT_UPSTREAM_ERROR", fmt.Sprintf("115 登录服务返回 HTTP %d。", status))
	}
	data := mapValue(payload["data"])
	if data == nil {
		data = payload
	}
	rawCookie := data["cookie"]
	if rawCookie == nil {
		rawCookie = data["cookies"]
	}
	cookie := normalizePan115Cookie(rawCookie, session.get("uid"))
	if cookie == "" {
		message := firstString(payload["error"], payload["message"], payload["msg"])
		if message == "" {
			message = "115 未返回有效登录凭据，请重新扫码。"
		}
		return "", fail("CLOUD_CLIENT_AUTH_EXPIRED", message)
	}
	return cookie, nil
}

func normalizePan115Cookie(value any, uid string) string {
	cookies := map[string]string{}
	if text, ok := value.(string); ok {
		for _, item := range strings.Split(text, ";") {
			index := strings.Index(item, "=")
			if index <= 0 {
				continue
			}
			cookies[strings.TrimSpace(item[:index])] = strings.TrimSpace(item[index+1:])
		}
	} else if record := mapValue(value); record != nil {
		for key, item := range record {
			if text := stringValue(item); text != "" {
				cookies[strings.TrimSpace(key)] = text
			}
		}
	}
	has := func(name string) bool {
		for key := range cookies {
			if strings.EqualFold(key, name) {
				return true
			}
		}
		return false
	}
	if !has("UID") {
		cookies["UID"] = uid
	}
	if !has("CID") || !has("SEID") {
		return ""
	}
	cookies["uid"] = uid
	parts := make([]string, 0, len(cookies))
	for key, item := range cookies {
		parts = append(parts, key+"="+item)
	}
	return strings.Join(parts, "; ")
}

var _ = time.Second
