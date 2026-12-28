// Test cloud client for the WASM plugin ABI.
package main

import (
	"encoding/json"
	"unsafe"
)

var variant string
var allocations = map[uint32][]byte{}

//go:wasmexport dv_alloc
func alloc(n uint32) uint32 {
	b := make([]byte, n)
	p := uint32(uintptr(unsafe.Pointer(&b[0])))
	allocations[p] = b
	return p
}

//go:wasmexport dv_free
func free(p uint32) { delete(allocations, p) }

//go:wasmexport dv_invoke
func invoke(p, n uint32) uint64 {
	var input struct {
		Method string
		Params map[string]any
	}
	_ = json.Unmarshal(allocations[p][:n], &input)
	body, _ := json.Marshal(handle(input.Method, input.Params))
	out := alloc(uint32(len(body)))
	copy(allocations[out], body)
	return uint64(out)<<32 | uint64(len(body))
}

func handle(method string, params map[string]any) any {
	protocol, _ := params["protocol"].(string)
	if method == "cloud.transfer" {
		return map[string]bool{"shared": true}
	}
	if params["probe"] == true {
		supported := false
		switch method {
		case "cloud.offline.create":
			supported = true
		case "cloud.offline.status":
			supported = variant != "partial" || protocol == "ed2k"
		case "cloud.offline.cancel", "cloud.offline.remove", "cloud.offline.resolve":
			supported = variant == "full"
		}
		return map[string]bool{"supported": supported}
	}
	if params["credential"] != nil || params["accountId"] == nil {
		return nil
	}
	switch method {
	case "cloud.offline.create":
		if params["targetPath"] == "/test" && params["url"] != nil {
			return map[string]string{"remoteId": protocol + "-task", "status": "queued"}
		}
	case "cloud.offline.status":
		return map[string]any{"status": "downloading", "progress": 0, "remoteId": params["remoteId"]}
	case "cloud.offline.resolve":
		return map[string]any{"files": []any{map[string]any{"id": "2", "name": "video.mkv", "size": 128}}}
	case "cloud.offline.cancel":
		return map[string]string{"status": "cancelled"}
	case "cloud.offline.remove":
		return map[string]bool{"ok": true}
	}
	return nil
}

func main() {}
