package cloudprovider

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func withPan115TestServer(t *testing.T, handler http.HandlerFunc) {
	t.Helper()
	server := httptest.NewServer(handler)
	origWeb, origUser, origQR, origPassport := pan115WebBase, pan115UserBase, pan115QRCodeBase, pan115PassportBase
	pan115WebBase, pan115UserBase, pan115QRCodeBase, pan115PassportBase = server.URL, server.URL, server.URL, server.URL
	t.Cleanup(func() {
		pan115WebBase, pan115UserBase, pan115QRCodeBase, pan115PassportBase = origWeb, origUser, origQR, origPassport
		server.Close()
	})
}

func startPan115TestSession(t *testing.T, provider *pan115Provider, client string) {
	t.Helper()
	withPan115TestServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/1.0/web/1.0/token/" {
			t.Errorf("unexpected token path %q", r.URL.Path)
		}
		_, _ = w.Write([]byte(`{"state":1,"code":0,"data":{"uid":"uid-1","time":1798011722,"sign":"sig-1","qrcode":"https://115.com/scan/dg-uid-1"}}`))
	})
	started, err := provider.LoginStartWithClient(context.Background(), "session-1", client)
	if err != nil {
		t.Fatalf("login start: %v", err)
	}
	if started.QRURL != "https://115.com/scan/dg-uid-1" || started.Client != client {
		t.Fatalf("unexpected start result: %+v", started)
	}
}

func TestPan115LoginPollLongPollWithoutStatusIsPending(t *testing.T) {
	provider := newPan115Provider()
	startPan115TestSession(t, provider, "alipaymini")
	withPan115TestServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/get/status/" {
			t.Errorf("unexpected status path %q", r.URL.Path)
		}
		if r.URL.Query().Get("uid") != "uid-1" || r.URL.Query().Get("sign") != "sig-1" || r.URL.Query().Get("time") != "1798011722" {
			t.Errorf("unexpected status query %q", r.URL.RawQuery)
		}
		_, _ = w.Write([]byte(`{"state":1,"code":0,"message":"","data":{}}`))
	})
	polled, err := provider.LoginPoll(context.Background(), "session-1")
	if err != nil {
		t.Fatalf("login poll: %v", err)
	}
	if polled.Status != "pending" {
		t.Fatalf("status = %q, want pending", polled.Status)
	}
}

func TestPan115LoginPollInvalidKeyExpiresSession(t *testing.T) {
	provider := newPan115Provider()
	startPan115TestSession(t, provider, "alipaymini")
	withPan115TestServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"state":0,"code":40199002,"message":"key invalid","data":{}}`))
	})
	polled, err := provider.LoginPoll(context.Background(), "session-1")
	if err != nil {
		t.Fatalf("login poll: %v", err)
	}
	if polled.Status != "expired" {
		t.Fatalf("status = %q, want expired", polled.Status)
	}
	if provider.sessions.get("session-1") != nil {
		t.Fatal("expired session should be removed")
	}
}

func TestPan115LoginPollScanned(t *testing.T) {
	provider := newPan115Provider()
	startPan115TestSession(t, provider, "alipaymini")
	withPan115TestServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"state":1,"data":{"status":1}}`))
	})
	polled, err := provider.LoginPoll(context.Background(), "session-1")
	if err != nil {
		t.Fatalf("login poll: %v", err)
	}
	if polled.Status != "scanned" {
		t.Fatalf("status = %q, want scanned", polled.Status)
	}
}

