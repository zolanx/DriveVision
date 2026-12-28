package plugins

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
)

type Host interface {
	Call(ctx context.Context, pluginID, method string, params json.RawMessage) (any, error)
	Log(pluginID, message string)
}

type sessionKey struct{}

type callSession struct {
	pluginID string
	host     Host
	memory   api.Memory
	alloc    api.Function
	free     api.Function
	logf     func(string, ...any)
}

// Runtime executes plugin.wasm modules using the DriveVision plugin ABI v1.
//
// ABI:
//   - exports "memory";
//   - exports "dv_alloc"(size) -> ptr and "dv_free"(ptr);
//   - exports "dv_invoke"(ptr, len) -> i64 packed (ptr<<32 | len);
//   - may export "dv_ping" -> 1;
//   - imports from "env": dv_log(ptr,len), dv_now() i64,
//     dv_host_call(ptr,len) i64.
//
// Request/response payloads are UTF-8 JSON documents.
type Runtime struct {
	runtime wazero.Runtime
	logf    func(string, ...any)
}

func NewRuntime(ctx context.Context, logf func(string, ...any)) (*Runtime, error) {
	config := wazero.NewRuntimeConfig().
		WithMemoryLimitPages(1024).
		WithCloseOnContextDone(true)
	r := wazero.NewRuntimeWithConfig(ctx, config)
	if _, err := wasi_snapshot_preview1.Instantiate(ctx, r); err != nil {
		_ = r.Close(ctx)
		return nil, fmt.Errorf("instantiate wasi: %w", err)
	}
	host := r.NewHostModuleBuilder("env")
	host.NewFunctionBuilder().WithFunc(func(ctx context.Context, module api.Module, ptr, size uint32) {
		session := sessionFromContext(ctx)
		if session == nil {
			return
		}
		data, ok := module.Memory().Read(ptr, size)
		if !ok {
			return
		}
		if session.logf != nil {
			session.logf("plugin %s: %s", session.pluginID, string(data))
		}
		if session.host != nil {
			session.host.Log(session.pluginID, string(data))
		}
	}).Export("dv_log")
	host.NewFunctionBuilder().WithFunc(func(context.Context) int64 {
		return time.Now().UnixMilli()
	}).Export("dv_now")
	host.NewFunctionBuilder().WithFunc(func(ctx context.Context, module api.Module, ptr, size uint32) int64 {
		session := sessionFromContext(ctx)
		if session == nil || session.host == nil {
			return 0
		}
		data, ok := module.Memory().Read(ptr, size)
		if !ok {
			return 0
		}
		return hostCall(ctx, module, session, data)
	}).Export("dv_host_call")
	if _, err := host.Instantiate(ctx); err != nil {
		_ = r.Close(ctx)
		return nil, fmt.Errorf("instantiate host module: %w", err)
	}
	return &Runtime{runtime: r, logf: logf}, nil
}

func (r *Runtime) Close(ctx context.Context) error {
	return r.runtime.Close(ctx)
}

func (r *Runtime) Ping(ctx context.Context, pluginID, wasmPath string) (string, error) {
	module, session, err := r.instantiate(ctx, pluginID, wasmPath, nil)
	if err != nil {
		return "", err
	}
	defer module.Close(ctx)
	ctx = context.WithValue(ctx, sessionKey{}, session)
	if module.Memory() == nil {
		return "", errors.New("plugin wasm does not export memory")
	}
	if ping := module.ExportedFunction("dv_ping"); ping != nil {
		result, err := ping.Call(ctx)
		if err != nil {
			return "", fmt.Errorf("plugin ping: %w", err)
		}
		if len(result) != 1 || result[0] != 1 {
			return "", errors.New("plugin ping returned an unexpected value")
		}
		return "pong", nil
	}
	return "loaded", nil
}

func (r *Runtime) Invoke(ctx context.Context, pluginID, wasmPath string, host Host, method string, params any) (json.RawMessage, error) {
	module, session, err := r.instantiate(ctx, pluginID, wasmPath, host)
	if err != nil {
		return nil, err
	}
	defer module.Close(ctx)
	ctx = context.WithValue(ctx, sessionKey{}, session)
	return invokeModule(ctx, module, method, params)
}

