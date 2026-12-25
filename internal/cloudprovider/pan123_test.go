package cloudprovider

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPan123MoveAndDeleteUseWebEndpoints(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatalf("decode request body: %v", err)
		}
		switch r.URL.Path {
		case "/file/mod_pid":
			if body["parentFileId"] != "0" || len(body["fileIdList"].([]any)) != 2 {
				t.Errorf("unexpected move body: %#v", body)
			}
		case "/file/trash":
			if body["operation"] != true || len(body["fileTrashInfoList"].([]any)) != 1 {
				t.Errorf("unexpected delete body: %#v", body)
			}
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
		}
		_, _ = w.Write([]byte(`{"code":0,"data":{}}`))
	}))
	defer server.Close()
	original := pan123Base
	pan123Base = server.URL
	t.Cleanup(func() { pan123Base = original })

	provider := newPan123Provider()
	if err := provider.MoveFiles(context.Background(), "token", []string{"11", "12"}, "/"); err != nil {
		t.Fatalf("move files: %v", err)
	}
	if err := provider.DeleteFiles(context.Background(), "token", []File{{FID: "11", Name: "video.mkv", Size: 100}}); err != nil {
		t.Fatalf("delete files: %v", err)
	}
}
