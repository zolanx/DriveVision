# 盘影 DriveVision

盘影（DriveVision）是一款使用 AI Agent 辅助决策的自托管网盘影视自动化工具。

## 功能

- 发现：TMDB、豆瓣热门内容、条件探索与作品详情。
- 搜索：通过元数据源搜索影视信息。
- 订阅：电影、剧集订阅。
- 巡检：模型候选决策、多候选重试、缺集核对、转存入库。
- STRM：STRM 生成与播放代理。
- 通知：系统通知、企业微信机器人、自定义渠道。

## 网盘

- 115、夸克、UC、123、天翼、光鸭。

## 使用 Docker 部署

需要 Docker 与 Docker Compose。

### 1. 单独部署盘影，使用已有的盘搜服务

启动后打开 `http://localhost:8080`，在「设置 → 资源 → 盘搜」中把地址改成盘搜的实际访问地址。

```yaml
services:
  drivevision:
    image: zolanx/drivevision:latest
    container_name: drivevision
    restart: unless-stopped
    environment:
      TZ: Asia/Shanghai
      DATA_DIR: /data
      ADDR: ":8080"
      # 默认使用SQLite，可选择使用已有 postgres
      # DATABASE_URL: "postgresql://账号:密码@IP:5432/数据库名"
      ADMIN_USERNAME: admin  # 管理员账号
      ADMIN_PASSWORD: CHANGEME_ADMIN # 管理员密码，首次启动前修改
    volumes:
      - ./drivevision_data:/data
    ports:
      - "8080:8080"
```

### 2. 盘搜 + 盘影

启动后打开 `http://localhost:8080`，在「设置 → 资源 → 盘搜」中把地址改成 `http://pansou:8888`。

```yaml
services:
  pansou:
    image: ghcr.io/fish2018/pansou:latest
    container_name: pansou
    restart: unless-stopped
    environment:
      PORT: "8888"
      CACHE_ENABLED: "true"
      CACHE_PATH: /app/data/cache
      LOG_PATH: /app/data/logs
      # 插件配置（镜像已包含推荐插件，如需自定义可取消注释并修改）
      ENABLED_PLUGINS: "dyyjpro,duoduo,feikuai,gaoqing888,gying,hdmoli,haitunsou,hunhepan,ikantv,jutoushe,kkv,libvio,lingjisp,lou1,melost,meitizy,miosou,nyaa,ouge,panlian,pansearch,qqpd,quark4k,quarksoo,quarktv,sousou,thepiratebay,ting77,wanou,weibo,xb6v,xiaokupan,xiaozhang,xiaoyu,yunso,yunsou,zlxapp,zxzj,rrbt,quarkres,diduan,huban,labi,muou,shandian,zhizhen,clxiong,cyg,jsnoteclub,duanjuw,dyyj,nsgame,cldi,clmao,susu,u3c3,5266ys,dygang,leso,btbtlb,kpkuang,aipan,sopanya,hjzhencai,pan365,buerchen,erxiaopan,woniu"
      # Telegram频道配置（镜像已包含这些默认频道，如需自定义可取消注释）
      CHANNELS: "tgsearchers7,Aliyun_4K_Movies,yunpanx,yp123pan,yunpanxunlei,tianyifc,peccxinpd,gotopan,PanjClub,baicaoZY,MCPH02,MCPH03,bdwpzhpd,Q66Share,ucwpzy,shareAliyun,Quark_Movies,XiangxiuNBB,ucquark,xx123pan,yingshifenxiang123,zyfb123,Lsp115,taoxgzy,Channel_Shares_115,vip115hot,wp123zy,yunpan139,yunpan189,yunpanuc,yydf_hzl,leoziyuan,yoyokuakeduanju,TG654TG,QukanMovie,yeqingjie_GJG666,movielover8888_film3,Baidu_netdisk,D_wusun,FLMdongtianfudi,KaiPanshare,rjyxfx,PikPak_Share_Channel,newproductsourcing,QuarkFree,yunpanNB,kkdj001,xxzlzn,pxyunpanxunlei,jxwpzy,kuakedongman,xiangnikanj,solidsexydoll,guoman4K,zdqxm,kduanju,cilidianying,CBduanju,SharePanFilms,dzsgx,BooksRealm,douerpan,Netdisk_Movies,yunpanquark,ciliziyuanku,jzmm_123pan,wpan8,mqte5,regengguangya,regeng115,regeng123,yy80986098,pan_guangya,guangyapan_episode,guangya_hdhive,guangyapindao,quark_res,domgmingapk,dianying4k,tgbokee,ucshare,gokuapan,WFYSFX03,gimy100,gimy115iso,fcij5,xvth5,xuexiziliaobaibaoku,phzvip,jdbigdiscount,youxigs,zhoulanziyuan,seedhub_pro,jnjy_5,xxziliao,wpzyk,ruanjianfenxiang77,jpnd5,XunLeiPinDao,a123fxme,WPpindao,kuyupan,djya5,zh_vip,gdsharing,guangyaya2026,alyp_17362,baidyunpan,yunpans,rbzhwpzy,Panzi88com"
    volumes:
      - ./pansou_data:/app/data
    ports:
      - "8888:8888"
    healthcheck:
      test: ["CMD", "wget", "-q", "--spider", "http://localhost:8888/api/health"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 10s

  drivevision:
    image: zolanx/drivevision:latest
    container_name: drivevision
    restart: unless-stopped
    environment:
      TZ: Asia/Shanghai
      DATA_DIR: /data
      ADDR: ":8080"
      # 默认使用SQLite，可选择使用已有 postgres
      # DATABASE_URL: "postgresql://账号:密码@IP:5432/数据库名"
      ADMIN_USERNAME: admin  # 管理员账号
      ADMIN_PASSWORD: CHANGEME_ADMIN # 管理员密码，首次启动前修改
    volumes:
      - ./drivevision_data:/data
    ports:
      - "8080:8080"
    depends_on:
      pansou:
        condition: service_healthy
```

