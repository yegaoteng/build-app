// Cloudflare Pages Functions · /api/*
// 路由： /api/*  -> 这里（[[path]] 会去掉 /api 前缀）
import {
  jsonResp, s3Request, listObjects, deleteObject, copyObject,
  headObject, publicUrl, presignedGetUrl, putObject,
} from '../lib/s3.js';
import {
  getSettings, updateSettings, publicSettings,
  listMounts, createMount, updateMount, deleteMount, getMount,
  joinSafe, normPath,
} from '../lib/db.js';
import { verifyPassword, createToken, cookieOpts, passwordConfigured, requireAuth } from '../lib/auth.js';

const PREVIEWABLE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|mp4|webm|ogg|mp3|wav|flac|aac|m4a|pdf|txt|md|json|js|css|html|xml|csv|log)$/i;
function cleanKey(raw) {
  return String(raw || '').replace(/^\/+/, '').replace(/\\/g, '/');
}

function isTextKey(key) {
  return /\.(txt|md|json|js|css|html|xml|csv|log|yml|yaml|ini|conf|sh|py|go|java|c|cpp|h)$/i.test(key);
}

function contentDisp(key, forceDownload, inline) {
  const name = encodeURIComponent(key.split('/').pop() || 'file');
  const type = forceDownload || !inline ? 'attachment' : 'inline';
  return `${type}; filename*=UTF-8''${name}`;
}

async function getCfg(env) {
  const s = await getSettings(env.DB);
  if (!s.s3_endpoint || !s.s3_bucket) throw Object.assign(new Error('尚未配置 S3，请先到后台填写'), { status: 400 });
  return s;
}

// 判断请求是可预览（inline）还是需要下载（attachment）
function wantInline(url) {
  const t = (url.searchParams.get('inline') || '').toLowerCase();
  if (t === '1' || t === 'true') return true;
  const accept = (url.searchParams.get('accept') || '').toLowerCase();
  return accept.includes('html') || accept.includes('image') || accept.includes('video')
    || accept.includes('audio') || accept.includes('pdf') || accept.includes('json');
}

