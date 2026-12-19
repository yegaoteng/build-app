// D1 数据访问层 · OpenList 风格：一条存储 = 一个挂载路径 + 一个桶 + 该桶的 CDN/签名配置
import { jsonResp } from './s3.js';

const SETTINGS_ID = 'main';
const ICONS = ['folder', 'image', 'video', 'audio', 'pdf', 'archive', 'doc', 'box'];

// ---------- 工具 ----------
export function normKey(p) {
  return String(p || '').trim().replace(/\\/g, '/').split('/').filter(s => s && s !== '.').join('/');
}

// 挂载路径规范化：统一带前导 /，去掉尾 /，禁止 .. 与空段
export function normMount(p) {
  const s = normKey(p).split('/').filter(seg => seg !== '..').join('/');
  return s ? '/' + s : '/';
}

// 安全拼接：rootPath + 子路径，防 .. 穿越
export function joinSafe(base, sub) {
  const parts = normKey(base).split('/').filter(Boolean);
  for (const seg of String(sub || '').replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (parts.length) parts.pop(); }
    else parts.push(seg);
  }
  return parts.join('/');
}

function bool(v) { return (v === true || v === 1 || v === '1' || v === 'true') ? 1 : 0; }

function rowNormalize(r) {
  return {
    ...r,
    path_style: bool(r.path_style),
    cdn_enabled: bool(r.cdn_enabled),
    force_download: bool(r.force_download),
    enabled: bool(r.enabled),
    sort: Number(r.sort || 0),
    sign_expires: Number(r.sign_expires || 86400) || 86400,
    icon: ICONS.includes(r.icon) ? r.icon : 'folder',
  };
}

// ---------- 站点配置 ----------
export async function getSiteTitle(DB) {
  if (!DB) throw new Error('D1 未绑定（Pages 项目 Settings → Bindings → D1，变量名 DB）');
  const row = await DB.prepare('SELECT site_title FROM settings WHERE id = ?').bind(SETTINGS_ID).first();
  return row?.site_title || 'Cloud Share';
}

export async function setSiteTitle(DB, title) {
  const t = String(title || '').trim().slice(0, 80) || 'Cloud Share';
  await DB.prepare(
    `INSERT INTO settings (id, site_title, updated_at) VALUES (?,?,?)
     ON CONFLICT(id) DO UPDATE SET site_title=excluded.site_title, updated_at=excluded.updated_at`
  ).bind(SETTINGS_ID, t, Math.floor(Date.now() / 1000)).run();
  return t;
}

// ---------- 存储 ----------
const FIELDS = [
  'mount_path', 'driver', 'bucket', 'endpoint', 'region', 'access_key', 'secret_key',
  'path_style', 'root_path', 'cdn_base', 'cdn_enabled', 'sign_expires',
  'force_download', 'icon', 'sort', 'remark', 'enabled',
];

function pick(body, cur = {}) {
  const o = {};
  for (const k of FIELDS) {
    if (body[k] === undefined || body[k] === null) continue;
    o[k] = body[k];
  }
  if (o.mount_path !== undefined) o.mount_path = normMount(o.mount_path);
  if (o.root_path !== undefined) o.root_path = normKey(o.root_path);
  if (o.endpoint !== undefined) o.endpoint = String(o.endpoint).trim().replace(/\/+$/, '');
  if (o.cdn_base !== undefined) o.cdn_base = String(o.cdn_base).trim().replace(/\/+$/, '');
  if (o.region !== undefined) o.region = String(o.region).trim() || 'auto';
  if (o.driver !== undefined) o.driver = String(o.driver).trim() || 's3';
  if (o.icon !== undefined && !ICONS.includes(o.icon)) o.icon = 'folder';
  for (const k of ['path_style', 'cdn_enabled', 'force_download', 'enabled']) {
    if (o[k] !== undefined) o[k] = bool(o[k]);
  }
  if (o.sort !== undefined) o.sort = Number(o.sort) || 0;
  if (o.sign_expires !== undefined) {
    const n = parseInt(o.sign_expires, 10);
    o.sign_expires = Number.isFinite(n) && n > 0 ? n : 86400;
  }
  // 编辑时空密钥不覆盖原值
  if (o.secret_key === '') delete o.secret_key;
  return o;
}

