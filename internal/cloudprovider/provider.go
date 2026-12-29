package cloudprovider

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Error is a stable provider error surfaced to the REST layer.
type Error struct {
	Code    string
	Message string
}

func (e *Error) Error() string { return e.Message }

func fail(code, message string) error { return &Error{Code: code, Message: message} }

var providerLogger = slog.Default()

// SetLogger overrides the logger used for upstream response diagnostics.
func SetLogger(logger *slog.Logger) {
	if logger != nil {
		providerLogger = logger
	}
}

func logDecodeFailure(method, address string, status int, raw []byte, decodeErr error) {
	target := address
	if parsed, err := url.Parse(address); err == nil {
		target = parsed.Scheme + "://" + parsed.Host + parsed.Path
	}
	preview := raw
	if len(preview) > 512 {
		preview = preview[:512]
	}
	body := strings.Join(strings.Fields(strings.ToValidUTF8(string(preview), "")), " ")
	providerLogger.Warn("上游响应解析失败。", "scope", "cloudprovider",
		"method", method, "url", target, "status", status,
		"error", decodeErr.Error(), "body", body)
}

// File is a cloud file or folder returned by listing or share parsing.
type File struct {
	FID      string `json:"fid"`
	ParentID string `json:"parentId,omitempty"`
	Name     string `json:"name"`
	IsDir    bool   `json:"isDirectory"`
	Size     int64  `json:"size"`
	ETag     string `json:"etag,omitempty"`
	MD5      string `json:"md5,omitempty"`
}

// TransferResult describes a finished share transfer.
type TransferResult struct {
	Files             []File `json:"files"`
	ShareID           string `json:"shareId"`
	AccessToken       string `json:"accessToken,omitempty"`
	UpdatedCredential string `json:"updatedCredential,omitempty"`
}

// StreamSource is a direct playback URL plus optional upstream headers.
type StreamSource struct {
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers,omitempty"`
}

type Quota struct {
	Total             *int64 `json:"total"`
	Used              *int64 `json:"used"`
	DisplayName       string `json:"displayName,omitempty"`
	ExternalAccountID string `json:"externalAccountId,omitempty"`
}

type LoginStartResult struct {
	SessionID string `json:"sessionId"`
	URL       string `json:"url"`
	QRURL     string `json:"qrUrl"`
	Client    string `json:"client,omitempty"`
}

// LoginClientProvider optionally supports provider-specific QR login clients.
type LoginClientProvider interface {
	LoginStartWithClient(ctx context.Context, sessionID, client string) (*LoginStartResult, error)
}

type LoginPollResult struct {
	Status            string `json:"status"`
	Credential        string `json:"credential,omitempty"`
	CredentialType    string `json:"credentialType,omitempty"`
	DisplayName       string `json:"displayName,omitempty"`
	ExternalAccountID string `json:"externalAccountId,omitempty"`
	QuotaTotal        *int64 `json:"quotaTotal,omitempty"`
	QuotaUsed         *int64 `json:"quotaUsed,omitempty"`
}

// Provider implements one built-in cloud client.
type Provider interface {
	ID() string
	LoginStart(ctx context.Context, sessionID string) (*LoginStartResult, error)
	LoginPoll(ctx context.Context, sessionID string) (*LoginPollResult, error)
	Transfer(ctx context.Context, credential, shareURL, accessCode, targetPath string) (*TransferResult, error)
	Stream(ctx context.Context, credential, fileID string) (*StreamSource, error)
	Validate(ctx context.Context, credential string) (*Quota, error)
}

// FileBrowser lists a folder in an account. Optional capability of a cloud client.
type FileBrowser interface {
	ListFiles(ctx context.Context, credential, parentID string) ([]File, error)
}

// FileMover moves files to a target folder path within the same account.
type FileMover interface {
	MoveFiles(ctx context.Context, credential string, fileIDs []string, targetPath string) error
}

// FileCopier copies files to a target folder path within the same account.
type FileCopier interface {
	CopyFiles(ctx context.Context, credential string, files []File, targetPath string) error
}

// FileDeleter removes files from the account.
type FileDeleter interface {
	DeleteFiles(ctx context.Context, credential string, files []File) error
}

