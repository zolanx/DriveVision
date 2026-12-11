# sample-cloud-client

第三方网盘客户端示例包，用于验证：

- `manifest.json` v2 校验。
- 未签名 `.zip` 上传安装。
- SHA-256 完整性记录。
- 后续 worker JSON-RPC 和宿主凭据代理。

宿主调用示例：

```js
const response = await context.host.call("cloudAccounts.request", {
  accountId,
  url: "https://api.example.com/api/files",
  method: "POST",
  headers: { "content-type": "application/json" },
  body: "{}",
  auth: { mode: "cookie" }
});
```

插件只收到网盘响应，不会收到 `cloud_account` 中保存的明文凭据。

本示例不包含签名文件，也不要求域名或 TLS 证书。安装前需要在插件页开启开发者模式。
