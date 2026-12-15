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
- 光鸭：支持
- 天翼：支持
- 123：支持

## 通知渠道

系统通知：支持

企业微信：支持消息推送机器人

## 元数据源

- TMDB：支持搜索和订阅
- 豆瓣：支持搜索、详情和订阅；豆瓣剧集订阅时会匹配 TMDB 解析季与分集。

## 本地开发

需要 Node.js 24+ 和可用的 PostgreSQL。

1. 运行 `npm install`
2. 运行 `npm run db:migrate`
3. 运行 `npm run dev`
4. 打开 `http://localhost:3000`

首次运行会生成 `config/local.json`，并在终端打印一次管理员密码。默认数据库地址是 `postgresql://drivevision:drivevision@localhost:5432/drivevision`，可在配置文件中修改。字段示例见 `config/example.json`；它只用于查看字段，密码和密钥为空，不要直接复制。`config/local.json` 不进入 Git。

同名环境变量优先于配置文件，Docker 部署仍可只使用环境变量。只生成配置、不迁移数据库时运行 `npm run config:init`。

## 快速开始（Docker Hub）

需要 Docker 和 Docker Compose。

1. 创建 `compose.yaml`，并替换管理员密码和加密密钥。无需 `.env` 文件，也可以直接通过同名环境变量注入配置。

```yaml
services:
  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: drivevision
      POSTGRES_USER: drivevision
      POSTGRES_PASSWORD: drivevision
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U drivevision -d drivevision"]
      interval: 5s
      timeout: 5s
      retries: 20

  app:
    image: zolanx/drivevision:latest
    container_name: drivevision
    restart: unless-stopped
    extra_hosts:
      - "host.docker.internal:host-gateway"
    environment:
      TZ: "Asia/Shanghai"
      DATABASE_URL: "postgresql://drivevision:drivevision@postgres:5432/drivevision"
      ADMIN_USERNAME: "替换为你的用户名"
      ADMIN_PASSWORD: "替换为你的密码"
      SESSION_COOKIE_SECURE: "false"
      CREDENTIAL_ENCRYPTION_KEY: "替换为随机字符串"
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

2. 拉取镜像

```bash
docker compose -f compose.yaml pull
```

4. 启动

```bash
docker compose -f compose.yaml up -d
```

5. 打开 `http://localhost:3000`



## 参考项目

- [MoviePilot：功能与 UI 参考](https://github.com/jxxghp/MoviePilot)
- [mediary-scout：功能与 UI 参考](https://github.com/fancydirty/mediary-scout)
- [p115client：115 API 参考](https://github.com/ChenyangGao/p115client)
- [OpenList：STRM 参考](https://github.com/OpenListTeam/OpenList) 