func invokeModule(ctx context.Context, module api.Module, method string, params any) (json.RawMessage, error) {
	invoke := module.ExportedFunction("dv_invoke")
	if invoke == nil {
		return nil, errors.New("plugin does not export dv_invoke")
	}
	payload, err := json.Marshal(map[string]any{"method": method, "params": params})
	if err != nil {
		return nil, err
	}
	result, err := callWithMemory(ctx, module, invoke, payload)
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (r *Runtime) instantiate(ctx context.Context, pluginID, wasmPath string, host Host) (api.Module, *callSession, error) {
	wasm, err := os.ReadFile(wasmPath)
	if err != nil {
		return nil, nil, fmt.Errorf("read plugin wasm: %w", err)
	}
	compiled, err := r.runtime.CompileModule(ctx, wasm)
	if err != nil {
		return nil, nil, fmt.Errorf("compile plugin wasm: %w", err)
	}
	defer compiled.Close(ctx)
	session := &callSession{pluginID: pluginID, host: host, logf: r.logf}
	callCtx := context.WithValue(ctx, sessionKey{}, session)
	module, err := r.runtime.InstantiateModule(
		callCtx,
		compiled,
		wazero.NewModuleConfig().
			WithName(""). // Allow concurrent calls to the same plugin in isolated instances.
			WithStartFunctions("_initialize"),
	)
	if err != nil {
		return nil, nil, fmt.Errorf("instantiate plugin wasm: %w", err)
	}
	session.memory = module.Memory()
	session.alloc = module.ExportedFunction("dv_alloc")
	session.free = module.ExportedFunction("dv_free")
	return module, session, nil
}

func sessionFromContext(ctx context.Context) *callSession {
	value, _ := ctx.Value(sessionKey{}).(*callSession)
	return value
}

func hostCall(ctx context.Context, module api.Module, session *callSession, data []byte) int64 {
	var request struct {
		Method string          `json:"method"`
		Params json.RawMessage `json:"params"`
	}
	if err := json.Unmarshal(data, &request); err != nil || request.Method == "" {
		return 0
	}
	result, err := session.host.Call(ctx, session.pluginID, request.Method, request.Params)
	response := map[string]any{}
	if err != nil {
		code := "PLUGIN_WORKER_ERROR"
		message := err.Error()
		if typed, ok := err.(*HostError); ok {
			code = typed.Code
			message = typed.Message
		}
		response["ok"] = false
		response["error"] = map[string]any{"code": code, "message": message}
	} else {
		response["ok"] = true
		response["result"] = result
	}
	body, _ := json.Marshal(response)
	return writeToModule(ctx, module, session, body)
}

func writeToModule(ctx context.Context, module api.Module, session *callSession, body []byte) int64 {
	if session.alloc == nil || module.Memory() == nil {
		return 0
	}
	result, err := session.alloc.Call(ctx, uint64(len(body)))
	if err != nil || len(result) == 0 {
		return 0
	}
	ptr := uint32(result[0])
	if !module.Memory().Write(ptr, body) {
		return 0
	}
	return pack(ptr, uint32(len(body)))
}

func callWithMemory(ctx context.Context, module api.Module, function api.Function, body []byte) (json.RawMessage, error) {
	session := &callSession{}
	_ = session
	alloc := module.ExportedFunction("dv_alloc")
	if alloc == nil {
		return nil, errors.New("plugin does not export dv_alloc")
	}
	result, err := alloc.Call(ctx, uint64(len(body)))
	if err != nil || len(result) == 0 {
		return nil, errors.New("plugin allocation failed")
	}
	ptr := uint32(result[0])
	if module.Memory() == nil || !module.Memory().Write(ptr, body) {
		return nil, errors.New("plugin memory write failed")
	}
	output, err := function.Call(ctx, uint64(ptr), uint64(len(body)))
	if err != nil {
		return nil, err
	}
	if len(output) == 0 {
		return nil, errors.New("plugin returned no data")
	}
	responsePtr, responseLen := unpack(output[0])
	data, ok := module.Memory().Read(responsePtr, responseLen)
	if !ok {
		return nil, errors.New("plugin returned invalid memory range")
	}
	copied := append([]byte{}, data...)
	return json.RawMessage(copied), nil
}

func pack(ptr, size uint32) int64 {
	return int64(ptr)<<32 | int64(size)
}

func unpack(value uint64) (uint32, uint32) {
	return uint32(value >> 32), uint32(value)
}
