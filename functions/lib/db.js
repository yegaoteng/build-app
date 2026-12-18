// D1 数据访问层：配置读写 + 挂载路径 CRUD
import { jsonResp } from './s3.js';

export const SETTINGS_ID = 'main';

const DEFAULT_SETTINGS = {
  site_title: 'Cloud Share',
  s3_endpoint: '',
  s3_bucket: '',
  s3_region: 'auto',
  s3_access_key: '',
  s3_secret_key: '',
  s3_path_style: 1,
  cdn_base: '',
  cdn_enabled: 0,
  sign_expires: 86400,
  force_download: 0,
};

function normalize(row) {
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    ...DEFAULT_SETTINGS,
    ...row,
    s3_path_style: Number(row.s3_path_style) === 1,
    cdn_enabled: Number(row.cdn_enabled) === 1,
    force_download: Number(row.force_download) === 1,
    sign_expires: Number(row.sign_expires || DEFAULT_SETTINGS.sign_expires),
  };
}

export async function getSettings(DB) {
  if (!DB) throw new Error('D1 未绑定（请在 Pages 项目设置中绑定变量名 DB）');
  const row = await DB.prepare('SELECT * FROM settings WHERE id = ?').bind(SETTINGS_ID).first();
  return normalize(row);
}

const UPDATABLE = [
  'site_title', 's3_endpoint', 's3_bucket', 's3_region',
  's3_access_key', 's3_secret_key', 's3_path_style',
  'cdn_base', 'cdn_enabled', 'sign_expires', 'force_download',
];

export async function updateSettings(DB, patch) {
  const cur = await getSettings(DB);
  const next = { ...cur };
  for (const k of UPDATABLE) {
    if (patch[k] !== undefined && patch[k] !== null) next[k] = patch[k];
  }
  // 类型规整
  next.s3_path_style = next.s3_path_style ? 1 : 0;
  next.cdn_enabled = next.cdn_enabled ? 1 : 0;
  next.force_download = next.force_download ? 1 : 0;
  const exp = parseInt(next.sign_expires, 10);
  next.sign_expires = Number.isFinite(exp) && exp > 0 ? exp : 86400;

  await DB.prepare(
    `INSERT INTO settings (id, site_title, s3_endpoint, s3_bucket, s3_region, s3_access_key,
       s3_secret_key, s3_path_style, cdn_base, cdn_enabled, sign_expires, force_download, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       site_title=excluded.site_title, s3_endpoint=excluded.s3_endpoint, s3_bucket=excluded.s3_bucket,
       s3_region=excluded.s3_region, s3_access_key=excluded.s3_access_key,
       s3_secret_key=excluded.s3_secret_key, s3_path_style=excluded.s3_path_style,
       cdn_base=excluded.cdn_base, cdn_enabled=excluded.cdn_enabled,
       sign_expires=excluded.sign_expires, force_download=excluded.force_download,
       updated_at=excluded.updated_at`
  ).bind(
    SETTINGS_ID, next.site_title, next.s3_endpoint, next.s3_bucket, next.s3_region,
    next.s3_access_key, next.s3_secret_key, next.s3_path_style,
    next.cdn_base, next.cdn_enabled, next.sign_expires, next.force_download,
    Math.floor(Date.now() / 1000)
  ).run();
  return next;
}

// 对外暴露的配置（不含密钥）
export function publicSettings(s) {
  return {
    site_title: s.site_title,
    cdn_enabled: s.cdn_enabled,
    cdn_configured: !!s.cdn_base,
    sign_expires: s.sign_expires,
    s3_configured: !!(s.s3_endpoint && s.s3_bucket && s.s3_access_key && s.s3_secret_key),
  };
}

export async function listMounts(DB, onlyEnabled = true) {
  const sql = onlyEnabled
    ? 'SELECT * FROM mounts WHERE enabled = 1 ORDER BY sort ASC, id ASC'
    : 'SELECT * FROM mounts ORDER BY sort ASC, id ASC';
  const { results } = await DB.prepare(sql).all();
  return (results || []).map((r) => ({
    ...r,
    enabled: Number(r.enabled) === 1,
    sort: Number(r.sort || 0),
  }));
}

export async function getMount(DB, id) {
  return DB.prepare('SELECT * FROM mounts WHERE id = ?').bind(id).first();
}

export async function createMount(DB, m) {
  const r = await DB.prepare(
    'INSERT INTO mounts (name, path, icon, sort, enabled, created_at) VALUES (?,?,?,?,?,?)'
  ).bind(m.name || '未命名', normPath(m.path), m.icon || 'folder', Number(m.sort || 0),
    m.enabled === false ? 0 : 1, Math.floor(Date.now() / 1000)).run();
  return r.meta?.last_row_id;
}

export async function updateMount(DB, id, m) {
  const cur = await getMount(DB, id);
  if (!cur) return null;
  const next = {
    name: m.name !== undefined ? m.name : cur.name,
    path: m.path !== undefined ? normPath(m.path) : cur.path,
    icon: m.icon !== undefined ? m.icon : cur.icon,
    sort: m.sort !== undefined ? Number(m.sort) : cur.sort,
    enabled: m.enabled !== undefined ? (m.enabled ? 1 : 0) : cur.enabled,
  };
  await DB.prepare('UPDATE mounts SET name=?, path=?, icon=?, sort=?, enabled=? WHERE id=?')
    .bind(next.name, next.path, next.icon, next.sort, next.enabled, id).run();
  return { ...next, id, enabled: next.enabled === 1 };
}

export async function deleteMount(DB, id) {
  await DB.prepare('DELETE FROM mounts WHERE id = ?').bind(id).run();
}

export function normPath(p) {
  let s = String(p || '').trim().replace(/\\/g, '/');
  while (s.startsWith('/')) s = s.slice(1);
  while (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

// 安全拼接：mountPrefix + 子路径，防 .. 穿越
export function joinSafe(mountPrefix, sub) {
  const base = normPath(mountPrefix);
  const parts = base ? base.split('/') : [];
  const s = String(sub || '').replace(/\\/g, '/');
  for (const seg of s.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (parts.length) parts.pop(); }
    else parts.push(seg);
  }
  return parts.join('/');
}

export { jsonResp };