export async function listStorages(DB, onlyEnabled = false) {
  if (!DB) throw new Error('D1 未绑定（变量名 DB）');
  await ensureMigrated(DB);
  const sql = (onlyEnabled ? 'SELECT * FROM storages WHERE enabled = 1' : 'SELECT * FROM storages')
    + ' ORDER BY sort ASC, id ASC';
  const { results } = await DB.prepare(sql).all();
  return (results || []).map(rowNormalize);
}

export async function getStorage(DB, id, onlyEnabled = true) {
  const r = await DB.prepare('SELECT * FROM storages WHERE id = ?').bind(id).first();
  if (!r || (onlyEnabled && !bool(r.enabled))) return null;
  return rowNormalize(r);
}

export async function createStorage(DB, body) {
  const d = pick(body);
  if (!d.mount_path || d.mount_path === '/') throw new Error('挂载路径必填（如 /公共 或 /img）');
  if (await DB.prepare('SELECT id FROM storages WHERE mount_path = ?').bind(d.mount_path).first())
    throw new Error('挂载路径已存在：' + d.mount_path);
  const now = Math.floor(Date.now() / 1000);
  const v = {
    mount_path: d.mount_path, driver: 's3', bucket: '', endpoint: '', region: 'auto',
    access_key: '', secret_key: '', path_style: 1, root_path: '', cdn_base: '',
    cdn_enabled: 0, sign_expires: 86400, force_download: 0, icon: 'folder',
    sort: 0, remark: '', enabled: 1, ...d,
  };
  const r = await DB.prepare(
    `INSERT INTO storages (${FIELDS.join(',')}, created_at, updated_at)
     VALUES (${FIELDS.map(() => '?').join(',')}, ?, ?)`
  ).bind(...FIELDS.map(k => v[k]), now, now).run();
  return r.meta?.last_row_id;
}

export async function updateStorage(DB, id, body) {
  const cur = await getStorage(DB, id, false);
  if (!cur) return null;
  const d = pick(body, cur);
  if (d.mount_path && d.mount_path !== cur.mount_path) {
    if (d.mount_path === '/') throw new Error('挂载路径不能是根');
    const dup = await DB.prepare('SELECT id FROM storages WHERE mount_path = ? AND id <> ?')
      .bind(d.mount_path, id).first();
    if (dup) throw new Error('挂载路径已存在：' + d.mount_path);
  }
  const keys = Object.keys(d);
  if (!keys.length) return cur;
  await DB.prepare(`UPDATE storages SET ${keys.map(k => `${k}=?`).join(',')}, updated_at=? WHERE id=?`)
    .bind(...keys.map(k => d[k]), Math.floor(Date.now() / 1000), id).run();
  return { ...cur, ...d };
}

export async function deleteStorage(DB, id) {
  await DB.prepare('DELETE FROM storages WHERE id = ?').bind(id).run();
}

// 对外（前台）暴露：不含任何密钥 / endpoint
export function publicStorage(s) {
  return {
    id: s.id,
    mount_path: s.mount_path,
    icon: s.icon,
    sort: s.sort,
    remark: s.remark,
    enabled: s.enabled,
    driver: s.driver,
    bucket: s.bucket,
    cdn_enabled: s.cdn_enabled,
    cdn_configured: !!s.cdn_base,
    sign_expires: s.sign_expires,
    s3_configured: !!(s.endpoint && s.bucket && s.access_key && s.secret_key),
  };
}

// 后台回显：不回显密钥原文，只标是否配置
export function adminStorage(s) {
  const { secret_key, ...rest } = s;
  return { ...rest, secret_key: '', secret_key_set: !!secret_key };
}

// D1 storages 行 -> s3.js 需要的配置对象
export function toS3Settings(st) {
  return {
    s3_endpoint: st.endpoint,
    s3_bucket: st.bucket,
    s3_region: st.region || 'auto',
    s3_access_key: st.access_key,
    s3_secret_key: st.secret_key,
    s3_path_style: st.path_style,
    cdn_base: st.cdn_base,
    sign_expires: st.sign_expires,
    force_download: st.force_download,
  };
}

