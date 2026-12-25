package cloudprovider

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestGuangyaFileOperationsAndDownload(t *testing.T) {
	seen := map[string]bool{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen[r.URL.Path] = true
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		switch r.URL.Path {
		case "/userres/v1/file/move_file", "/userres/v1/file/copy_file":
			if body["parentId"] != "" || len(body["fileIds"].([]any)) != 1 {
				t.Errorf("unexpected %s body: %#v", r.URL.Path, body)
			}
		case "/userres/v1/file/delete_file":
			if len(body["fileIds"].([]any)) != 1 {
				t.Errorf("unexpected delete body: %#v", body)
			}
		case "/userres/v1/file/rename":
			if body["fileId"] != "f-1" || body["newName"] != "new.mkv" {
				t.Errorf("unexpected rename body: %#v", body)
			}
		case "/userres/v1/get_res_download_url":
			_, _ = w.Write([]byte(`{"code":0,"msg":"success","data":{"signedURL":"https://cdn.example/video.mkv"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"code":0,"msg":"success","data":{}}`))
	}))
	defer server.Close()
	original := guangyaAPIHost
	guangyaAPIHost = server.URL
	t.Cleanup(func() { guangyaAPIHost = original })

	provider := newGuangyaProvider()
	credential := `{"accessToken":"token","refreshToken":"refresh","deviceId":"device"}`
	if err := provider.MoveFiles(context.Background(), credential, []string{"f-1"}, "/"); err != nil {
		t.Fatalf("move files: %v", err)
	}
	if err := provider.CopyFiles(context.Background(), credential, []File{{FID: "f-1", Name: "video.mkv"}}, "/"); err != nil {
		t.Fatalf("copy files: %v", err)
	}
	if err := provider.DeleteFiles(context.Background(), credential, []File{{FID: "f-1", Name: "video.mkv"}}); err != nil {
		t.Fatalf("delete files: %v", err)
	}
	if err := provider.RenameFile(context.Background(), credential, "f-1", "new.mkv"); err != nil {
		t.Fatalf("rename file: %v", err)
	}
	source, err := provider.Stream(context.Background(), credential, "f-1")
	if err != nil {
		t.Fatalf("stream: %v", err)
	}
	if source.URL != "https://cdn.example/video.mkv" {
		t.Fatalf("stream URL = %q", source.URL)
	}
	for _, path := range []string{
		"/userres/v1/file/move_file", "/userres/v1/file/copy_file",
		"/userres/v1/file/delete_file", "/userres/v1/file/rename",
		"/userres/v1/get_res_download_url",
	} {
		if !seen[path] {
			t.Fatalf("missing request %s", path)
		}
	}
}
