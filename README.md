# Cloud Share · Cloudflare 文件分享（D1 + 多存储 S3/R2）

浅蓝主题 · OpenList 风格多存储挂载 · 预览免登录 · 密码仅存环境变量

## 数据模型（OpenList 风格）

**一条「存储」= 一个挂载路径 + 一个存储桶 + 该桶自己的 CDN/签名配置**，可添加多条：

| 分组 | 字段 |
|---|---|
| 挂载 | `mount_path`（如 `/公共`、`/媒体/视频`）、图标、排序、备注、启用 |
| 存储桶 | `endpoint`、`bucket`、`region`、`access_key`、`secret_key`、`path_style`、`root_path`（桶内根路径） |
| 链接 | `cdn_base`、`cdn_enabled`、`sign_expires`（默认 86400）、`force_download` |

首页按 `mount_path` 生成虚拟目录树（层级目录点进去再看到挂载点），卡片只显示 `/` 后面那一段；点挂载点后才真正列桶内文件，并带骨架加载动画。

> 后台不再有独立的「挂载路径」「CDN」标签页：CDN 域名、启用开关、签名有效期全都写在每条存储的表单里，跟桶绑定。此前「挂载路径」标签页点开空白是因为 pane 同时带了 `hidden` 和 `active` 类互相冲突，已整体重构掉。

## 部署

### 1. 建库（必须），导表（可选）
```bash
wrangler d1 create share-db
```
后端在首个 `/api` 请求时会自动执行 `CREATE TABLE IF NOT EXISTS settings/storages` 并插入默认行，**不再需要手动跑 `schema.sql`**；换库或重建库后同样自动初始化。
如需用命令行预先建表，可执行 `wrangler d1 execute share-db --file=./schema.sql --remote`（幂等）。
若 `storages` 为空且旧 `settings` 里填过单桶配置、旧 `mounts` 有记录，后端会自动迁移成多条存储。

### 2. GitHub 集成部署（推荐）
1. **Workers & Pages → Create → Pages → Connect to Git**
2. Settings → Build：
   - Framework preset：**None**
   - Build command：**留空**（不要填 `npx wrangler deploy`）
   - Build output directory：**`public`**
   - **Root directory：留空 / `/`**（填 `public` 会让 `functions/` 失效，`/api/*` 全 404）
3. Settings → Bindings → D1 Databases → Add binding：变量名 **`DB`**
4. Settings → Environment variables：`ADMIN_PASSWORD`（必填）、`SESSION_SECRET`（建议）
5. 改完绑定/变量**重新部署一次**才生效；Production / Preview 两套环境分别配置

> Git 集成时 `wrangler.toml` 里不写 `[[d1_databases]]`，绑定全部走 Dashboard。

### 本地 / 命令行部署
```bash
wrangler pages dev public
wrangler pages deploy public
```

### 快速自检
访问 `https://你的项目.pages.dev/api/site`，正常返回 JSON（含 `site_title`、`storages` 数组）。
- `D1 未绑定` → 变量名不对 / 没重新部署
- 404 或 HTML → Root directory 填错
- `no such table: storages` → 没重新执行 `schema.sql`

## 环境变量（必须）
在 **Pages 项目 → Settings → Variables** 添加，代码与 D1 都不存密码：

| 变量 | 必填 | 说明 |
|---|---|---|
| `ADMIN_PASSWORD` | 是 | 后台密码，未设置无法登录后台 |
| `SESSION_SECRET` | 建议 | 会话签名密钥；不设则用密码派生 |

登录写入 `HttpOnly; Secure; SameSite=Strict` Cookie `cf_share_session`，**有效期 7 天**（token exp 与 Max-Age 均为 604800 秒）。

## 路由与加载
- 点右上角齿轮进入 **`/#/admin`**（hash 路由，刷新可保持后台）；点标题回 `#/`，退出登录也会离开后台
- 未登录直接访问 `/#/admin` 会弹出登录框，登录成功自动进入后台
- 所有异步动作（站点、目录、预览、登录、后台读写、上传、删除、重命名）统一显示**全局转圈遮罩**，目录浏览额外保留骨架屏

