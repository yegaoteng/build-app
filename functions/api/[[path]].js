// Cloudflare Pages Functions · /api/*
// OpenList 风格：一条「存储」= 挂载路径 + 桶配置 + 该桶的 CDN/签名配置
import {
  jsonResp, s3Request, listObjects, deleteObjectByKey, copyObject,
  headObject, publicUrl, presignedGetUrl, putObject, presignedPutUrl,
} from '../lib/s3.js';
import {
  getSiteTitle, setSiteTitle, listStorages, getStorage, createStorage,
  updateStorage, deleteStorage, publicStorage, adminStorage, toS3Settings,
  joinSafe, normKey, assertKey, ensureDb,
} from '../lib/db.js';
import { verifyPassword, createToken, cookieOpts, passwordConfigured, requireAuth } from '../lib/auth.js';

const PREVIEWABLE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|mp4|webm|ogg|mp3|wav|flac|aac|m4a|pdf|txt|md|json|js|css|html|xml|csv|log)$/i;
const TEXT_EXT = /\.(txt|md|json|js|css|html|xml|csv|log|yml|yaml|ini|conf|sh|py|go|java|c|cpp|h)$/i;

const cleanKey = (raw) => String(raw || '').replace(/^\/+/, '').replace(/\\/g, '/');
const isTextKey = (key) => TEXT_EXT.test(key);

function contentDisp(key, forceDownload, inline) {
  const name = encodeURIComponent(key.split('/').pop() || 'file');
  return `${forceDownload || !inline ? 'attachment' : 'inline'}; filename*=UTF-8''${name}`;
}

function wantInline(url) {
  const t = (url.searchParams.get('inline') || '').toLowerCase();
  if (t === '1' || t === 'true') return true;
  const accept = (url.searchParams.get('accept') || '').toLowerCase();
  return accept.includes('html') || accept.includes('image') || accept.includes('video')
    || accept.includes('audio') || accept.includes('pdf') || accept.includes('json');
}

// 取存储并转成 s3.js 可用配置
async function useStorage(env, id, onlyEnabled = false) {
  const st = await getStorage(env.DB, parseInt(id, 10) || 0, onlyEnabled);
  if (!st) throw Object.assign(new Error('存储不存在或未启用'), { status: 404 });
  if (!st.endpoint || !st.bucket || !st.access_key || !st.secret_key)
    throw Object.assign(new Error('该存储尚未配置完整 S3 信息，请到后台编辑'), { status: 400 });
  return { st, s: toS3Settings(st) };
}

function guardKey(st, key) {
  if (!assertKey(st, key)) throw Object.assign(new Error('文件不在该存储的桶内路径下'), { status: 400 });
}

