package plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/domain"
	"github.com/zolanx/drivevision/internal/store"
)

func re0Binding(config map[string]any) string {
	mode := stringParam(config, "mode", "网页会话")
	site := strings.TrimRight(strings.TrimSpace(stringParam(config, "site", "https://re0.me")), "/")
	if parsed, err := url.Parse(site); err == nil && parsed.Host != "" {
		parsed.Scheme = strings.ToLower(parsed.Scheme)
		parsed.Host = strings.ToLower(parsed.Host)
		site = strings.TrimRight(parsed.String(), "/")
	}
	return mode + "|" + site
}

func re0ServiceURL(mode string) string {
	if mode == "网页会话" {
		if value := os.Getenv("DV_RE0_BROWSER_URL"); value != "" {
			return value
		}
		return "http://127.0.0.1:19742"
	}
	if mode == "官方统一授权" {
		return os.Getenv("DV_RE0_OAUTH_URL")
	}
	return ""
}

func re0Fingerprint(binding string) string {
	mode, _, _ := strings.Cut(binding, "|")
	return domain.HashString(binding + "|" + re0ServiceURL(mode))
}

func (m *Manager) re0SessionReady(row store.PluginInstallation) bool {
	encrypted, err := m.store.GetPluginSecret(context.Background(), "re0", "session")
	if err != nil || encrypted == "" {
		return false
	}
	plain, err := domain.DecryptSecret(encrypted, m.encryptionKey)
	if err != nil {
		return false
	}
	var credential struct {
		Binding string
		Token   string
	}
	if json.Unmarshal([]byte(plain), &credential) != nil || credential.Token == "" {
		return false
	}
	var config map[string]any
	if json.Unmarshal([]byte(row.Config), &config) != nil {
		config = map[string]any{}
	}
	return credential.Binding == re0Fingerprint(re0Binding(config))
}

func (h *pluginHost) clearRe0Secrets(ctx context.Context) error {
	for _, name := range []string{"session", "pairing"} {
		if err := h.manager.store.DeletePluginSecret(ctx, "re0", name); err != nil {
			return err
		}
	}
	return nil
}

// The administrator sets service endpoints. A plugin cannot choose a local HTTP target.
func (h *pluginHost) re0Request(ctx context.Context, params map[string]any) (any, error) {
	row, err := h.manager.store.GetPluginInstallation(ctx, "re0")
	if err != nil {
		return nil, err
	}
	var config map[string]any
	if json.Unmarshal([]byte(row.Config), &config) != nil {
		return nil, errors.New("配置无效")
	}
	saved := re0Binding(config)
	for k, v := range h.configOverride {
		config[k] = v
	}
	binding := re0Binding(config)
	if binding != saved {
		return nil, errors.New("请先保存新站点和接入方式，再重新授权。")
	}
	mode, site, _ := strings.Cut(binding, "|")
	base := re0ServiceURL(mode)
	if mode != "网页会话" && mode != "官方统一授权" {
		return nil, errors.New("请选择有效的接入方式")
	}
	u, err := url.Parse(base)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
		(u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost"))) {
		return nil, errors.New("请配置 RE0 授权服务地址")
	}
	op := stringParam(params, "op", "")
	switch op {
	case "begin", "poll", "disconnect":
		if h.invocation != "auth."+op {
			return nil, errors.New("授权操作无效")
		}
	case "unlock":
		if h.invocation != "resource.resolve" {
			return nil, errors.New("解锁操作无效")
		}
	case "me", "list":
	default:
		return nil, errors.New("请求无效")
	}
	fingerprint := re0Fingerprint(binding)
	key := "session"
	if op == "poll" {
		key = "pairing"
	}
	var credential struct{ Binding, Token string }
	if op == "disconnect" {
		encrypted, secretErr := h.manager.store.GetPluginSecret(ctx, "re0", "session")
		if secretErr != nil {
			if err := h.clearRe0Secrets(ctx); err != nil {
				return nil, err
			}
			return map[string]any{"ok": true, "message": "已解除本机授权"}, nil
		}
		plain, decryptErr := domain.DecryptSecret(encrypted, h.manager.encryptionKey)
		if decryptErr != nil || json.Unmarshal([]byte(plain), &credential) != nil || credential.Binding != fingerprint || credential.Token == "" {
			if err := h.clearRe0Secrets(ctx); err != nil {
				return nil, err
			}
			return map[string]any{"ok": true, "message": "已解除本机授权"}, nil
		}
	} else if op != "begin" {
		encrypted, err := h.manager.store.GetPluginSecret(ctx, "re0", key)
		if err != nil {
			return nil, errors.New("请先登录 RE0")
		}
		plain, err := domain.DecryptSecret(encrypted, h.manager.encryptionKey)
		if err != nil || json.Unmarshal([]byte(plain), &credential) != nil || credential.Binding != fingerprint {
			return nil, errors.New("请重新授权 RE0")
		}
	}
	if op == "unlock" && stringParam(params, "binding", "") != domain.HashString(fingerprint+"|"+credential.Token) {
		return map[string]any{"ok": false, "declined": true, "message": "授权已变化，请重新搜索"}, nil
	}
	params["site"] = site
	payload, err := json.Marshal(params)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", strings.TrimRight(base, "/")+"/"+op, bytes.NewReader(payload))
	if err != nil {
		return nil, errors.New("服务地址无效")
	}
	req.Header.Set("Content-Type", "application/json")
	if credential.Token != "" {
		req.Header.Set("Authorization", "Bearer "+credential.Token)
	}
	client := http.Client{Timeout: 25 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if op == "disconnect" {
		if err == nil {
			resp.Body.Close()
		}
		if err := h.clearRe0Secrets(ctx); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true, "message": "已解除本机授权"}, nil
	}
	if err != nil {
		return nil, errors.New("无法连接 RE0 服务，请检查服务是否运行")
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 500 {
		return nil, errors.New("连接服务暂时不可用，请稍后重试")
	}
	var result map[string]any
	if json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&result) != nil || result == nil {
		return nil, errors.New("RE0 服务响应无效")
	}
	token := stringParam(result, "token", "")
	delete(result, "token")
	if token != "" && result["ok"] == true && (op == "begin" || op == "poll") {
		if op == "begin" {
			key = "pairing"
		} else {
			key = "session"
		}
		credential.Binding, credential.Token = fingerprint, token
		body, _ := json.Marshal(credential)
		encrypted, err := domain.EncryptSecret(string(body), h.manager.encryptionKey)
		if err != nil {
			return nil, err
		}
		if err := h.manager.store.PutPluginSecret(ctx, "re0", key, encrypted); err != nil {
			return nil, err
		}
		if op == "poll" {
			_ = h.manager.store.DeletePluginSecret(ctx, "re0", "pairing")
		}
	}
	result["binding"] = domain.HashString(fingerprint + "|" + credential.Token)
	result["site"] = site
	return result, nil
}
