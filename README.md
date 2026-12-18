# Cloud Share · Cloudflare 文件分享（D1 + S3/R2）

浅蓝主题 · OpenList 风格挂载 · 预览免登录 · 密码仅存环境变量（代码无默认密码）

## 目录
- [特性](#特性)
- [部署](#部署)
- [环境变量（必须）](#环境变量必须)
- [D1 表结构](#d1-表结构)
- [testindex 演示站](#testindex-演示站)
- [CDN 与签名链接逻辑](#cdn-与签名链接逻辑)
- [API 一览](#api-一览)

## 特性
- **浅蓝主题** `#3b9eff`，响应式（手机/PC）
- **挂载路径**（D1 `mounts` 表）：显示名 + 桶内前缀 + 图标，首页卡片式，仿 OpenList
- **预览免登录**：图片 / 视频 / 音频 / PDF / 文本，单击或双击预览；未登录显示 ⬇ 下载
- **登录后高级**：✎ 重命名、🗑 删除、⬆ 上传（仅密码登录，密码在环境变量）
- **S3 兼容**：R2 / MinIO / AWS S3 / 阿里云 OSS（Path-Style 可切换）
- **CDN 可随时启停**：启用且填域名 → 优先 CDN 直链；否则 → S3 签名链接（默认 1 天可改）

## 部署

### GitHub 集成部署（推荐）
1. **Workers & Pages → Create → Pages → Connect to Git**，选仓库
2. 构建设置：
   - Framework preset：**None**
   - Build command：**留空**（不要填 `npx wrangler deploy`）
   - Build output directory：**`public`**
   - **Root directory（根目录）：留空 / `/`** ← 关键！填成 `public` 会导致根目录的 `functions/` 找不到，所有 `/api/*` 返回 404
3. `Settings → Bindings → D1 Databases → Add binding`：变量名 **`DB`**
4. `Settings → Environment variables`：加 `ADMIN_PASSWORD`（必填）
5. 改完绑定/变量后**重新部署一次**才生效；Production 与 Preview 两套环境要分别配置

> Git 集成时，`wrangler.toml` 里**不要**写 `[[d1_databases]]`，绑定全部走 Dashboard，否则配置文件里的 ID 会覆盖后台绑定。

### 先建库并导表（无论哪种部署都要做一次）
```bash
wrangler d1 create share-db
wrangler d1 execute share-db --file=./schema.sql --remote
```

### 本地 / 命令行部署
```bash
wrangler pages dev public
wrangler pages deploy public
```

### 快速自检
访问 `https://你的域名.pages.dev/api/site`，正常应返回 JSON（含 `site_title`、`mounts`）。
- 返回 `D1 未绑定` → 绑定变量名不对或没重新部署
- 返回 404 或 HTML → Root directory 填错，`functions/` 没被识别
- 返回 `no such table: settings` → 没跑 `schema.sql`

## 环境变量（必须）
在 **Pages 项目 → Settings → Variables** 里添加（**不要**写进代码 / wrangler.toml）：

| 变量 | 必填 | 说明 |
|---|---|---|
| `ADMIN_PASSWORD` | ✅ | 后台密码。代码无任何默认密码；未设置则无法登录后台 |
| `SESSION_SECRET` | 建议 | 会话签名密钥，随机长串；不设则用密码派生 |

> 密码不再写死在代码里，也不存入 D1，只从 `env.ADMIN_PASSWORD` 读取并做常量时间比较。

## D1 表结构
`schema.sql` 会自动建：
- **settings**（单行 `id='main'`）：站点标题、S3 五项、CDN、签名有效期、强制下载
- **mounts**：`name / path / icon / sort / enabled`，首页挂载卡片来源

> 只迁移、不存密码。密码永远只在环境变量。

## testindex 演示站
`demo/index.html` 是**纯前端交互演示**（不连后端、不碰 D1/S3），可直接丢到任意静态托管：

```bash
# 方式一：单独部署为 Cloudflare Pages 项目（构建目录填 demo）
wrangler pages deploy demo --project-name=testindex

# 方式二：本地预览
python3 -m http.server -d demo 8080   # 打开 http://localhost:8080
```

演示站包含：挂载卡片 / 目录浏览 / 图片·视频·音频·PDF·文本预览 / 登录切换后显示重命名·删除·上传 / CDN 配置面板示意。
数据为内置模拟（点击右上角 🔑 任意密码可登录看高级按钮）。

> 真实环境把 `public/` 部署为主站、`demo/` 部署为 `testindex` 子域演示即可。

## CDN 与签名链接逻辑
```
预览/下载请求 → /api/url
  ├─ cdn_enabled = 1 且 cdn_base 非空  → 返回 CDN 直链（公开，需桶/域名允许）
  └─ 否则                              → 返回 S3 预签名 GET URL（有效期 sign_expires，默认 86400）
```
- 预览请求带 `inline=1` → `Content-Disposition: inline`
- 下载请求 → `attachment; filename*=UTF-8''...`
- 后台可开「强制下载」忽略预览直接 attachment

## API 一览
| 路径 | 鉴权 | 说明 |
|---|---|---|
| `GET /api/site` | 公开 | 站点标题 + 挂载列表 + 是否已配置密码 |
| `POST /api/login` | 公开 | `{password}` → Set-Cookie |
| `POST /api/logout` | 公开 | 清除会话 |
| `GET /api/me` | 公开 | 当前会话 |
| `GET /api/list?mount=&path=` | 公开 | 列目录 |
| `GET /api/url?key=&inline=` | 公开 | 取预览/下载 URL |
| `GET /api/text?key=` | 公开 | 取文本（≤512KB） |
| `POST /api/upload` | 🔒 | 表单 `file` + `prefix` |
| `POST /api/rename` | 🔒 | `{key,name,prefix}` |
| `POST /api/delete` | 🔒 | `{key}` |
| `GET/POST /api/config` | 🔒 | 读写 S3/CDN 设置 |
| `GET/POST/PUT/DELETE /api/mounts[/:id]` | 🔒 | 挂载 CRUD |

## 注意
- CDN 直链是公开访问，启用前确认桶/域名权限；R2 自定义域是免费加速的首选。
- `wrangler.toml` 里 `database_id` 必须替换，否则 D1 绑定失败。
- 建议同时设置 `SESSION_SECRET`，轮换密码时旧会话即失效。
