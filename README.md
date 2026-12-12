# 盘影 DriveVision

DriveVision ( 盘影 ) 是基于 AI Agent 的自托管网盘影音自动化工具。

## 功能

- 发现：TMDB、豆瓣热门内容与作品详情。
- 搜索：通过元数据源搜索影视信息。
- 订阅：电影、剧集订阅。
- 巡检：定时执行资源搜索、转存、整理、STRM、通知。
- STRM：STRM 生成与播放代理。
- 通知：自定义通知渠道。
- 元数据：自定义元数据源。
- 模型：内置 Kilo 免费模型；可自定义模型API。

## 网盘

- 115：支持
- 夸克：支持
- UC：支持
- 光鸭：暂未支持
- 天翼：暂未支持
- 123：暂未支持

## 通知渠道

系统通知：支持

企业微信：支持消息推送机器人

## 元数据源

- TMDB：支持搜索和订阅
- 豆瓣：支持搜索，暂不支持订阅。

## 快速开始（Docker Hub）

需要 Docker 和 Docker Compose。

1. 新建 `compose.yaml`，写入以下内容（不需要 `.env` 文件）

```yaml
services:
  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: drivevision
      POSTGRES_USER: drivevision
      POSTGRES_PASSWORD: "REPLACE_WITH_DATABASE_PASSWORD"
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U drivevision -d drivevision"]
      interval: 5s
      timeout: 5s
      retries: 20

  app:
    image: zolanx/drivevision:latest
    restart: unless-stopped
    extra_hosts:
      - "host.docker.internal:host-gateway"
    environment:
      DATABASE_URL: "postgresql://drivevision:REPLACE_WITH_DATABASE_PASSWORD@postgres:5432/drivevision"
      NODE_ENV: production
      ADMIN_USERNAME: admin
      ADMIN_PASSWORD: "REPLACE_WITH_LONG_RANDOM_ADMIN_PASSWORD"
      SESSION_COOKIE_SECURE: "false"
      CREDENTIAL_ENCRYPTION_KEY: "REPLACE_WITH_64_HEX_CREDENTIAL_ENCRYPTION_KEY"
    volumes:
      - ./logs:/app/logs
      - ./plugins/third-party:/app/plugins/third-party
    ports:
      - "3000:3000"
    healthcheck:
      test:
        [
          "CMD",
          "node",
          "-e",
          "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
        ]
      interval: 30s
      timeout: 5s
      retries: 5
    depends_on:
      postgres:
        condition: service_healthy

volumes:
  postgres_data:
```

2. 将 `REPLACE_WITH_DATABASE_PASSWORD`、`REPLACE_WITH_LONG_RANDOM_ADMIN_PASSWORD` 和 `REPLACE_WITH_64_HEX_CREDENTIAL_ENCRYPTION_KEY` 替换为实际值。数据库密码在配置中出现两次，需要同时替换。
3. 拉取镜像

```bash
docker compose -f compose.yaml pull
```

4. 启动

```bash
docker compose -f compose.yaml up -d
```

5. 打开 `http://localhost:3000`

`CREDENTIAL_ENCRYPTION_KEY` 必须是 64 位十六进制字符串，可用以下命令生成：

```bash
docker run --rm node:24-alpine node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

数据库密码会拼进 `DATABASE_URL`，建议只使用字母和数字。`compose.yaml` 包含明文密码，不要提交到 Git。

数据库迁移会在应用容器启动时自动执行。日志写入 `./logs`；默认保留 10 份，每份 5 MB。

## 技术栈

- Next.js 16 + React 19 + TypeScript
- Node.js 24+ + npm workspaces
- PostgreSQL 16
- Vitest 4
- Docker Compose

## 参考项目

- [MoviePilot](https://github.com/jxxghp/MoviePilot)
- [p115client](https://github.com/ChenyangGao/p115client)
- [OpenList](https://github.com/OpenListTeam/OpenList)
- [pansou-web](https://github.com/fish2018/pansou-web)