### 3. 盘搜 + 盘影 + PostgreSQL

盘影使用 PostgreSQL。启动后打开 `http://localhost:8080`，在「设置 → 资源 → 盘搜」中把地址改成 `http://pansou:8888`。

```yaml
services:
  postgres:
    image: postgres:16-alpine
    container_name: drivevision-postgres
    restart: unless-stopped
    environment:
      POSTGRES_DB: drivevision
      POSTGRES_USER: drivevision
      POSTGRES_PASSWORD: drivevision
    volumes:
      - ./postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U drivevision -d drivevision"]
      interval: 5s
      timeout: 5s
      retries: 20

  pansou:
    image: ghcr.io/fish2018/pansou:latest
    container_name: pansou
    restart: unless-stopped
    environment:
      PORT: "8888"
      CACHE_ENABLED: "true"
      CACHE_PATH: /app/data/cache
      LOG_PATH: /app/data/logs
      # 插件配置（镜像已包含推荐插件，如需自定义可取消注释并修改）
      ENABLED_PLUGINS: "dyyjpro,duoduo,feikuai,gaoqing888,gying,hdmoli,haitunsou,hunhepan,ikantv,jutoushe,kkv,libvio,lingjisp,lou1,melost,meitizy,miosou,nyaa,ouge,panlian,pansearch,qqpd,quark4k,quarksoo,quarktv,sousou,thepiratebay,ting77,wanou,weibo,xb6v,xiaokupan,xiaozhang,xiaoyu,yunso,yunsou,zlxapp,zxzj,rrbt,quarkres,diduan,huban,labi,muou,shandian,zhizhen,clxiong,cyg,jsnoteclub,duanjuw,dyyj,nsgame,cldi,clmao,susu,u3c3,5266ys,dygang,leso,btbtlb,kpkuang,aipan,sopanya,hjzhencai,pan365,buerchen,erxiaopan,woniu"
      # Telegram频道配置（镜像已包含这些默认频道，如需自定义可取消注释）
      CHANNELS: "tgsearchers7,Aliyun_4K_Movies,yunpanx,yp123pan,yunpanxunlei,tianyifc,peccxinpd,gotopan,PanjClub,baicaoZY,MCPH02,MCPH03,bdwpzhpd,Q66Share,ucwpzy,shareAliyun,Quark_Movies,XiangxiuNBB,ucquark,xx123pan,yingshifenxiang123,zyfb123,Lsp115,taoxgzy,Channel_Shares_115,vip115hot,wp123zy,yunpan139,yunpan189,yunpanuc,yydf_hzl,leoziyuan,yoyokuakeduanju,TG654TG,QukanMovie,yeqingjie_GJG666,movielover8888_film3,Baidu_netdisk,D_wusun,FLMdongtianfudi,KaiPanshare,rjyxfx,PikPak_Share_Channel,newproductsourcing,QuarkFree,yunpanNB,kkdj001,xxzlzn,pxyunpanxunlei,jxwpzy,kuakedongman,xiangnikanj,solidsexydoll,guoman4K,zdqxm,kduanju,cilidianying,CBduanju,SharePanFilms,dzsgx,BooksRealm,douerpan,Netdisk_Movies,yunpanquark,ciliziyuanku,jzmm_123pan,wpan8,mqte5,regengguangya,regeng115,regeng123,yy80986098,pan_guangya,guangyapan_episode,guangya_hdhive,guangyapindao,quark_res,domgmingapk,dianying4k,tgbokee,ucshare,gokuapan,WFYSFX03,gimy100,gimy115iso,fcij5,xvth5,xuexiziliaobaibaoku,phzvip,jdbigdiscount,youxigs,zhoulanziyuan,seedhub_pro,jnjy_5,xxziliao,wpzyk,ruanjianfenxiang77,jpnd5,XunLeiPinDao,a123fxme,WPpindao,kuyupan,djya5,zh_vip,gdsharing,guangyaya2026,alyp_17362,baidyunpan,yunpans,rbzhwpzy,Panzi88com"
    volumes:
      - ./pansou_data:/app/data
    ports:
      - "8888:8888"
    healthcheck:
      test: ["CMD", "wget", "-q", "--spider", "http://localhost:8888/api/health"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 10s

  drivevision:
    image: zolanx/drivevision:latest
    container_name: drivevision
    restart: unless-stopped
    environment:
      TZ: Asia/Shanghai
      DATA_DIR: /data
      ADDR: ":8080"
      DATABASE_URL: "postgresql://drivevision:drivevision@postgres:5432/drivevision"
      ADMIN_USERNAME: admin
      ADMIN_PASSWORD: CHANGEME_ADMIN # 首次启动前修改
      SESSION_COOKIE_SECURE: "false"
    volumes:
      - ./drivevision_data:/data
    ports:
      - "8080:8080"
    depends_on:
      postgres:
        condition: service_healthy
      pansou:
        condition: service_healthy
```