export async function onRequest({ request, env, params }) {
  const p = (`/${(params?.path || []).join('/')}`).replace(/\/+/g, '/');
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const query = (k) => url.searchParams.get(k) || '';

  try {
    // 登录/登出/会话查询不依赖 D1；其余请求先确保表结构存在（部署即用，无需手工执行 schema.sql）
    if (!['/login', '/logout', '/me'].includes(p)) await ensureDb(env.DB);

    /* ---------- 公开：站点信息（含存储挂载路径） ---------- */
    if (p === '/site' && method === 'GET') {
      const [site_title, storages] = await Promise.all([getSiteTitle(env.DB), listStorages(env.DB, true)]);
      return jsonResp({
        site_title,
        password_configured: passwordConfigured(env),
        storages: storages.map(publicStorage),
      });
    }

    /* ---------- 认证 ---------- */
    if (p === '/login' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      if (!(await verifyPassword(env, body.password)))
        return jsonResp({ error: '密码错误，或管理员未配置 ADMIN_PASSWORD 环境变量' }, 401);
      const token = await createToken(env, 'admin', 604800); // 7 天
      return jsonResp({ ok: true }, 200, { 'Set-Cookie': `cf_share_session=${token}; ${cookieOpts()}` });
    }
    if (p === '/logout' && method === 'POST')
      return jsonResp({ ok: true }, 200, { 'Set-Cookie': 'cf_share_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0' });
    if (p === '/me' && method === 'GET') {
      const auth = await requireAuth(request, env);
      return auth.ok ? jsonResp({ ok: true, role: auth.session.role }) : auth.resp;
    }

    /* ---------- 公开：列目录（预览/浏览免登录） ---------- */
    if (p === '/list' && method === 'GET') {
      const { st, s } = await useStorage(env, query('storage'), true);
      const prefix = joinSafe(st.root_path, query('path'));
      const { files, prefixes } = await listObjects(s, prefix);
      const base = prefix ? prefix.replace(/\/?$/, '/') : '';
      return jsonResp({
        storage: publicStorage(st),
        path: query('path') || '',
        breadcrumb: prefix ? prefix.split('/').filter(Boolean) : [],
        files: files.map((f) => ({
          name: f.key.slice(base.length).split('/').pop(),
          key: f.key, size: f.size, mtime: f.lastModified, etag: f.etag,
          previewable: PREVIEWABLE.test(f.key), isText: isTextKey(f.key),
        })),
        folders: prefixes.map((k) => ({ name: k.slice(base.length).replace(/\/$/, ''), path: k })),
      });
    }

    /* ---------- 公开：取文件地址（CDN 优先，否则签名链接） ---------- */
    if (p === '/url' && method === 'GET') {
      const { st, s } = await useStorage(env, query('storage'), true);
      const key = cleanKey(query('key'));
      if (!key) return jsonResp({ error: '缺少 key' }, 400);
      guardKey(st, key);
      const inline = wantInline(url);
      const head = await headObject(s, key).catch(() => null);
      if (!head) return jsonResp({ error: '文件不存在' }, 404);
      const useCdn = st.cdn_enabled && st.cdn_base;   // CDN 随存储配置，随时启用
      const cdnUrl = useCdn ? publicUrl(s, key) : null;
      const direct = cdnUrl || await presignedGetUrl(s, key, st.sign_expires, {
        responseContentType: head.contentType,
        responseContentDisposition: contentDisp(key, st.force_download, inline),
      });
      return jsonResp({
        url: direct, cdn: !!cdnUrl, signed: !cdnUrl,
        expiresIn: cdnUrl ? 0 : st.sign_expires,
        size: head.size, contentType: head.contentType,
        previewable: PREVIEWABLE.test(key), isText: isTextKey(key), inline,
      });
    }

    /* ---------- 公开：文本内容 ---------- */
    if (p === '/text' && method === 'GET') {
      const { st, s } = await useStorage(env, query('storage'), true);
      const key = cleanKey(query('key'));
      if (!isTextKey(key)) return jsonResp({ error: '不支持的文本类型' }, 400);
      guardKey(st, key);
      const { body, status } = await s3Request(s, 'GET', key);
      if (status !== 200) return new Response('读取失败', { status });
      const text = await body.text();
      return new Response(text.slice(0, 512 * 1024), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }

    /* ---------- 写操作：需登录 ---------- */
    // 预签名上传 URL：签名在 query（X-Amz-Signature），避开 Authorization 头被 CDN/代理剥离
    // 前端拿到后可直接 PUT 到 S3；CORS 不通时回退 /api/upload 由 Worker 用同一预签名 URL 代传
    if (p === '/upload-url' && method === 'POST') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const body = await request.json().catch(() => ({}));
      const { st } = await useStorage(env, body.storage);
      let name = String(body.name || '').split('/').pop().split('\\').pop() || 'unnamed';
      const prefix = joinSafe(st.root_path, normKey(body.prefix || ''));
      const key = joinSafe(prefix, name);
      guardKey(st, key);
      const ct = String(body.contentType || 'application/octet-stream');
      const url = await presignedPutUrl(toS3Settings(st), key, ct, 3600);
      return jsonResp({ url, key, method: 'PUT', expiresIn: 3600, headers: { 'Content-Type': ct } });
    }

    // 上传：前端 POST 原始字节（非 FormData），Worker 用预签名 PUT URL 转发到 S3
    // 中文长文件名通过 X-File-Name（encodeURIComponent）传递，原样保留
    if (p === '/upload' && method === 'POST') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const { st, s } = await useStorage(env, query('storage'));
      let name = '';
      try { name = decodeURIComponent(request.headers.get('X-File-Name') || ''); }
      catch (e) { return jsonResp({ error: '文件名编码无效' }, 400); }
      name = String(name || '').split('/').pop().split('\\').pop() || 'unnamed';
      const buf = await request.arrayBuffer();
      const prefix = joinSafe(st.root_path, normKey(query('prefix')));
      const key = joinSafe(prefix, name);
      guardKey(st, key);
      const ct = request.headers.get('Content-Type') || 'application/octet-stream';
      await putObject(s, key, buf, ct);
      return jsonResp({ ok: true, key, size: buf.byteLength });
    }

    if (p === '/rename' && method === 'POST') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const body = await request.json().catch(() => ({}));
      const { st, s } = await useStorage(env, body.storage);
      const src = cleanKey(body.key);
      const name = String(body.name || '').replace(/[\\/]/g, '');
      if (!src || !name) return jsonResp({ error: '缺少参数' }, 400);
      guardKey(st, src);
      const dst = joinSafe(src.slice(0, src.lastIndexOf('/') + 1), name);
      guardKey(st, dst);
      if (dst === src) return jsonResp({ ok: true, key: src });
      await copyObject(s, src, dst);
      await deleteObjectByKey(s, src);
      return jsonResp({ ok: true, key: dst });
    }

    if (p === '/delete' && method === 'POST') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const body = await request.json().catch(() => ({}));
      const { st, s } = await useStorage(env, body.storage);
      const key = cleanKey(body.key);
      if (!key) return jsonResp({ error: '缺少 key' }, 400);
      guardKey(st, key);
      await deleteObjectByKey(s, key);
      return jsonResp({ ok: true });
    }

    /* ---------- 后台：站点标题 ---------- */
    if (p === '/config' && method === 'GET') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      return jsonResp({ site_title: await getSiteTitle(env.DB) });
    }
    if (p === '/config' && (method === 'POST' || method === 'PUT')) {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const body = await request.json().catch(() => ({}));
      return jsonResp({ ok: true, site_title: await setSiteTitle(env.DB, body.site_title) });
    }

    /* ---------- 后台：存储管理（挂载路径 + 桶 + CDN 一体） ---------- */
    if (p === '/storages' && method === 'GET') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      return jsonResp({ storages: (await listStorages(env.DB, false)).map(adminStorage) });
    }
    if (p === '/storages' && method === 'POST') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const body = await request.json().catch(() => ({}));
      const id = await createStorage(env.DB, body);
      return jsonResp({ ok: true, id });
    }
    const mEdit = p.match(/^\/storages\/(\d+)$/);
    if (mEdit) {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const id = parseInt(mEdit[1], 10);
      if (method === 'PUT' || method === 'PATCH') {
        const body = await request.json().catch(() => ({}));
        const r = await updateStorage(env.DB, id, body);
        return r ? jsonResp({ ok: true }) : jsonResp({ error: '存储不存在' }, 404);
      }
      if (method === 'DELETE') {
        await deleteStorage(env.DB, id);
        return jsonResp({ ok: true });
      }
    }

    return jsonResp({ error: `Not Found: ${method} ${p}` }, 404);
  } catch (e) {
    return jsonResp({ error: e?.message || '服务器错误' }, e?.status || 500);
  }
}
