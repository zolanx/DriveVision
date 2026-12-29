package cloudprovider

import (
	"context"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"math/rand"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

var pan123Base = "https://yun.123pan.com/b/api"

type pan123Provider struct {
	sessions *sessionStore
}

func newPan123Provider() *pan123Provider {
	return &pan123Provider{sessions: newSessionStore()}
}

func (p *pan123Provider) ID() string { return "pan123" }

func pan123Sign(path string) (string, string) {
	table := "adefghlmyijnopkqrstubcvwsz"
	random := strconv.Itoa(1000000 + rand.Intn(9000000))
	now := time.Now()
	timestamp := strconv.FormatInt(now.Unix(), 10)
	cst := now.UTC().Add(8 * time.Hour)
	nowString := fmt.Sprintf("%04d%02d%02d%02d%02d", cst.Year(), int(cst.Month()), cst.Day(), cst.Hour(), cst.Minute())
	mapped := make([]byte, 0, len(nowString))
	for _, char := range nowString {
		mapped = append(mapped, byte(table[char-'0']))
	}
	timeSign := strconv.FormatUint(uint64(crc32.ChecksumIEEE(mapped)), 10)
	data := strings.Join([]string{timestamp, random, path, "web", "3", timeSign}, "|")
	signature := strings.Join([]string{timestamp, random, strconv.FormatUint(uint64(crc32.ChecksumIEEE([]byte(data))), 10)}, "-")
	return timeSign, signature
}

type pan123Envelope struct {
	Code    json.Number     `json:"code"`
	Message string          `json:"message"`
	Msg     string          `json:"msg"`
	Data    json.RawMessage `json:"data"`
}

func (p *pan123Provider) call(ctx context.Context, client *httpRequest, method, path string, query url.Values, body any, shareRequest bool) (json.RawMessage, error) {
	address := pan123Base + path
	parsed, _ := url.Parse(address)
	if query != nil {
		parsed.RawQuery = query.Encode()
	}
	signKey, signValue := pan123Sign(parsed.Path)
	values := parsed.Query()
	values.Set(signKey, signValue)
	parsed.RawQuery = values.Encode()

	client.headers.Set("platform", "web")
	client.headers.Set("app-version", "3")
	client.headers.Set("Origin", "https://yun.123pan.com")
	client.headers.Set("Referer", "https://yun.123pan.com/")
	client.headers.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")

	var payload pan123Envelope
	status, err := client.json(ctx, method, parsed.String(), body, &payload)
	if err != nil {
		return nil, err
	}
	code, _ := payload.Code.Int64()
	if status == 429 {
		return nil, fail("RATE_LIMITED", "123 接口触发限流，请稍后重试。")
	}
	if code == 401 || code == 20101 || status == 401 {
		return nil, fail("CLOUD_CLIENT_AUTH_EXPIRED", "123 登录已失效，请重新登录。")
	}
	if client.privateResponse && strings.Contains(path, "/offline_download/") {
		if err := offlineResponseError(status, payload.Code.String(), "123"); err != nil {
			return nil, err
		}
		return payload.Data, nil
	}
	if code != 0 {
		message := firstString(payload.Message, payload.Msg)
		if shareRequest {
			return nil, fail("SHARE_INVALID", messageOr(message, "123 分享不可访问。"))
		}
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", messageOr(message, "123 接口返回错误。"))
	}
	return payload.Data, nil
}

func messageOr(message, fallback string) string {
	if strings.TrimSpace(message) == "" {
		return fallback
	}
	return message
}

func (p *pan123Provider) client(credential string) *httpRequest {
	client := newHTTPRequest("", credential)
	client.headers.Set("Content-Type", "application/json;charset=UTF-8")
	client.attempts = 3
	return client
}

type pan123File struct {
	FileID   json.Number `json:"FileId"`
	FileName string      `json:"FileName"`
	Type     json.Number `json:"Type"`
	Size     json.Number `json:"Size"`
	Etag     string      `json:"Etag"`
}

func (p *pan123Provider) listFiles(ctx context.Context, client *httpRequest, parentID string) ([]File, error) {
	output := []File{}
	next := "0"
	for page := 0; page < 100; page++ {
		query := url.Values{
			"driveId": {"0"}, "limit": {"100"}, "next": {next}, "orderBy": {"file_id"},
			"orderDirection": {"desc"}, "parentFileId": {parentID}, "trashed": {"false"}, "Page": {"1"},
		}
		data, err := p.call(ctx, client, http.MethodGet, "/file/list/new", query, nil, false)
		if err != nil {
			return nil, err
		}
		var payload struct {
			InfoList []pan123File `json:"InfoList"`
			Next     json.Number  `json:"Next"`
		}
		_ = json.Unmarshal(data, &payload)
		for _, item := range payload.InfoList {
			fid := item.FileID.String()
			if fid == "" {
				continue
			}
			isDir, _ := item.Type.Int64()
			size, _ := item.Size.Int64()
			output = append(output, File{FID: fid, Name: item.FileName, IsDir: isDir == 1, Size: size, ETag: item.Etag})
		}
		if payload.Next.String() == "" || payload.Next.String() == "0" || payload.Next.String() == "-1" {
			break
		}
		next = payload.Next.String()
	}
	return output, nil
}

func (p *pan123Provider) ListFiles(ctx context.Context, credential, parentID string) ([]File, error) {
	parentID = normalizeRootID(parentID, "0")
	files, err := p.listFiles(ctx, p.client(credential), parentID)
	if err != nil {
		return nil, err
	}
	return withParentID(files, parentID), nil
}

func (p *pan123Provider) MoveFiles(ctx context.Context, credential string, fileIDs []string, targetPath string) error {
	client := p.client(credential)
	targetFolder, err := p.ensureFolder(ctx, client, targetPath)
	if err != nil {
		return err
	}
	fileList := make([]map[string]any, 0, len(fileIDs))
	for _, fileID := range fileIDs {
		parsed, parseErr := strconv.ParseInt(strings.TrimSpace(fileID), 10, 64)
		if parseErr != nil {
			return fail("VALIDATION_ERROR", "123 文件 ID 不合法。")
		}
		fileList = append(fileList, map[string]any{"FileId": parsed})
	}
	if len(fileList) == 0 {
		return nil
	}
	_, err = p.call(ctx, client, http.MethodPost, "/file/mod_pid", nil, map[string]any{
		"fileIdList": fileList, "parentFileId": targetFolder,
	}, false)
	return err
}

func (p *pan123Provider) DeleteFiles(ctx context.Context, credential string, files []File) error {
	fileList := make([]map[string]any, 0, len(files))
	for _, file := range files {
		fileID, err := strconv.ParseInt(strings.TrimSpace(file.FID), 10, 64)
		if err != nil {
			return fail("VALIDATION_ERROR", "123 文件 ID 不合法。")
		}
		fileType := 0
		if file.IsDir {
			fileType = 1
		}
		fileList = append(fileList, map[string]any{
			"FileId": fileID, "FileName": file.Name, "Size": file.Size, "Type": fileType, "Etag": file.ETag,
		})
	}
	if len(fileList) == 0 {
		return nil
	}
	_, err := p.call(ctx, p.client(credential), http.MethodPost, "/file/trash", nil, map[string]any{
		"driveId": 0, "operation": true, "fileTrashInfoList": fileList,
	}, false)
	return err
}

func (p *pan123Provider) RenameFile(ctx context.Context, credential, fileID, newName string) error {
	parsed, err := strconv.ParseInt(strings.TrimSpace(fileID), 10, 64)
	if err != nil || strings.TrimSpace(newName) == "" {
		return fail("VALIDATION_ERROR", "重命名参数不合法。")
	}
	_, err = p.call(ctx, p.client(credential), http.MethodPost, "/file/rename", nil, map[string]any{
		"driveId": 0, "fileId": parsed, "fileName": newName,
	}, false)
	return err
}

func (p *pan123Provider) ensureFolder(ctx context.Context, client *httpRequest, path string) (string, error) {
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
		data, err := p.call(ctx, client, http.MethodPost, "/file/upload_request", nil, map[string]any{
			"driveId": 0, "etag": "", "fileName": segment, "parentFileId": parent, "size": 0, "type": 1,
		}, false)
		if err != nil {
			return "", err
		}
		var payload struct {
			Info struct {
				FileID json.Number `json:"FileId"`
			} `json:"Info"`
			FileID json.Number `json:"FileId"`
		}
		_ = json.Unmarshal(data, &payload)
		created := payload.Info.FileID.String()
		if created == "" {
			created = payload.FileID.String()
		}
		if created == "" {
			return "", fail("CLOUD_CLIENT_UPSTREAM_ERROR", "123 创建目录失败。")
		}
		parent = created
	}
	return parent, nil
}

