# Contributing

## 代码贡献

本 GitHub 仓库是只读镜像，**不接收 Pull Request**。代码开发和发布在私有 Gitea 仓库完成，修复和功能变更会同步到本镜像。

请不要在 GitHub 提交代码补丁；PR 会被关闭。需要反馈问题时，请使用 [GitHub Issues](https://github.com/zolanx/DriveVision/issues)。

## 问题反馈

- 使用 bug report 模板，写清版本、环境、复现步骤、预期结果和实际结果。
- 不要粘贴 `.env`、Cookie、API Key、访问 token、网盘账号密码或完整日志中的敏感信息。
- 安全问题不要公开提交 issue；先在 issue 中说明“需要私密渠道”，不要贴利用细节。

## 本地运行

需要 Node.js 24+ 和 PostgreSQL 16+。

```bash
npm ci
cp .env.example .env
npm run db:migrate
npm run dev
```

功能验证直接运行 `npm run dev`。没有可用 PostgreSQL 时停止验证，不要用应用容器替代本地启动。

## 检查

首次克隆后：

```bash
npm run hooks:install
```

提交前：

```bash
npm run check
```

`npm run check` 包含 Git hook 检查、Dockerfile workspace 清单、核心测试和生产构建。检查未通过时不要推送或发布。

## 许可

提交到本项目的代码按 [MIT](LICENSE) 许可；本项目不接受外部 PR，因此不涉及外部贡献者的版权转让。