// 校验 key 必须落在该存储的桶内根路径下
export function assertKey(st, key) {
  const root = normKey(st.root_path);
  const k = normKey(key);
  if (!k) return false;
  if (!root) return true;
  return k === root || k.startsWith(root + '/');
}

// 自动建表：部署后无需手动执行 schema.sql，首个请求即完成初始化
// D1 的 prepare 只支持单条语句，逐条执行；IF NOT EXISTS 保证幂等
let dbInit = null;
export function ensureDb(DB) {
  if (!DB) return Promise.reject(new Error('D1 未绑定（Pages 项目 Settings → Bindings → D1，变量名 DB）'));
  if (dbInit) return dbInit;
  dbInit = (async () => {
    const run = async (sql) => { await DB.prepare(sql).run(); };
    await run(`CREATE TABLE IF NOT EXISTS settings (
      id TEXT PRIMARY KEY, site_title TEXT NOT NULL DEFAULT 'Cloud Share',
      s3_endpoint TEXT NOT NULL DEFAULT '', s3_bucket TEXT NOT NULL DEFAULT '',
      s3_region TEXT NOT NULL DEFAULT 'auto', s3_access_key TEXT NOT NULL DEFAULT '',
      s3_secret_key TEXT NOT NULL DEFAULT '', s3_path_style INTEGER NOT NULL DEFAULT 1,
      cdn_base TEXT NOT NULL DEFAULT '', cdn_enabled INTEGER NOT NULL DEFAULT 0,
      sign_expires INTEGER NOT NULL DEFAULT 86400, force_download INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0)`);
    await run(`INSERT OR IGNORE INTO settings (id, site_title) VALUES ('main', 'Cloud Share')`);
    await run(`CREATE TABLE IF NOT EXISTS storages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mount_path TEXT NOT NULL UNIQUE,
      driver TEXT NOT NULL DEFAULT 's3',
      bucket TEXT NOT NULL DEFAULT '',
      endpoint TEXT NOT NULL DEFAULT '',
      region TEXT NOT NULL DEFAULT 'auto',
      access_key TEXT NOT NULL DEFAULT '',
      secret_key TEXT NOT NULL DEFAULT '',
      path_style INTEGER NOT NULL DEFAULT 1,
      root_path TEXT NOT NULL DEFAULT '',
      cdn_base TEXT NOT NULL DEFAULT '',
      cdn_enabled INTEGER NOT NULL DEFAULT 0,
      sign_expires INTEGER NOT NULL DEFAULT 86400,
      force_download INTEGER NOT NULL DEFAULT 0,
      icon TEXT NOT NULL DEFAULT 'folder',
      sort INTEGER NOT NULL DEFAULT 0,
      remark TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0)`);
    await run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_storages_mount ON storages(mount_path)`);
  })().catch(e => { dbInit = null; throw e; });
  return dbInit;
}

// 旧版（单桶 settings + mounts 表）自动迁移：仅在 storages 为空时尝试
async function ensureMigrated(DB) {
  try {
    const c = await DB.prepare('SELECT COUNT(*) AS n FROM storages').first();
    if (c && Number(c.n) > 0) return;
    const s = await DB.prepare('SELECT * FROM settings WHERE id = ?').bind(SETTINGS_ID).first();
    if (!s || !s.s3_bucket || !s.s3_endpoint) return;
    const { results } = await DB.prepare('SELECT * FROM mounts ORDER BY sort ASC, id ASC').all();
    if (!results || !results.length) return;
    for (const m of results) {
      await createStorage(DB, {
        mount_path: '/' + (m.name || '未命名'),
        icon: ICONS.includes(m.icon) ? m.icon : 'folder',
        root_path: m.path || '',
        sort: m.sort || 0,
        enabled: m.enabled,
        endpoint: s.s3_endpoint, bucket: s.s3_bucket, region: s.s3_region || 'auto',
        access_key: s.s3_access_key, secret_key: s.s3_secret_key,
        path_style: s.s3_path_style, cdn_base: s.cdn_base, cdn_enabled: s.cdn_enabled,
        sign_expires: s.sign_expires, force_download: s.force_download,
      });
    }
  } catch (e) { /* 旧表不存在或已迁移，忽略 */ }
}

export { jsonResp };