func (p *pan123Provider) Transfer(ctx context.Context, credential, shareURL, accessCode, targetPath string) (*TransferResult, error) {
	shareID, shareCode, err := parseShare(shareURL, []string{"123pan.com", "123pan.cn", "123684.com", "123865.com", "yun.123pan.com"}, "123")
	if err != nil {
		return nil, err
	}
	if accessCode == "" {
		accessCode = shareCode
	}
	client := p.client(credential)
	query := url.Values{
		"ShareKey": {shareID}, "SharePwd": {accessCode}, "parentFileId": {"0"},
		"Page": {"1"}, "limit": {"100"}, "next": {"0"},
		"orderBy": {"file_name"}, "orderDirection": {"asc"}, "event": {"homeListFile"},
	}
	data, err := p.call(ctx, client, http.MethodGet, "/share/get", query, nil, true)
	if err != nil {
		return nil, err
	}
	var payload struct {
		InfoList []pan123File `json:"InfoList"`
	}
	_ = json.Unmarshal(data, &payload)
	files := make([]File, 0, len(payload.InfoList))
	for _, item := range payload.InfoList {
		fid := item.FileID.String()
		if fid == "" {
			continue
		}
		isDir, _ := item.Type.Int64()
		size, _ := item.Size.Int64()
		files = append(files, File{FID: fid, Name: item.FileName, IsDir: isDir == 1, Size: size, ETag: item.Etag})
	}
	if len(files) == 0 {
		return nil, fail("SHARE_INVALID", "分享中没有可转存的文件。")
	}
	targetFolder, err := p.ensureFolder(ctx, client, targetPath)
	if err != nil {
		return nil, err
	}
	fileList := make([]map[string]any, 0, len(files))
	for _, file := range files {
		fileType := 0
		if file.IsDir {
			fileType = 1
		}
		fileList = append(fileList, map[string]any{
			"file_id": file.FID, "file_name": file.Name, "etag": file.ETag,
			"size": file.Size, "parent_file_id": targetFolder, "drive_id": 0, "type": fileType,
		})
	}
	if _, err := p.call(ctx, client, http.MethodPost, "/file/copy/async", nil, map[string]any{
		"share_key": shareID, "share_pwd": accessCode, "current_level": 1,
		"event": "transfer", "file_list": fileList,
	}, false); err != nil {
		return nil, err
	}
	transferred, err := waitForTransferredTargetFiles(ctx, targetFolder, files, 12, func(ctx context.Context, parentID string) ([]File, error) {
		return p.listFiles(ctx, client, parentID)
	})
	if err != nil {
		return nil, err
	}
	if len(transferred) == 0 {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "123 云盘转存后未找到目标文件。")
	}
	return &TransferResult{Files: transferred, ShareID: shareID}, nil
}