## 使用流程
1. 访问站点 → 右上角钥匙图标 → 输入 `ADMIN_PASSWORD`
2. 齿轮进后台（`/#/admin`）→ **添加存储**
3. 填挂载路径（如 `/公共`）、Endpoint/Bucket/Region/AK/SK
   - R2：`https://<account-id>.r2.cloudflarestorage.com`、Region `auto`、勾选 Path-Style
   - 桶内根路径：只分享桶里某个文件夹就填它（如 `public/share`），留空为整桶
4. 同表单里配链接：
   - 勾「启用 CDN 加速」+ 填 CDN 域名 → 优先 CDN 直链
   - 不勾 / 留空 → 自动用 S3 签名链接，有效期默认 1 天，可改秒数
5. 保存后首页立刻出现挂载卡片；可继续添加多个存储（不同桶、不同 CDN、不同有效期）

## CDN 与签名链接逻辑（按每条存储独立生效）
```
预览/下载 → /api/url?storage=ID
  ├─ 该存储 cdn_enabled=1 且 cdn_base 非空 → CDN 直链（公开访问）
  └─ 否则 → S3 预签名 GET（有效期 = 该存储 sign_expires，默认 86400）
```
- 预览带 `inline=1` → `Content-Disposition: inline`；下载 / 强制下载 → `attachment`
- 每次请求都读当前存储配置，CDN 随时启用随时停用，无需重新部署

## API 一览
| 路径 | 鉴权 | 说明 |
|---|---|---|
| `GET /api/site` | 公开 | 站点标题 + 存储挂载列表（脱敏）+ 密码是否已配 |
| `GET /api/list?storage=&path=` | 公开 | 列该存储桶内目录 |
| `GET /api/url?storage=&key=&inline=` | 公开 | CDN / 签名链接 |
| `GET /api/text?storage=&key=` | 公开 | 文本预览（≤512KB） |
| `POST /api/login`、`/logout`、`GET /api/me` | 公开 | Cookie 会话 |
| `POST /api/upload-url` | 登录 | `{storage,prefix,name,contentType}` → 返回**预签名 PUT URL**（`X-Amz-Signature` 在 query，有效期 3600s） |
| `POST /api/upload?storage=&prefix=` | 登录 | 代理回退：请求体为**文件原始字节**（非 FormData），`X-File-Name` 传编码后的文件名，Worker 用预签名 PUT URL 转发到 S3 |

### 上传为什么用预签名 URL
之前服务端用 `Authorization` 头做 SigV4 PUT，经过多层 CDN/代理时该头可能被剥离或改写，S3 收到无签名请求直接返回 `403 AccessDenied`。改为预签名后**签名在 query string**，不受请求头改写影响。

流程：
```
前端 → POST /api/upload-url  （拿预签名 PUT URL）
     → PUT {URL} 直传 S3（原始字节，不经 Worker）
     → 若 CORS / 403 / 网络失败 → 自动回退 POST /api/upload 由 Worker 代 PUT
```
中文长文件名保留（后端编码进签名 URL 的 path）。想让直传生效，需在桶上开 CORS（R2 示例）：
```json
[{"AllowedOrigins":["https://你的域名"],"AllowedMethods":["GET","PUT","HEAD"],"AllowedHeaders":["*"],"ExposeHeaders":["ETag"],"MaxAgeSeconds":3600}]
```
不开也能用，只是走代理回退。若代理仍返回 `403 AccessDenied`，说明 API Token 没有写权限，需在 R2 → Manage R2 API Tokens 重建并选 **Object Read & Write**。
| `POST /api/rename` | 登录 | `{storage,key,name}` |
| `POST /api/delete` | 登录 | `{storage,key}` |
| `GET /api/config`、`POST /api/config` | 登录 | 站点标题 |
| `GET/POST /api/storages`、`PUT/DELETE /api/storages/:id` | 登录 | 存储 CRUD（不回显密钥原文） |

## testindex 演示站
`demo/index.html` 是纯前端演示，不连 D1/S3，内置 5 条模拟「存储」，同样展示挂载路径虚拟目录树、骨架加载、SVG 图标、手机适配、登录后高级按钮：
```bash
wrangler pages deploy demo --project-name=testindex
```
后台面板展示每条存储的挂载路径、桶、CDN/签名配置（任意密码可登录）。

## 注意
- CDN 直链是公开访问，启用前确认桶/域名权限；R2 自定义域是免费加速首选
- 重命名 = 复制 + 删源，大对象会慢；删除只删该 key，不递归删目录
- 后台密码改动后旧会话不会立即失效，除非同时更换 `SESSION_SECRET`
