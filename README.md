# 盘影 DriveVision

自托管的影视发现、订阅、巡检与多品牌网盘入库工具。

> 本仓库在 GitHub 上是只读镜像。代码开发在私有 Gitea 仓库进行；这里只接收 issues，不接收 PR。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 功能

- TMDB 热门发现、搜索、作品/季详情和订阅。
- 115、夸克、UC 网盘账号接入；同一品牌支持多个账号。
- PanSou、聚影资源搜索，跨品牌候选归一化、去重和死链记录。
- 巡检五阶段：元数据准备、缺集判定、搜索与账号规划、转存与入库验证、覆盖核对与整理。
- 媒体库、媒体整理、任务停止、日志和手动重新核对。
- 元数据缓存、重试调度、超前集、字幕语言和片源偏好。
- STRM 生成、播放地址和夸克转码兼容模式。
- 站内通知、企业微信群机器人和通知投递记录。
- 插件平台：内置/第三方 worker 插件、能力注册、私有数据、只读数据视图和审计。
- 豆瓣想看插件、豆瓣元数据源和按季自动订阅。
- 设置页覆盖巡检、媒体库、STRM、模型、资源、通知、元数据和系统。

当前 115、夸克、UC 适配器可用；光鸭、天翼、123 显示“待接入”。115 扫码、磁力、ED2K 和字幕外链尚未接入。

## 技术栈

- Next.js 16 + React 19 + TypeScript
- Node.js 24+ + npm workspaces
- PostgreSQL 16
- Vitest 4
- Docker Compose

## 快速开始（Docker Hub）

需要 Docker 和 Docker Compose。

1. 复制 `.env.example` 为 `.env`
2. 修改 `ADMIN_PASSWORD` 和 `CREDENTIAL_ENCRYPTION_KEY`
3. 拉取镜像

```bash
docker compose -f docker-compose.release.yml pull
```

4. 启动

```bash
docker compose -f docker-compose.release.yml up -d
```

5. 打开 `http://localhost:3000`

数据库迁移会在应用容器启动时自动执行。日志写入 `./logs`；默认保留 10 份，每份 5 MB。

### 镜像标签

| 标签 | 用途 |
| --- | --- |
| `0.3.0` | 当前精确版本 |
| `0.3` | 当前次版本的最新补丁 |
| `latest` | 最新稳定版 |

镜像支持 `linux/amd64` 和 `linux/arm64`。

## 本地开发

需要 Node.js 24+ 和 PostgreSQL 16+。

1. 复制 `.env.example` 为 `.env`
2. 填写 `ADMIN_PASSWORD`、`CREDENTIAL_ENCRYPTION_KEY`，并让 `DATABASE_URL` 指向本机 PostgreSQL
3. 安装依赖

```bash
npm ci
```

4. 执行迁移

```bash
npm run db:migrate
```

5. 启动开发服务器

```bash
npm run dev
```

6. 打开 `http://localhost:3000`

功能验证直接运行 `npm run dev`；没有可用 PostgreSQL 时停止验证，不要用应用容器替代本地启动。

## 本地检查

首次克隆后安装 Git hook：

```bash
npm run hooks:install
```

发布前运行：

```bash
npm run check
```

`npm run check` 会检查 Git hook、Dockerfile workspace 清单、核心测试和生产构建。GitHub Actions 额外在 `main` 上运行 Dockerfile 清单检查、测试和构建，并在 `v*` tag 上发布 Docker 镜像。

## 目录

```text
apps/                 Web 应用
packages/             core、db、plugin-sdk
plugins/builtin/      内置插件
plugins/third-party/  第三方插件挂载目录
bundled-plugins/      内置插件构建产物
examples/             插件示例
scripts/              构建、检查、启动脚本
docker-compose.yml    本地构建部署
docker-compose.release.yml  预构建镜像部署
```

## 配置

- 管理员账号来自 `ADMIN_USERNAME` / `ADMIN_PASSWORD`。
- `CREDENTIAL_ENCRYPTION_KEY` 必须是 64 位十六进制字符串。
- 元数据源、模型、PanSou、聚影、通知和访问域名登录后在设置页配置，保存在 PostgreSQL。
- 不要把 `.env`、访问 token、Cookie 或密钥提交到仓库。

## 问题反馈

使用 [GitHub Issues](https://github.com/zolanx/DriveVision/issues) 报告 bug。GitHub 是只读镜像，不接受 Pull Request；修复会在私有代码仓库完成并同步到镜像。

## 许可证

[MIT](LICENSE)，版权人 `DriveVision contributors`。