func (p *pan123Provider) Stream(context.Context, string, string) (*StreamSource, error) {
	return nil, fail("CLOUD_CLIENT_NOT_SUPPORTED", "123 暂不支持 STRM 播放。")
}

func (p *pan123Provider) Validate(ctx context.Context, credential string) (*Quota, error) {
	client := p.client(credential)
	if _, err := p.listFiles(ctx, client, "0"); err != nil {
		return nil, err
	}
	data, err := p.call(ctx, client, http.MethodGet, "/user/info", nil, nil, false)
	if err != nil {
		return nil, err
	}
	var payload map[string]any
	_ = json.Unmarshal(data, &payload)
	quota := &Quota{}
	if total, ok := numberValue(firstValue(payload, "SpacePermanent")); ok {
		quota.Total = &total
	}
	if used, ok := numberValue(firstValue(payload, "SpaceUsed")); ok {
		quota.Used = &used
	}
	quota.DisplayName = firstString(payload["Nickname"], payload["nickname"], payload["NickName"])
	quota.ExternalAccountID = firstString(payload["UserId"], payload["userId"], payload["Uid"], payload["uid"])
	return quota, nil
}

func (p *pan123Provider) LoginStart(ctx context.Context, sessionID string) (*LoginStartResult, error) {
	session := p.sessions.create(sessionID)
	client := newHTTPRequest("", "")
	client.headers.Set("Content-Type", "application/json;charset=UTF-8")
	client.headers.Set("platform", "web")
	client.headers.Set("app-version", "3")
	client.headers.Set("Origin", "https://login.123pan.com")
	client.headers.Set("Referer", "https://login.123pan.com/")
	client.headers.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	var payload map[string]any
	if _, err := client.json(ctx, http.MethodGet, "https://login.123pan.com/api/user/qr-code/generate", nil, &payload); err != nil {
		return nil, err
	}
	data := mapValue(payload["data"])
	uniID := stringValue(data["uniID"])
	baseURL := stringValue(data["url"])
	if uniID == "" || baseURL == "" {
		return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "123 未返回登录二维码。")
	}
	session.set("uniID", uniID)
	qrURL := baseURL + "?env=production&uniID=" + url.QueryEscape(uniID) + "&source=123pan&type=login"
	return &LoginStartResult{SessionID: sessionID, URL: qrURL, QRURL: qrURL}, nil
}

