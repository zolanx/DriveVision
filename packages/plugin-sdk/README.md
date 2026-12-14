# @drivevision/plugin-sdk

第三方 worker 插件 SDK。插件通过 stdin/stdout 与宿主进行 JSON-RPC 2.0 通信，stdout 只用于协议消息，日志请使用 `console.error`。

## 最小示例

```js
import { createWorkerServer } from "@drivevision/plugin-sdk";

const server = createWorkerServer({
  methods: {
    "plugin.initialize": async (params) => ({
      pluginId: "my-plugin",
      manifest: params.manifest
    }),
    "demo.echo": async (params) => ({ value: params.value }),
    "demo.host": async (params, request, context) =>
      context.host.call("cloudAccounts.list", params)
  }
});

server.start();
```

## 协议

- 编码：一行一个 JSON-RPC 2.0 消息，使用 UTF-8。
- 宿主调用：`{"jsonrpc":"2.0","id":1,"method":"demo.echo","params":{}}`。
- 插件响应：`{"jsonrpc":"2.0","id":1,"result":{}}` 或 `{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"..."}}`。
- 未实现的方法返回 `-32601`。
- 请求无 `id` 时按通知处理，不返回响应。
- 插件抛出的异常会转换为 JSON-RPC 错误；`PluginSdkError` 可携带自定义错误码和 `data`。
- 插件调用宿主使用 `context.host.call(method, params)`；宿主按清单权限执行并返回结果。
- 当前宿主开放 `storage.*`、`secrets.*`、`logger.write`、`http.request`、`metadata.*`、`subscriptions.*`、`notifications.emit`、`audit.record`，以及 `cloudAccounts.list`、`cloudAccounts.request`、`cloudAccounts.updateCredential` 和 `cloudAccounts.login.start/request/state.get/state.set/complete`；登录状态保存在宿主登录会话中，worker 重启后仍可继续轮询。请求代理和登录流程都不会把已保存的明文凭据返回给 worker。
- `cloudAccounts.request` 和 `cloudAccounts.login.request` 可传 `followRedirects: true`，由宿主最多跟 5 跳；每一跳重新校验 HTTPS、域名白名单和私网解析，跨域时剥离认证头。
- 宿主拒绝时返回 `PluginSdkError`，`data.code` 为宿主错误码，例如 `PLUGIN_UNAUTHORIZED` 或 `PLUGIN_HTTP_BLOCKED`。

## 宿主能力

任务插件通过 `context.host.call` 使用平台能力，不需要直接连接数据库：

| 方法 | 说明 |
| --- | --- |
| `storage.get/set/delete/list/clear/usage` | 插件 KV，按插件 ID 隔离 |
| `secrets.get/set/delete/list` | 加密密钥 |
| `logger.write` | 带插件作用域的日志 |
| `http.request` | 清单 `network` 白名单内的 HTTPS 请求 |
| `metadata.search/detail/season` | 清单 `metadataSources` 内的元数据来源 |
| `subscriptions.find/ensureMovie/ensureTv` | 幂等创建订阅 |
| `notifications.emit` | 发送 `plugin.run_finished` 通知 |
| `audit.record` | 写插件审计 |

`http.request` 返回 `{ status, headers, body }`；`storage.get` 返回 `{ key, value, createdAt, updatedAt }` 或 `null`。`cloudAccounts.*` 只对声明 `cloudClient: true` 的插件开放。

## 生命周期

宿主启动 worker 后首先调用 `plugin.initialize`，参数包含插件清单和配置。初始化失败、单次 RPC 超时或进程崩溃时，宿主终止进程；下一次调用重新启动 worker。
