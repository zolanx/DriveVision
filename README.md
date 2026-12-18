# 盘影 DriveVision

DriveVision（盘影）是基于 AI Agent 的自托管网盘影音自动化工具。1.0 起后端由 Go 重写，前端编译为静态文件并内嵌到单个二进制中，默认使用 SQLite，可选 PostgreSQL。

## 功能

- 发现：TMDB、豆瓣热门内容与作品详情。
- 搜索：通过元数据源搜索影视信息。
- 订阅：电影、剧集订阅。
- 巡检：模型候选决策、多候选重试、缺集核对、转存入库。
- STRM：STRM 生成与播放代理。
- 通知：系统通知、企业微信机器人、自定义渠道。
- 插件：内置 Go 适配层与第三方 WASM 双轨，插件 UI 由宿主沙箱托管。
- 模型：内置 Kilo 免费模型；可自定义 OpenAI 兼容模型。

## 网盘

- 115、夸克、UC、123、天翼、光鸭。

## 技术栈

- Go 1.27 + `net/http`，单二进制部署。
- React + Vite，构建产物嵌入 Go 二进制。
- SQLite（默认）或 PostgreSQL，GORM 双库适配。
- REST API；插件运行在 wazero WASM 沙箱，插件界面通过 iframe 加载。
- 参考镜像约 43 MB，空闲 RSS 约 11 MiB。

## 快速开始（Docker Compose + PostgreSQL）

需要 Docker 与 Docker Compose。

1. 复制 `.env.example` 为 `.env`，替换数据库密码。`ADMIN_*` 可留空，首次启动会创建 `admin` 并打印随机密码：

```dotenv
POSTGRES_DB=drivevision
POSTGRES_USER=drivevision
POSTGRES_PASSWORD=CHANGEME_DB
DATABASE_URL=postgresql://drivevision:CHANGEME_DB@postgres:5432/drivevision
ADMIN_USERNAME=admin
ADMIN_PASSWORD=CHANGEME_ADMIN
SESSION_COOKIE_SECURE=false
```

`.env` 是可选的：也可以直接通过 shell 环境变量或 `docker compose --env-file <path>` 传入上述变量，其中 `POSTGRES_PASSWORD` 必填。

2. 启动：

```bash
docker compose -f docker-compose.release.yml up -d
```

3. 打开 `http://localhost:8080`。首次启动会创建管理员；如果未设置 `ADMIN_PASSWORD`，随机密码只在启动日志打印一次。`DATA_DIR/secret.key` 会自动生成，必须和数据库一起备份。

## 快速开始（SQLite 单容器）

```bash
docker run -d --name drivevision -p 8080:8080 \
  -e ADMIN_PASSWORD=CHANGEME_ADMIN \
  -e SESSION_COOKIE_SECURE=false \
  -v drivevision_data:/data \
  zolanx/drivevision:latest
```

`ADMIN_*` 只在数据库还没有用户时生效。之后修改密码用：

```bash
docker exec -it drivevision drivevision reset-password
```

## 配置

环境变量优先于 `CONFIG_PATH` 指向的 JSON 配置文件。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `ADDR` | `:8080` | 监听地址 |
| `DATA_DIR` | `./data` | SQLite、密钥、日志和插件目录 |
| `DATABASE_URL` | 空 | PostgreSQL 连接串；为空时使用 `DATA_DIR/drivevision.db` |
| `ADMIN_USERNAME` | `admin` | 仅首次初始化使用；数据库已有用户时忽略 |
| `ADMIN_PASSWORD` | 随机生成 | 仅首次初始化使用；未设置时启动日志会打印一次 |
| `SESSION_COOKIE_SECURE` | `false` | 走 HTTPS 时设为 `true` |
| `API_TOKEN` | 自动生成 | 本地/桌面 Bearer 令牌；未设置时生成 `DATA_DIR/api-token`（0600） |
| `TZ` | `Asia/Shanghai` | 时区 |
| `CONFIG_PATH` | 空 | 可选 JSON 配置文件路径 |

管理员密码用 bcrypt 存数据库。`DATA_DIR/secret.key` 自动生成，用于加密网盘凭据、通知配置和插件密钥；丢失后这些数据无法解密。日志固定写入 `DATA_DIR/logs/drivevision.log`，插件固定安装到 `DATA_DIR/plugins`，代理在设置页配置。

忘记密码：

```bash
drivevision reset-password --username admin
```

## 本地开发

需要 Go 1.27+ 和 Node.js 24+。

Windows PowerShell 一键启动（推荐）：

```powershell
.\scripts\dev.ps1
```

脚本会在两个 PowerShell 窗口分别启动：

- 后端 `http://localhost:8080`
- 前端 `http://localhost:5173`，Vite 把 `/api` 代理到 `8080`

分别启动：

```powershell
.\scripts\dev-backend.ps1
.\scripts\dev-frontend.ps1
```

常用参数：

```powershell
.\scripts\dev.ps1 -NoBrowser
.\scripts\dev-backend.ps1 -Port 8081
.\scripts\dev-frontend.ps1 -Port 5174 -BackendPort 8081 -Install
```

如果执行策略拦截脚本：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\dev.ps1
```

手动启动：

```bash
cd web
npm ci
npm run dev
```

```bash
go run ./cmd/drivevision serve
```

默认访问 `http://localhost:5173`；单独打开后端 `http://localhost:8080` 时使用内嵌静态文件。数据写入 `./data`。

构建与测试：

```bash
make build
go test ./...
go vet ./...
```

## 数据库迁移

同一套表结构支持 SQLite 与 PostgreSQL。跨库导入：

```bash
drivevision import --from ./data/drivevision.db --to "postgresql://user:CHANGEME_DB@host:5432/drivevision" --dry-run
drivevision import --from ./data/drivevision.db --to "postgresql://user:CHANGEME_DB@host:5432/drivevision" --force --report import-report.json
```

`--dry-run` 不创建目标库、不写入；`--force` 会清空目标库同名表后导入。

## 桌面端

桌面壳规划在 1.1，复用同一 Go 服务与静态前端；当前版本以 Docker 与单二进制为主。

## 参考项目

- [MoviePilot：功能与 UI 参考](https://github.com/jxxghp/MoviePilot)
- [magpie：插件与桌面架构参考](https://github.com/yetone/magpie)
- [mediary-scout：功能与 UI 参考](https://github.com/fancydirty/mediary-scout)
- [p115client：115 API 参考](https://github.com/ChenyangGao/p115client)
- [OpenList：STRM 参考](https://github.com/OpenListTeam/OpenList)
