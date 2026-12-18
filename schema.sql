-- Cloudflare Share · D1 Schema
-- 在 Cloudflare 控制台 → D1 → 数据库 → 控制台，或 wrangler d1 execute share-db --file=schema.sql

-- 站点 / S3 / CDN 配置（单行表，id 固定为 'main'）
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

-- 挂载路径（OpenList 风格）
CREATE TABLE IF NOT EXISTS mounts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  path        TEXT NOT NULL DEFAULT '',
  icon        TEXT NOT NULL DEFAULT '📁',
  sort        INTEGER NOT NULL DEFAULT 0,
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL DEFAULT 0
);

-- 初始化默认配置行
INSERT OR IGNORE INTO settings (id, site_title) VALUES ('main', 'Cloud Share');