func (p *pan123Provider) LoginPoll(ctx context.Context, sessionID string) (*LoginPollResult, error) {
	session := p.sessions.get(sessionID)
	if session == nil || !session.valid() || session.get("uniID") == "" {
		return &LoginPollResult{Status: "expired"}, nil
	}
	client := newHTTPRequest("", "")
	client.headers.Set("Content-Type", "application/json;charset=UTF-8")
	client.headers.Set("platform", "web")
	client.headers.Set("app-version", "3")
	client.headers.Set("Origin", "https://login.123pan.com")
	client.headers.Set("Referer", "https://login.123pan.com/")
	client.headers.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	var payload map[string]any
	if _, err := client.json(ctx, http.MethodGet,
		"https://login.123pan.com/api/user/qr-code/result?uniID="+url.QueryEscape(session.get("uniID")), nil, &payload); err != nil {
		return nil, err
	}
	data := mapValue(payload["data"])
	if token := stringValue(data["token"]); token != "" {
		quota, err := p.Validate(ctx, token)
		if err != nil {
			return nil, err
		}
		p.sessions.remove(sessionID)
		return &LoginPollResult{
			Status: "success", Credential: token, CredentialType: "token",
			DisplayName: quota.DisplayName, ExternalAccountID: quota.ExternalAccountID,
			QuotaTotal: quota.Total, QuotaUsed: quota.Used,
		}, nil
	}
	loginStatus, hasStatus := numberValue(data["loginStatus"])
	if !hasStatus {
		code, _ := numberValue(payload["code"])
		if code != 0 {
			p.sessions.remove(sessionID)
			return &LoginPollResult{Status: "expired"}, nil
		}
		return &LoginPollResult{Status: "pending"}, nil
	}
	switch loginStatus {
	case 0, 3:
		return &LoginPollResult{Status: "pending"}, nil
	case 1:
		return &LoginPollResult{Status: "scanned"}, nil
	default:
		p.sessions.remove(sessionID)
		return &LoginPollResult{Status: "expired"}, nil
	}
}