// FileRenamer renames a single file within its current folder.
type FileRenamer interface {
	RenameFile(ctx context.Context, credential, fileID, newName string) error
}

func normalizeRootID(parentID, rootID string) string {
	parentID = strings.TrimSpace(parentID)
	if parentID == "" || parentID == "root" {
		return rootID
	}
	return parentID
}

func withParentID(files []File, parentID string) []File {
	for index := range files {
		if files[index].ParentID == "" {
			files[index].ParentID = parentID
		}
	}
	return files
}

type Registry struct {
	providers map[string]Provider
}

func NewRegistry() *Registry {
	registry := &Registry{providers: map[string]Provider{}}
	for _, provider := range []Provider{
		newPan115Provider(),
		newQuarkProvider(),
		newUCProvider(),
		newPan123Provider(),
		newTianyiProvider(),
		newGuangyaProvider(),
	} {
		registry.providers[provider.ID()] = provider
	}
	return registry
}

func (r *Registry) Get(id string) Provider {
	if r == nil {
		return nil
	}
	return r.providers[id]
}

type loginSession struct {
	mu      sync.Mutex
	state   map[string]string
	jar     http.CookieJar
	expires time.Time
}

func newLoginSession() *loginSession {
	jar, _ := cookiejar.New(nil)
	return &loginSession{state: map[string]string{}, jar: jar, expires: time.Now().Add(10 * time.Minute)}
}

func (s *loginSession) set(key, value string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if value == "" {
		delete(s.state, key)
		return
	}
	s.state[key] = value
}

func (s *loginSession) get(key string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state[key]
}

func (s *loginSession) valid() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return time.Now().Before(s.expires)
}

type sessionStore struct {
	mu       sync.Mutex
	sessions map[string]*loginSession
}

func newSessionStore() *sessionStore {
	return &sessionStore{sessions: map[string]*loginSession{}}
}

func (s *sessionStore) create(id string) *loginSession {
	s.mu.Lock()
	defer s.mu.Unlock()
	session := newLoginSession()
	s.sessions[id] = session
	return session
}

func (s *sessionStore) get(id string) *loginSession {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sessions[id]
}

func (s *sessionStore) remove(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.sessions, id)
}

type httpRequest struct {
	client          *http.Client
	headers         http.Header
	cookies         string
	bearer          string
	referer         string
	attempts        int
	privateResponse bool
}

func newHTTPRequest(cookie, bearer string) *httpRequest {
	return &httpRequest{
		client:  &http.Client{Timeout: 30 * time.Second},
		headers: http.Header{},
		cookies: strings.TrimSpace(cookie),
		bearer:  strings.TrimSpace(bearer),
	}
}

func (r *httpRequest) withJar(jar http.CookieJar) *httpRequest {
	if jar != nil {
		r.client.Jar = jar
	}
	return r
}

func (r *httpRequest) do(ctx context.Context, method, address string, body []byte, contentType string) (*http.Response, error) {
	attempts := r.attempts
	if attempts <= 0 {
		attempts = 1
	}
	var lastErr error
	for attempt := 1; attempt <= attempts; attempt++ {
		request, err := http.NewRequestWithContext(ctx, method, address, bytes.NewReader(body))
		if err != nil {
			return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "请求地址不合法。")
		}
		for key, values := range r.headers {
			for _, value := range values {
				request.Header.Add(key, value)
			}
		}
		if contentType != "" {
			request.Header.Set("Content-Type", contentType)
		}
		if r.referer != "" {
			request.Header.Set("Referer", r.referer)
		}
		if r.cookies != "" {
			request.Header.Set("Cookie", r.cookies)
		}
		if r.bearer != "" {
			request.Header.Set("Authorization", "Bearer "+r.bearer)
		}
		response, err := r.client.Do(request)
		if err != nil {
			lastErr = err
			if attempt < attempts {
				sleep(ctx, time.Duration(attempt)*time.Second)
				continue
			}
			return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "无法连接上游服务。")
		}
		if attempt < attempts && (response.StatusCode == 429 || response.StatusCode >= 500) {
			_ = response.Body.Close()
			sleep(ctx, time.Duration(attempt)*time.Second)
			continue
		}
		return response, nil
	}
	_ = lastErr
	return nil, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "上游请求失败。")
}

