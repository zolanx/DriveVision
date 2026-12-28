package cloudprovider

import (
    "testing"
    "fmt"
    "strings"
    "sync/atomic"
    "bytes"
    "log/slog"
    "net/http"

    "github.com/zolanx/drivevision/internal/offline"
)

func TestPan115OfflineProtocols(t *testing.T) {
    provider, ok := NewRegistry().Get("pan115").(OfflineProvider)
    if !ok {
        t.Fatal("115 lacks offline support")
    }
    caps := provider.OfflineCapabilities()
    if !caps.Supports("magnet") || !caps.Supports("ed2k") || caps.FileSelection || caps.Cancel {
        t.Fatalf("unexpected offline capabilities: %+v", caps)
    }
}

const offlineCookie = "UID=12345_TEST; CID=fake"
const offlineMagnet = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=sample%20video"
const offlineHash = "abcdef0123456789abcdef0123456789abcdef01"

func pan115OfflineServer(t *testing.T, handler http.HandlerFunc) OfflineProvider {
    t.Helper()
    withPan115TestServer(t, func(w http.ResponseWriter, r *http.Request) {
        if r.Header.Get("Cookie") != offlineCookie || r.Header.Get("User-Agent") != pan115UserAgent {
            t.Error("expected account cookie and 115 web user agent")
        }
        if r.URL.Path == "/" && r.Method == "GET" && r.URL.Query().Get("ct") == "clouddownload" && r.URL.Query().Get("ac") == "space" {
            fmt.Fprint(w, `{"state":true,"sign":"test-sign","time":1700000000}`)
            return
        }
        handler(w,r)
    })
    oldSpace, oldOffline := pan115SpaceBase, pan115OfflineBase
    pan115SpaceBase, pan115OfflineBase = pan115WebBase, pan115WebBase
    t.Cleanup(func(){pan115SpaceBase, pan115OfflineBase = oldSpace, oldOffline})
    return NewRegistry().Get("pan115").(OfflineProvider)
}

func TestPan115OfflineCreate(t *testing.T) {
    for _, req := range []offline.Request{
        {Protocol:"ed2k", URL:"ed2k://|file|sample.mp4|12|0123456789abcdef0123456789abcdef|/",TargetPath:"/stage"},
        {Protocol:"magnet", URL:offlineMagnet, TargetPath:"/stage"},
    } {
        t.Run(req.Protocol, func(t *testing.T) {
            provider := pan115OfflineServer(t, func(w http.ResponseWriter, r *http.Request){
                switch r.URL.Path {
                case "/files":
                    fmt.Fprint(w, `{"state":true,"data":[]}`)
                case "/files/add":
                    if r.PostFormValue("pid") != "0" || r.PostFormValue("cname") != "stage" {
                        t.Error("wrong staging directory")
                    }
                    fmt.Fprint(w, `{"state":true,"cid":"9007199254740993"}`)
                case "/web/":
                    if r.Method != "POST" || r.URL.RawQuery != "" || r.PostFormValue("ac") != "add_task_url" ||
                        r.PostFormValue("url") != req.URL || r.PostFormValue("wp_path_id") != "9007199254740993" ||
                        r.PostFormValue("sign") != "test-sign" || r.PostFormValue("time") != "1700000000" {
                        t.Error("expected a signed form with the unmodified link and exact directory ID")
                    }
                    fmt.Fprintf(w, `{"state":true,"info_hash":"%s"}`, offlineHash)
                default:
                    t.Error("unexpected request")
                }
            })
            result, err := provider.Offline(t.Context(),offlineCookie,"create",req)
            if err != nil || result.RemoteID != offlineHash || result.Status != "queued" {
                t.Fatalf("create returned %+v, %v", result,err)
            }
        })
    }
}