func TestPan115LoginPollExchangesOnPassportAPIAndValidates(t *testing.T) {
	provider := newPan115Provider()
	startPan115TestSession(t, provider, "alipaymini")
	withPan115TestServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/get/status/":
			_, _ = w.Write([]byte(`{"state":1,"data":{"status":2}}`))
		case r.URL.Path == "/app/1.0/alipaymini/1.0/login/qrcode" && r.Method == http.MethodPost:
			if err := r.ParseForm(); err != nil {
				t.Errorf("parse form: %v", err)
			}
			if r.PostForm.Get("account") != "uid-1" || r.PostForm.Get("app") != "alipaymini" {
				t.Errorf("unexpected exchange form %v", r.PostForm)
			}
			_, _ = w.Write([]byte(`{"state":1,"code":0,"data":{"cookie":{"UID":"u-1","CID":"cid-1","SEID":"seid-1","KID":"kid-1"}}}`))
		case r.URL.Path == "/files/index_info":
			if !strings.Contains(r.Header.Get("Cookie"), "CID=cid-1") || !strings.Contains(r.Header.Get("Cookie"), "SEID=seid-1") {
				t.Errorf("validate missing credential cookie: %q", r.Header.Get("Cookie"))
			}
			_, _ = w.Write([]byte(`{"state":1,"data":{"space_info":{"all_total":{"size":1000},"all_use":{"size":400}}}}`))
		case r.URL.Path == "/" && r.URL.Query().Get("ac") == "nav":
			_, _ = w.Write([]byte(`{"state":1,"data":{"user_name":"测试用户","user_id":"user-1"}}`))
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.String())
			w.WriteHeader(http.StatusNotFound)
		}
	})
	polled, err := provider.LoginPoll(context.Background(), "session-1")
	if err != nil {
		t.Fatalf("login poll: %v", err)
	}
	if polled.Status != "success" {
		t.Fatalf("status = %q, want success", polled.Status)
	}
	if !strings.Contains(polled.Credential, "CID=cid-1") || !strings.Contains(polled.Credential, "SEID=seid-1") || !strings.Contains(polled.Credential, "UID=u-1") {
		t.Fatalf("unexpected credential %q", polled.Credential)
	}
	if polled.DisplayName != "测试用户" || polled.ExternalAccountID != "user-1" {
		t.Fatalf("unexpected identity: %+v", polled)
	}
	if polled.QuotaTotal == nil || *polled.QuotaTotal != 1000 || polled.QuotaUsed == nil || *polled.QuotaUsed != 400 {
		t.Fatalf("unexpected quota: %+v", polled)
	}
}

