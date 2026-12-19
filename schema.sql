-- Cloud Share · D1 Schema（OpenList 风格：存储即挂载点）
-- 执行：wrangler d1 execute share-db --file=./schema.sql --remote
-- 幂等：已存在的表不会被重建；旧版 settings / mounts 表保留不再使用

-- 站点级配置（只用 site_title，其余字段为旧版遗留，无影响）
CREATE TABLE IF NOT EXISTS settings (
  id              TEXT PRIMARY KEY,
  site_title       TEXT NOT NULL DEFAULT 'Cloud Share',
  s3_endpoint      TEXT NOT NULL DEFAULT '',
  s3_bucket        TEXT NOT NULL DEFAULT '',
  s3_region        TEXT NOT NULL DEFAULT 'auto',
  s3_access_key    TEXT NOT NULL DEFAULT '',
  s3_secret_key    TEXT NOT NULL DEFAULT '',
  s3_path_style    INTEGER NOT NULL DEFAULT 1,
  cdn_base         TEXT NOT NULL DEFAULT '',
  cdn_enabled      INTEGER NOT NULL DEFAULT 0,
  sign_expires     INTEGER NOT NULL DEFAULT 86400,
  force_download   INTEGER NOT NULL DEFAULT 0,
  updated_at       INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO settings (id, site_title) VALUES ('main', 'Cloud Share');

-- 存储（每条 = 一个挂载路径 + 一个桶 + 该桶的 CDN/签名配置，可添加多条）
CREATE TABLE IF NOT EXISTS storages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  mount_path    TEXT NOT NULL UNIQUE,          -- 挂载路径，如 /公共 /img /其他/S3（OpenList 风格）
  driver        TEXT NOT NULL DEFAULT 's3',    -- 驱动，目前仅 s3
  bucket        TEXT NOT NULL DEFAULT '',
  endpoint      TEXT NOT NULL DEFAULT '',
  region        TEXT NOT NULL DEFAULT 'auto',
  access_key    TEXT NOT NULL DEFAULT '',
  secret_key    TEXT NOT NULL DEFAULT '',
  path_style    INTEGER NOT NULL DEFAULT 1,    -- R2 / MinIO 需开启
  root_path     TEXT NOT NULL DEFAULT '',      -- 桶内根文件夹路径（对应 OpenList root_folder_path）
  cdn_base      TEXT NOT NULL DEFAULT '',      -- 该桶自己的 CDN 域名
  cdn_enabled   INTEGER NOT NULL DEFAULT 0,   -- 随时启用/停用，停用走签名链接
  sign_expires  INTEGER NOT NULL DEFAULT 86400,-- 签名链接有效期（秒），默认 1 天
  force_download INTEGER NOT NULL DEFAULT 0,
  icon          TEXT NOT NULL DEFAULT 'folder',
  sort          INTEGER NOT NULL DEFAULT 0,
  remark        TEXT NOT NULL DEFAULT '',
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_storages_mount ON storages(mount_path);