## 配置


| 变量                      | 默认值             | 说明                                          |
| ----------------------- | --------------- | ------------------------------------------- |
| `ADDR`                  | `:8080`         | 监听地址                                        |
| `DATA_DIR`              | `./data`        | SQLite、密钥、日志和插件目录                           |
| `DATABASE_URL`          | 空               | PostgreSQL 连接串；为空时使用SQLite                  |
| `ADMIN_USERNAME`        | `admin`         | 仅首次初始化使用；数据库已有用户时忽略                         |
| `ADMIN_PASSWORD`        | 随机生成            | 仅首次初始化使用；未设置时启动日志会打印一次                      |
| `SESSION_COOKIE_SECURE` | `false`         | 走 HTTPS 时设为 `true`                          |
| `API_TOKEN`             | 自动生成            | Bearer 令牌；未设置时生成 `DATA_DIR/api-token`（0600） |
| `TZ`                    | `Asia/Shanghai` | 时区                                          |



## 安全相关

首次启动会用 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 创建管理员，只在数据库还没有用户时生效，未设置 `ADMIN_PASSWORD` 时随机密码在启动日志打印一次。首次启动时自动生成`DATA_DIR/secret.key` 加密文件，备份时必须和数据库一起备份。`secret.key` 用于加密网盘凭据、通知配置和插件密钥；丢失后这些数据无法解密。



重置管理员密码：

```bash
docker exec -it drivevision drivevision reset-password --username admin
```

## 开发与发布

发版流程见 [RELEASING.md](RELEASING.md)。

## 参考项目

- [MoviePilot：功能与 UI 参考](https://github.com/jxxghp/MoviePilot)
- [magpie：插件架构参考](https://github.com/yetone/magpie)
- [mediary-scout：功能与 UI 参考](https://github.com/fancydirty/mediary-scout)
- [p115client：115 API 参考](https://github.com/ChenyangGao/p115client)
- [OpenList：STRM 参考](https://github.com/OpenListTeam/OpenList)
