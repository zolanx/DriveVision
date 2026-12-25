package cloudprovider

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestQuarkTransferExpandsSharedDirectoryToTargetFiles(t *testing.T) {
	provider := newQuarkProvider()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/share/sharepage/token":
			_, _ = w.Write([]byte(`{"status":200,"code":0,"data":{"stoken":"share-token"}}`))
		case r.URL.Path == "/share/sharepage/detail":
			_, _ = w.Write([]byte(`{"status":200,"code":0,"data":{"title":"何以当归2","list":[{"fid":"share-dir","file_name":"何以当归2","dir":true,"size":0,"share_fid_token":"dir-token"}]}}`))
		case r.URL.Path == "/file/sort" && r.URL.Query().Get("pdir_fid") == "0":
			_, _ = w.Write([]byte(`{"status":200,"code":0,"data":{"list":[]}}`))
		case r.URL.Path == "/file":
			_, _ = w.Write([]byte(`{"status":200,"code":0,"data":{"fid":"target-root"}}`))
		case r.URL.Path == "/share/sharepage/save":
			_, _ = w.Write([]byte(`{"status":200,"code":0,"data":{"task_id":"save-task"}}`))
		case r.URL.Path == "/task":
			_, _ = w.Write([]byte(`{"status":200,"code":0,"data":{"status":2}}`))
		case r.URL.Path == "/file/sort" && r.URL.Query().Get("pdir_fid") == "target-root":
			_, _ = w.Write([]byte(`{"status":200,"code":0,"data":{"list":[{"fid":"existing","file_name":"已有文件.mkv","dir":false,"size":1024},{"fid":"target-dir","file_name":"何以当归2","dir":true,"size":0}]}}`))
		case r.URL.Path == "/file/sort" && r.URL.Query().Get("pdir_fid") == "target-dir":
			_, _ = w.Write([]byte(`{"status":200,"code":0,"data":{"list":[{"fid":"target-video","file_name":"何以当归2.mkv","dir":false,"size":2048}]}}`))
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.String())
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	provider.config.baseURL = server.URL

	result, err := provider.Transfer(context.Background(), "cookie", "https://pan.quark.cn/s/00a80e8f1c15", "", "/DriveVision")
	if err != nil {
		t.Fatalf("transfer: %v", err)
	}
	if len(result.Files) != 1 || result.Files[0].FID != "target-video" || result.Files[0].IsDir || result.Files[0].Name != "何以当归2.mkv" {
		t.Fatalf("unexpected transfer result: %+v", result)
	}
}
