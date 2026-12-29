package cloudprovider

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/zolanx/drivevision/internal/offline"
)

func TestQuarkOfflineMagnet(t *testing.T) {
	p := newQuarkProvider()
	var submits atomic.Int32
	var cancelled atomic.Bool
	offlineTestServer(t, &p.config.baseURL, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("pr") != "ucpro" || !strings.HasPrefix(r.Header.Get("Cookie"), "session=test") {
			t.Error("wrong account or client")
		}
		switch r.URL.Path {
		case "/file/sort":
			fmt.Fprint(w, `{"status":200,"code":0,"data":{"list":[{"fid":"folder","file_name":"stage","dir":true}]}}`)
		case "/offline/download/parse":
			http.SetCookie(w, &http.Cookie{Name: "__puus", Value: "rotated"})
			fmt.Fprint(w, `{"status":200,"code":0,"finished":true,"token":"test","files":[{"file_no":0,"file_name":"[HD] sample.mkv","size":345},{"file_no":1,"file_name":"skip.mkv","size":123}]}`)
		case "/offline/download/submit":
			submits.Add(1)
			fmt.Fprint(w, `{"status":200,"code":0,"data":{"task_id":"job","dir_fid":"folder"}}`)
		case "/task":
			taskStatus := 1
			if cancelled.Load() {
				taskStatus = 4
			}
			fmt.Fprintf(w, `{"status":200,"code":0,"data":{"task_id":"job","status":%d,"progress":452}}`, taskStatus)
		case "/task/status":
			var body struct {
				IDs []string `json:"task_ids"`
				Op  *int     `json:"op_type"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || len(body.IDs) != 1 || body.IDs[0] != "job" || body.Op == nil || *body.Op != 0 {
				t.Error("invalid cancel")
			}
			cancelled.Store(true)
			fmt.Fprint(w, `{"status":200,"code":0}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	})
	req := offline.Request{Protocol: "magnet", URL: offlineMagnet, TargetPath: "/stage"}
	preview, err := p.Offline(t.Context(), "session=test", "resolve", req)
	if err != nil || len(preview.Files) != 2 || preview.Files[0].Size != 345 || !strings.Contains(preview.UpdatedCredential, "__puus=rotated") {
		t.Fatalf("preview: %v files, %v", len(preview.Files), err)
	}
	req.FileIDs = []string{preview.Files[0].ID}
	created, err := p.Offline(t.Context(), "session=test", "create", req)
	if err != nil || created.RemoteID != "job" || submits.Load() != 1 {
		t.Fatalf("create: %s, %v", created.RemoteID, err)
	}
	req = offline.Request{RemoteID: "job", Protocol: "magnet"}
	result, err := p.Offline(t.Context(), "session=test", "status", req)
	if err != nil || result.Progress == nil || *result.Progress != 45.2 || result.Status != "downloading" {
		t.Fatalf("status: %+v, %v", result, err)
	}
	result, err = p.Offline(t.Context(), "session=test", "cancel", req)
	if err != nil || result.Status != "cancelling" {
		t.Fatalf("cancel: %+v, %v", result, err)
	}
	result, err = p.Offline(t.Context(), "session=test", "status", req)
	if err != nil || result.Status != "cancelled" {
		t.Fatalf("cancelled status: %+v, %v", result, err)
	}
}

func TestQuarkOfflineNoSubmissionReplay(t *testing.T) {
	p := newQuarkProvider()
	var submits atomic.Int32
	offlineTestServer(t, &p.config.baseURL, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/offline/download/parse":
			fmt.Fprint(w, `{"status":200,"code":0,"finished":true,"token":"test","files":[{"file_no":0,"file_name":"file.mkv"}]}`)
		case "/offline/download/submit":
			submits.Add(1)
			http.Error(w, "private upstream error", 503)
		default:
			t.Error(r.URL.Path)
		}
	})
	result, err := p.Offline(t.Context(), "session=test", "create", offline.Request{Protocol: "magnet", URL: offlineMagnet, TargetPath: "/"})
	if err == nil || result.RemoteID != "" || strings.Contains(err.Error(), "private") || submits.Load() != 1 {
		t.Fatalf("submits=%d, err=%v", submits.Load(), err)
	}
}

func TestQuarkOfflineStatusAndIsolation(t *testing.T) {
	if !newUCProvider().OfflineCapabilities().Supports("magnet") {
		t.Fatal("UC should expose its own magnet offline capability")
	}
	p := newQuarkProvider()
	offlineTestServer(t, &p.config.baseURL, func(w http.ResponseWriter, r *http.Request) {
		id := r.URL.Query().Get("task_id")
		if id == "flat" {
			fmt.Fprint(w, `{"code":0,"task_id":"flat","status":2,"progress":1000}`)
			return
		}
		fmt.Fprintf(w, `{"code":0,"data":{"task_id":%q,"status":%s}}`, id, id)
	})
	for id, want := range map[string]string{"0": "queued", "2": "completed", "3": "failed", "4": "cancelled", "flat": "completed"} {
		result, err := p.Offline(t.Context(), "session=test", "status", offline.Request{RemoteID: id})
		if err != nil || result.Status != want {
			t.Errorf("%s: got %s, %v", id, result.Status, err)
		}
	}
	name := "[HD]*?.mkv"
	pattern := quarkLiteralPattern.Replace(name)
	if ok, err := path.Match(pattern, name); err != nil || !ok {
		t.Fatal("escaped selection did not match")
	}
	if ok, _ := path.Match(pattern, "Habc.mkv"); ok {
		t.Fatal("selection expanded metacharacters")
	}
}

func TestUCOfflineUsesSharedMagnetDriver(t *testing.T) {
	p := newUCProvider()
	offlineTestServer(t, &p.config.baseURL, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/offline/download/parse":
			fmt.Fprint(w, `{"status":200,"code":0,"finished":true,"token":"uc-token","files":[{"file_no":0,"file_name":"uc.mkv"}]}`)
		case "/offline/download/submit":
			fmt.Fprint(w, `{"status":200,"code":0,"data":{"task_id":"uc-job"}}`)
		case "/task":
			fmt.Fprint(w, `{"status":200,"code":0,"data":{"task_id":"uc-job","status":2}}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	})
	created, err := p.Offline(t.Context(), "session=test", "create", offline.Request{
		Protocol: "magnet", URL: offlineMagnet, TargetPath: "/",
	})
	if err != nil || created.RemoteID != "uc-job" {
		t.Fatalf("UC create: %+v, %v", created, err)
	}
	status, err := p.Offline(t.Context(), "session=test", "status", offline.Request{RemoteID: "uc-job"})
	if err != nil || status.Status != "completed" {
		t.Fatalf("UC status: %+v, %v", status, err)
	}
}