export async function onRequest({ request, env, params }) {
  const p = (`/${(params?.path || []).join('/')}`).replace(/\/+/g, '/');
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const query = (k) => url.searchParams.get(k) || '';

  try {
    /* ---------- 公开：站点信息 ---------- */
    if (p === '/site' && method === 'GET') {
      const s = await getSettings(env.DB);
      const mounts = await listMounts(env.DB, true);
      return jsonResp({
        site_title: s.site_title,
        ...publicSettings(s),
        password_configured: passwordConfigured(env),
        mounts: mounts.map((m) => ({ id: m.id, name: m.name, path: m.path, icon: m.icon })),
      });
    }

    /* ---------- 认证 ---------- */
    if (p === '/login' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      if (!(await verifyPassword(env, body.password))) {
        return jsonResp({ error: '密码错误，或管理员未配置 ADMIN_PASSWORD 环境变量' }, 401);
      }
      const token = await createToken(env, 'admin', 86400);
      return jsonResp({ ok: true, token }, 200, { 'Set-Cookie': `cf_share_session=${token}; ${cookieOpts()}` });
    }
    if (p === '/logout' && method === 'POST') {
      return jsonResp({ ok: true }, 200, { 'Set-Cookie': 'cf_share_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0' });
    }
    if (p === '/me' && method === 'GET') {
      const auth = await requireAuth(request, env);
      return auth.ok ? jsonResp({ ok: true, role: auth.session.role }) : auth.resp;
    }

    /* ---------- 公开：列目录（预览/浏览免登录） ---------- */
    if (p === '/list' && method === 'GET') {
      const s = await getCfg(env);
      const mountId = parseInt(query('mount'), 10);
      const m = await getMount(env.DB, mountId);
      if (!m || Number(m.enabled) !== 1) return jsonResp({ error: '挂载不存在或未启用' }, 404);
      const prefix = joinSafe(m.path, query('path'));
      const { files, prefixes } = await listObjects(s, prefix);
      const base = prefix ? prefix.replace(/\/?$/, '/') : '';
      return jsonResp({
        path: prefix,
        breadcrumb: prefix ? prefix.split('/').filter(Boolean) : [],
        files: files.map((f) => {
          const key = f.key;
          const rel = key.slice(base.length);
          return {
            name: rel.split('/').pop(),
            key,
            size: f.size,
            mtime: f.lastModified,
            etag: f.etag,
            previewable: PREVIEWABLE.test(key),
            isText: isTextKey(key),
          };
        }),
        folders: prefixes.map((k) => ({ name: k.slice(base.length).replace(/\/$/, ''), path: k })),
        canWrite: true, // 是否登录由前端按 token 判断
      });
    }

    /* ---------- 公开：取文件地址（预览） ---------- */
    if (p === '/url' && method === 'GET') {
      const s = await getCfg(env);
      const key = cleanKey(query('key'));
      if (!key) return jsonResp({ error: '缺少 key' }, 400);
      const inline = wantInline(url);
      const head = await headObject(s, key).catch(() => null);
      if (!head) return jsonResp({ error: '文件不存在' }, 404);
      const useCdn = s.cdn_enabled && s.cdn_base;
      const cdnUrl = useCdn ? publicUrl(s, key) : null;
      const direct = cdnUrl || await presignedGetUrl(s, key, s.sign_expires, {
        responseContentType: head.contentType,
        responseContentDisposition: contentDisp(key, s.force_download, inline),
      });
      return jsonResp({
        url: direct,
        cdn: !!cdnUrl,
        signed: !cdnUrl,
        expiresIn: cdnUrl ? 0 : s.sign_expires,
        size: head.size,
        contentType: head.contentType,
        previewable: PREVIEWABLE.test(key),
        isText: isTextKey(key),
        inline,
      });
    }

    /* ---------- 公开：文本内容 ---------- */
    if (p === '/text' && method === 'GET') {
      const s = await getCfg(env);
      const key = cleanKey(query('key'));
      if (!isTextKey(key)) return jsonResp({ error: '不支持的文本类型' }, 400);
      const { body, status } = await s3Request(s, 'GET', key);
      if (status !== 200) return new Response('读取失败', { status });
      const text = await body.text();
      return new Response(text.slice(0, 512 * 1024), {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    /* ---------- 写操作：需登录 ---------- */
    if (p === '/upload' && method === 'POST') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const s = await getCfg(env);
      const form = await request.formData().catch(() => null);
      const file = form?.get('file');
      const prefixRaw = normPath(form?.get('prefix') || '');
      if (!file || typeof file === 'string') return jsonResp({ error: '缺少文件' }, 400);
      const name = (file.name || 'unnamed').split('/').pop().split('\\').pop();
      const key = joinSafe(prefixRaw, name);
      const buf = await file.arrayBuffer();
      await putObject(s, key, buf, file.type || 'application/octet-stream');
      return jsonResp({ ok: true, key });
    }

    if (p === '/rename' && method === 'POST') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const s = await getCfg(env);
      const body = await request.json().catch(() => ({}));
      const src = cleanKey(body.key);
      const dst = joinSafe(normPath(body.prefix || ''), body.name || '');
      if (!src || !dst) return jsonResp({ error: '缺少参数' }, 400);
      await copyObject(s, src, dst);
      await deleteObject(s, src);
      return jsonResp({ ok: true, key: dst });
    }

    if (p === '/delete' && method === 'POST') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const s = await getCfg(env);
      const body = await request.json().catch(() => ({}));
      const key = cleanKey(body.key);
      if (!key) return jsonResp({ error: '缺少 key' }, 400);
      await deleteObject(s, key);
      return jsonResp({ ok: true });
    }

    /* ---------- 后台：配置（需登录） ---------- */
    if (p === '/config' && method === 'GET') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const s = await getSettings(env.DB);
      const { s3_secret_key, ...rest } = s; // 不回显密钥原文，只回显是否已配置
      return jsonResp({ ...rest, s3_secret_key_set: !!s3_secret_key, s3_secret_key: '' });
    }
    if (p === '/config' && (method === 'POST' || method === 'PUT')) {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const body = await request.json().catch(() => ({}));
      const cur = await getSettings(env.DB);
      const patch = { ...body };
      // 空密钥不覆盖原值
      if (!patch.s3_secret_key) delete patch.s3_secret_key;
      const next = await updateSettings(env.DB, patch);
      return jsonResp({ ok: true, ...publicSettings(next), s3_secret_key_set: !!next.s3_secret_key });
    }

    /* ---------- 后台：挂载管理（需登录） ---------- */
    if (p === '/mounts' && method === 'GET') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      return jsonResp({ mounts: await listMounts(env.DB, false) });
    }
    if (p === '/mounts' && method === 'POST') {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const b = await request.json().catch(() => ({}));
      if (!b.name) return jsonResp({ error: '名称必填' }, 400);
      const id = await createMount(env.DB, b);
      return jsonResp({ ok: true, id });
    }
    const mEdit = p.match(/^\/mounts\/(\d+)$/);
    if (mEdit) {
      const auth = await requireAuth(request, env);
      if (!auth.ok) return auth.resp;
      const id = parseInt(mEdit[1], 10);
      if (method === 'PUT' || method === 'PATCH') {
        const b = await request.json().catch(() => ({}));
        const r = await updateMount(env.DB, id, b);
        return r ? jsonResp({ ok: true }) : jsonResp({ error: '挂载不存在' }, 404);
      }
      if (method === 'DELETE') {
        await deleteMount(env.DB, id);
        return jsonResp({ ok: true });
      }
    }

    return jsonResp({ error: `Not Found: ${method} ${p}` }, 404);
  } catch (e) {
    return jsonResp({ error: e?.message || '服务器错误' }, e?.status || 500);
  }
}