func TestPan115LoginPollSurfacesExchangeMessage(t *testing.T) {
	provider := newPan115Provider()
	startPan115TestSession(t, provider, "alipaymini")
	withPan115TestServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/get/status/":
			_, _ = w.Write([]byte(`{"state":1,"data":{"status":2}}`))
		case "/app/1.0/alipaymini/1.0/login/qrcode":
			_, _ = w.Write([]byte(`{"state":0,"error":"老乡验证失败！","errno":40101017}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	_, err := provider.LoginPoll(context.Background(), "session-1")
	if err == nil {
		t.Fatal("expected exchange error")
	}
	var providerErr *Error
	if !errors.As(err, &providerErr) || providerErr.Code != "CLOUD_CLIENT_AUTH_EXPIRED" || providerErr.Message != "老乡验证失败！" {
		t.Fatalf("unexpected error: %#v", err)
	}
}

func TestPan115TransferAcceptsEmptyNumericFields(t *testing.T) {
	provider := newPan115Provider()
	withPan115TestServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/share/snap":
			_, _ = w.Write([]byte(`{"state":true,"errno":"","data":{"shareinfo":{"receive_code":"abcd"},"list":[{"fid":"f-1","n":"蜘蛛侠.mkv","fc":1,"s":1024}]}}`))
		case r.URL.Path == "/files" && r.Method == http.MethodGet && r.URL.Query().Get("cid") == "0":
			_, _ = w.Write([]byte(`{"state":true,"errno":"","data":[],"count":0}`))
		case r.URL.Path == "/files" && r.Method == http.MethodGet && r.URL.Query().Get("cid") == "3591235607084402389":
			_, _ = w.Write([]byte(`{"state":true,"errno":"","data":[{"fid":"target-f-1","n":"蜘蛛侠.mkv","fc":1,"s":1024}],"count":1}`))
		case r.URL.Path == "/files/add" && r.Method == http.MethodPost:
			_, _ = w.Write([]byte(`{"state":true,"error":"","errno":"","aid":1,"cid":"3591235607084402389","cname":"DriveVision","file_id":"3591235607084402389","file_name":"DriveVision"}`))
		case r.URL.Path == "/share/receive" && r.Method == http.MethodPost:
			if err := r.ParseForm(); err != nil {
				t.Errorf("parse form: %v", err)
			}
			if r.PostForm.Get("cid") != "3591235607084402389" || r.PostForm.Get("receive_code") != "abcd" {
				t.Errorf("unexpected receive form %v", r.PostForm)
			}
			_, _ = w.Write([]byte(`{"state":true,"errno":""}`))
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.String())
			w.WriteHeader(http.StatusNotFound)
		}
	})
	result, err := provider.Transfer(context.Background(), "UID=1", "https://115.com/s/sw123?pwd=abcd", "abcd", "/DriveVision")
	if err != nil {
		t.Fatalf("transfer: %v", err)
	}
	if len(result.Files) != 1 || result.Files[0].FID != "target-f-1" {
		t.Fatalf("unexpected transfer result: %+v", result)
	}
}

func TestPan115TransferExpandsSharedDirectoryToTargetFiles(t *testing.T) {
	provider := newPan115Provider()
	withPan115TestServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/share/snap":
			_, _ = w.Write([]byte(`{"state":true,"errno":"","data":{"shareinfo":{"receive_code":"abcd"},"list":[{"cid":"share-dir","n":"蜘蛛侠：崭新之日","fc":0,"s":1024}]}}`))
		case r.URL.Path == "/files" && r.Method == http.MethodGet && r.URL.Query().Get("cid") == "0":
			_, _ = w.Write([]byte(`{"state":true,"errno":"","data":[],"count":0}`))
		case r.URL.Path == "/files/add" && r.Method == http.MethodPost:
			_, _ = w.Write([]byte(`{"state":true,"error":"","errno":"","cid":"target-root"}`))
		case r.URL.Path == "/share/receive" && r.Method == http.MethodPost:
			if err := r.ParseForm(); err != nil {
				t.Errorf("parse form: %v", err)
			}
			if r.PostForm.Get("file_id") != "share-dir" || r.PostForm.Get("cid") != "target-root" {
				t.Errorf("unexpected receive form %v", r.PostForm)
			}
			_, _ = w.Write([]byte(`{"state":true,"errno":""}`))
		case r.URL.Path == "/files" && r.Method == http.MethodGet && r.URL.Query().Get("cid") == "target-root":
			_, _ = w.Write([]byte(`{"state":true,"errno":"","data":[{"cid":"target-dir","n":"蜘蛛侠：崭新之日","fc":0,"s":1024}],"count":1}`))
		case r.URL.Path == "/files" && r.Method == http.MethodGet && r.URL.Query().Get("cid") == "target-dir":
			_, _ = w.Write([]byte(`{"state":true,"errno":"","data":[{"cid":"target-season","n":"正片","fc":0,"s":1024}],"count":1}`))
		case r.URL.Path == "/files" && r.Method == http.MethodGet && r.URL.Query().Get("cid") == "target-season":
			_, _ = w.Write([]byte(`{"state":true,"errno":"","data":[{"fid":"target-video","n":"蜘蛛侠.mkv","fc":1,"s":2048}],"count":1}`))
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.String())
			w.WriteHeader(http.StatusNotFound)
		}
	})
	result, err := provider.Transfer(context.Background(), "UID=1", "https://115.com/s/sw123?pwd=abcd", "abcd", "/DriveVision")
	if err != nil {
		t.Fatalf("transfer: %v", err)
	}
	if len(result.Files) != 1 || result.Files[0].FID != "target-video" || result.Files[0].IsDir || result.Files[0].Name != "蜘蛛侠.mkv" {
		t.Fatalf("unexpected transfer result: %+v", result)
	}
}

func TestPan115TransferTreatsAlreadyReceivedAsSuccess(t *testing.T) {
	provider := newPan115Provider()
	withPan115TestServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/share/snap":
			_, _ = w.Write([]byte(`{"state":true,"errno":"","data":{"shareinfo":{"receive_code":"abcd"},"list":[{"cid":"share-dir","n":"蜘蛛侠：崭新之日","fc":0,"s":1024}]}}`))
		case r.URL.Path == "/files" && r.Method == http.MethodGet && r.URL.Query().Get("cid") == "0":
			_, _ = w.Write([]byte(`{"state":true,"errno":"","data":[],"count":0}`))
		case r.URL.Path == "/files/add" && r.Method == http.MethodPost:
			_, _ = w.Write([]byte(`{"state":true,"error":"","errno":"","cid":"target-root"}`))
		case r.URL.Path == "/share/receive" && r.Method == http.MethodPost:
			_, _ = w.Write([]byte(`{"state":false,"errno":"","error":"文件已接收，无需重复接收！"}`))
		case r.URL.Path == "/files" && r.Method == http.MethodGet && r.URL.Query().Get("cid") == "target-root":
			_, _ = w.Write([]byte(`{"state":true,"errno":"","data":[{"cid":"target-dir","n":"蜘蛛侠：崭新之日","fc":0,"s":1024}],"count":1}`))
		case r.URL.Path == "/files" && r.Method == http.MethodGet && r.URL.Query().Get("cid") == "target-dir":
			_, _ = w.Write([]byte(`{"state":true,"errno":"","data":[{"fid":"target-video","n":"蜘蛛侠.mkv","fc":1,"s":2048}],"count":1}`))
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.String())
			w.WriteHeader(http.StatusNotFound)
		}
	})
	result, err := provider.Transfer(context.Background(), "UID=1", "https://115.com/s/sw123?pwd=abcd", "abcd", "/DriveVision")
	if err != nil {
		t.Fatalf("transfer: %v", err)
	}
	if len(result.Files) != 1 || result.Files[0].FID != "target-video" {
		t.Fatalf("unexpected transfer result: %+v", result)
	}
}