func TestPan115OfflineSubmissionOutcome(t *testing.T) {
    for _,tc := range []struct{
        name string
        status int
        body, code string
    }{
        {"invalid link",200,`{"state":false,"errno":10004,"error":"secret"}`,"OFFLINE_REJECTED"},
        {"quota",200,`{"state":false,"errno":"91005"}`,"QUOTA_EXCEEDED"},
        {"expired",200,`{"state":false,"errno":99}`,"CLOUD_CLIENT_AUTH_EXPIRED"},
        {"limited",429,"secret","RATE_LIMITED"},
        {"truncated",200,`{"state":true,"url":"secret"`,"CLOUD_CLIENT_UPSTREAM_ERROR"},
        {"gateway",503,"secret","CLOUD_CLIENT_UPSTREAM_ERROR"},
        {"redirect",307,"","CLOUD_CLIENT_UPSTREAM_ERROR"},
        {"no id",200,`{"state":true}`,"CLOUD_CLIENT_UPSTREAM_ERROR"},
        {"unconfirmed",200,`{"info_hash":"secret"}`,"CLOUD_CLIENT_UPSTREAM_ERROR"},
        {"duplicate",200,`{"state":false,"error":"任务已存在 secret"}`,"CLOUD_CLIENT_UPSTREAM_ERROR"},
    } {
        t.Run(tc.name,func(t *testing.T){
            var logs bytes.Buffer
            previous := providerLogger
            SetLogger(slog.New(slog.NewTextHandler(&logs,nil)))
            t.Cleanup(func(){SetLogger(previous)})
            var posts atomic.Int32
            provider := pan115OfflineServer(t,func(w http.ResponseWriter,r *http.Request){
                posts.Add(1)
                w.Header().Set("Location","/replay")
                w.WriteHeader(tc.status)
                fmt.Fprint(w,tc.body)
            })
            result,err := provider.Offline(t.Context(),offlineCookie,"create",offline.Request{Protocol:"magnet",URL:offlineMagnet,TargetPath:"/"})
            e,ok := err.(*Error)
            if !ok || e.Code != tc.code || result.RemoteID != "" || result.Status != "unknown" || posts.Load()!=1 {
                t.Fatalf("unexpected submission outcome or retry for %s",tc.name)
            }
            if strings.Contains(logs.String()+err.Error()+result.Message,"secret") {
                t.Error("upstream content leaked")
            }
        })
    }
}

func TestPan115OfflineStatus(t *testing.T) {
    for _,tc := range []struct{raw,want string}{
        {`"status":"1","percentDone":"45.5","rateDownload":100.5,"left_time":"30"`, "downloading"},
        {`"status":2,"file_id":"9007199254740993","name":"sample.mp4","size":12`, "completed"},
        {`"status":0`,"queued"},
        {`"status":-1,"error":"secret"`,"failed"},
        {`"status":5`,"unknown"},
        {`"status":null`,"unknown"},
    } {
        t.Run(tc.want,func(t *testing.T){
            provider := pan115OfflineServer(t,func(w http.ResponseWriter,r *http.Request){
                q:=r.URL.Query()
                if r.Method != "GET" || r.URL.Path != "/web/" || q.Get("ac")!="task_lists" || q.Get("page_size")!="30" {
                    t.Error("unexpected status request")
                }
                switch q.Get("page") {
                case "1":
                    fmt.Fprint(w,`{"state":true,"page_count":2,"tasks":[{"info_hash":"other","status":2}]}`)
                case "2":
                    fmt.Fprintf(w,`{"state":true,"page_count":"2","tasks":[{"info_hash":"%s",%s}]}`,offlineHash,tc.raw)
                default: t.Error("unexpected page")
                }
            })
            result,err:=provider.Offline(t.Context(),offlineCookie,"status",offline.Request{RemoteID:strings.ToUpper(offlineHash)})
            if err!=nil || result.Status!=tc.want || !strings.EqualFold(result.RemoteID,offlineHash) || strings.Contains(result.Message,"secret"){
                t.Fatalf("unexpected status %+v %v",result,err)
            }
            if tc.want=="downloading" {
                if !provider.OfflineCapabilities().Progress || result.Progress==nil || *result.Progress!=45.5 || result.Speed==nil || *result.Speed!=100 || result.RemainingSeconds==nil || *result.RemainingSeconds!=30 {
                    t.Fatal("missing or incorrect progress")
                }
            } else if result.Progress!=nil || result.Speed!=nil || result.RemainingSeconds!=nil {
                t.Fatal("missing progress must stay absent")
            }
            if tc.want=="completed" && (len(result.Files)!=1 || result.Files[0]!=(offline.File{ID:"9007199254740993",Name:"sample.mp4",Size:12})) {
                t.Fatal("missing completion file")
            }
        })
    }
}
