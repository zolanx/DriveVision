package cloudprovider

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/zolanx/drivevision/internal/offline"
)

func offlineTestServer(t *testing.T, base *string, handler http.HandlerFunc) {
	t.Helper()
	old := *base
	server := httptest.NewServer(handler)
	*base = server.URL
	t.Cleanup(func() { server.Close(); *base = old })
}

func TestGuangyaOffline(t *testing.T) {
	offlineTestServer(t, &guangyaAPIHost, func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if json.NewDecoder(r.Body).Decode(&body) != nil || r.Header.Get("Authorization") != "Bearer token" {
			t.Error("invalid request")
		}
		switch r.URL.Path {
		case "/userres/v1/file/get_file_list":
			fmt.Fprint(w, `{"code":0,"data":{"list":[{"fileName":"stage","fileId":"23","resType":2}]}}`)
		case "/cloudcollection/v1/resolve_res":
			fmt.Fprint(w, `{"code":0,"data":{"btResInfo":{"subfiles":[{"fileName":"pack","isDir":true,"subfiles":[{"fileName":"show.mkv","fileIndex":0,"fileSize":100}]}]}}}`)
		case "/cloudcollection/v1/create_task":
			if body["parentId"] != "23" || body["url"] != offlineMagnet || fmt.Sprint(body["fileIndexes"]) != "[0]" {
				t.Errorf("bad submission %v", body)
			}
			fmt.Fprint(w, `{"code":0,"data":{"taskId":"a1"}}`)
		case "/cloudcollection/v1/list_task":
			if fmt.Sprint(body["taskIds"]) != "[a1]" {
				t.Error("incorrect task")
			}
			fmt.Fprint(w, `{"code":0,"data":{"list":[{"taskId":"other","status":2},{"taskId":"a1","status":1,"progress":35.5}]}}`)
		case "/cloudcollection/v2/delete_task":
			if body["deleteFile"] != false || fmt.Sprint(body["taskIds"]) != "[a1]" {
				t.Error("unsafe cleanup")
			}
			fmt.Fprint(w, `{"code":0}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	})
	p := newGuangyaProvider()
	req := offline.Request{Protocol: "magnet", TargetPath: "/stage", URL: offlineMagnet}
	resolve, err := p.Offline(t.Context(), "token", "resolve", req)
	if err != nil || len(resolve.Files) != 1 || resolve.Files[0].ID != "0" || resolve.Files[0].Name != "pack/show.mkv" {
		t.Fatalf("%+v %v", resolve, err)
	}
	req.FileIDs = []string{"0"}
	created, err := p.Offline(t.Context(), "token", "create", req)
	if err != nil || created.RemoteID != "a1" {
		t.Fatalf("%+v %v", created, err)
	}
	req = offline.Request{RemoteID: created.RemoteID}
	status, err := p.Offline(t.Context(), "token", "status", req)
	if err != nil || status.Status != "downloading" || status.Progress == nil || *status.Progress != 35.5 {
		t.Fatalf("%+v %v", status, err)
	}
	if result, err := p.Offline(t.Context(), "token", "remove", req); err != nil || result.Status != "removed" {
		t.Fatalf("%+v %v", result, err)
	}
}

func TestPan123Offline(t *testing.T) {
	var submits atomic.Int32
	offlineTestServer(t, &pan123Base, func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if r.Method == "POST" {
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
		}
		if r.Header.Get("Authorization") != "Bearer token" {
			t.Error("missing auth")
		}
		switch r.URL.Path {
		case "/file/list/new":
			fmt.Fprint(w, `{"code":0,"data":{"InfoList":[{"FileId":12,"FileName":"stage","Type":1}]}}`)
		case "/v2/offline_download/task/resolve":
			if body["urls"] != offlineMagnet {
				t.Error("wrong URL")
			}
			fmt.Fprint(w, `{"code":0,"data":{"list":[{"result":0,"id":99,"files":[{"id":11,"name":"show.mkv"},{"id":12,"name":"skip.mkv"}]}]}}`)
		case "/v2/offline_download/task/submit":
			resource := mapValue(sliceValue(body["resource_list"])[0])
			if body["upload_dir"] != float64(12) || resource["resource_id"] != float64(99) || fmt.Sprint(resource["select_file_id"]) != "[11]" {
				t.Errorf("wrong body %v", body)
			}
			if submits.Add(1) == 1 {
				fmt.Fprint(w, `{"code":0,"data":{"task_list":[{"result":0,"task_id":50}]}}`)
				return
			}
			w.WriteHeader(503)
			fmt.Fprint(w, `{"code":0}`)
		case "/offline_download/task/list":
			fmt.Fprint(w, `{"code":0,"data":{"total":2,"list":[{"task_id":99,"status":2},{"task_id":"50","status":0,"speed":1024,"progress":50}]}}`)
		case "/offline_download/task/abort":
			if body["all"] != false || body["is_abort"] != true || fmt.Sprint(body["task_ids"]) != "[50]" {
				t.Error("unsafe cancel")
			}
			fmt.Fprint(w, `{"code":0}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	})
	p := newPan123Provider()
	req := offline.Request{Protocol: "magnet", URL: offlineMagnet, TargetPath: "/stage"}
	result, err := p.Offline(t.Context(), "token", "resolve", req)
	if err != nil || len(result.Files) != 2 {
		t.Fatalf("%+v %v", result, err)
	}
	req.ResolvedResourceID = result.ResolvedResourceID
	req.FileIDs = []string{result.Files[0].ID}
	created, err := p.Offline(t.Context(), "token", "create", req)
	if err != nil || created.RemoteID != "50" {
		t.Fatalf("%+v %v", created, err)
	}
	if _, err = p.Offline(t.Context(), "token", "create", req); err == nil || submits.Load() != 2 {
		t.Fatal("uncertain POST was accepted or repeated")
	}
	status, err := p.Offline(t.Context(), "token", "status", offline.Request{RemoteID: "50"})
	if err != nil || status.Status != "downloading" || status.Speed == nil || *status.Speed != 1024 {
		t.Fatalf("%+v %v", status, err)
	}
	cancelled, err := p.Offline(t.Context(), "token", "cancel", offline.Request{RemoteID: "50"})
	if err != nil || cancelled.Status != "cancelling" {
		t.Fatalf("%+v %v", cancelled, err)
	}
}

func TestGuangyaOfflineED2K(t *testing.T) {
	const link = "ed2k://|file|sample.mkv|100|0123456789abcdef0123456789abcdef|/"
	offlineTestServer(t, &guangyaAPIHost, func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		switch r.URL.Path {
		case "/cloudcollection/v1/create_task":
			if body["url"] != link || body["fileIndexes"] != nil {
				t.Error("unexpected ED2K payload")
			}
			fmt.Fprint(w, `{"code":0,"data":{"taskId":987654321098765432}}`)
		case "/cloudcollection/v1/list_task":
			fmt.Fprint(w, `{"code":0,"data":{"list":[{"taskId":987654321098765432,"status":2},{"taskId":"partial","status":5}]}}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	})
	p := newGuangyaProvider()
	created, err := p.Offline(t.Context(), "token", "create", offline.Request{Protocol: "ed2k", URL: link, TargetPath: "/"})
	if err != nil || created.RemoteID != "987654321098765432" {
		t.Fatalf("%+v %v", created, err)
	}
	for id, want := range map[string]string{created.RemoteID: "completed", "partial": "failed", "other": "unknown"} {
		result, err := p.Offline(t.Context(), "token", "status", offline.Request{RemoteID: id})
		if err != nil || result.Status != want {
			t.Fatalf("%s: %+v %v", id, result, err)
		}
	}
}

func TestPan123OfflinePagesAndQuota(t *testing.T) {
	offlineTestServer(t, &pan123Base, func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		switch r.URL.Path {
		case "/offline_download/task/list":
			if body["current_page"] == float64(1) {
				fmt.Fprint(w, `{"code":0,"data":{"total":101,"list":[{"task_id":1,"status":2}]}}`)
				return
			}
			fmt.Fprint(w, `{"code":0,"data":{"total":101,"list":[{"task_id":9007199254740993003,"status":2}]}}`)
		case "/v2/offline_download/task/submit":
			fmt.Fprint(w, `{"code":0,"data":{"task_list":[{"result":1,"err_code":41006,"err_msg":"sensitive"}]}}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	})
	p := newPan123Provider()
	result, err := p.Offline(t.Context(), "token", "status", offline.Request{RemoteID: "9007199254740993003"})
	if err != nil || result.Status != "completed" {
		t.Fatalf("%+v %v", result, err)
	}
	_, err = p.Offline(t.Context(), "token", "create", offline.Request{Protocol: "magnet", URL: offlineMagnet, TargetPath: "/", ResolvedResourceID: "15", FileIDs: []string{"20"}})
	if typed, ok := err.(*Error); !ok || typed.Code != "QUOTA_EXCEEDED" {
		t.Fatalf("quota: %v", err)
	}
}