func (r *httpRequest) json(ctx context.Context, method, address string, body any, out any) (int, error) {
	var payload []byte
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return 0, err
		}
		payload = encoded
	}
	response, err := r.do(ctx, method, address, payload, "application/json;charset=UTF-8")
	if err != nil {
		return 0, err
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	if err != nil {
		return response.StatusCode, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "读取上游响应失败。")
	}
	if out != nil && len(bytes.TrimSpace(raw)) > 0 {
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if err := decoder.Decode(out); err != nil {
			if !r.privateResponse {
				logDecodeFailure(method, address, response.StatusCode, raw, err)
			}
			return response.StatusCode, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "上游响应无法解析。")
		}
	}
	return response.StatusCode, nil
}

func (r *httpRequest) form(ctx context.Context, method, address string, values url.Values, out any) (int, error) {
	response, err := r.do(ctx, method, address, []byte(values.Encode()), "application/x-www-form-urlencoded; charset=UTF-8")
	if err != nil {
		return 0, err
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	if err != nil {
		return response.StatusCode, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "读取上游响应失败。")
	}
	if out != nil && len(bytes.TrimSpace(raw)) > 0 {
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if err := decoder.Decode(out); err != nil {
			logDecodeFailure(method, address, response.StatusCode, raw, err)
			return response.StatusCode, fail("CLOUD_CLIENT_UPSTREAM_ERROR", "上游响应无法解析。")
		}
	}
	return response.StatusCode, nil
}

func sleep(ctx context.Context, duration time.Duration) {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-timer.C:
	}
}

func findFolder(files []File, name string) *File {
	for index := range files {
		if files[index].IsDir && files[index].Name == name {
			return &files[index]
		}
	}
	return nil
}

func joinPath(root, name string) string {
	root = strings.TrimSpace(root)
	if root == "" {
		return name
	}
	return strings.TrimRight(root, "/") + "/" + name
}

func firstString(values ...any) string {
	for _, value := range values {
		text, ok := value.(string)
		if ok && strings.TrimSpace(text) != "" {
			return strings.TrimSpace(text)
		}
	}
	return ""
}

func numberValue(value any) (int64, bool) {
	switch typed := value.(type) {
	case json.Number:
		parsed, err := typed.Int64()
		if err != nil {
			floating, ferr := typed.Float64()
			if ferr != nil {
				return 0, false
			}
			return int64(floating), true
		}
		return parsed, true
	case float64:
		return int64(typed), true
	case int64:
		return typed, true
	case int:
		return int64(typed), true
	case string:
		text := strings.TrimSpace(typed)
		if text == "" {
			return 0, false
		}
		var parsed json.Number = json.Number(text)
		value, err := parsed.Int64()
		if err != nil {
			return 0, false
		}
		return value, true
	default:
		return 0, false
	}
}

func stringValue(value any) string {
	switch typed := value.(type) {
	case string:
		return typed
	case pan115Number:
		return typed.String()
	case json.Number:
		return typed.String()
	case float64:
		return fmt.Sprintf("%.0f", typed)
	case int64:
		return fmt.Sprintf("%d", typed)
	default:
		return ""
	}
}

func mapValue(value any) map[string]any {
	record, _ := value.(map[string]any)
	return record
}

func sliceValue(value any) []any {
	items, _ := value.([]any)
	return items
}

func isAuthError(err error) bool {
	var typed *Error
	if errors.As(err, &typed) {
		return typed.Code == "CLOUD_CLIENT_AUTH_EXPIRED"
	}
	return false
}

func cookieHeader(jar http.CookieJar, rawURL string) string {
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return ""
	}
	cookies := jar.Cookies(parsed)
	parts := make([]string, 0, len(cookies))
	for _, cookie := range cookies {
		parts = append(parts, cookie.Name+"="+cookie.Value)
	}
	return strings.Join(parts, "; ")
}

func queryString(values url.Values) string {
	return values.Encode()
}
