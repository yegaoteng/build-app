// 鉴权：密码只从环境变量读取，代码与 D1 中都不保存密码
//   ADMIN_PASSWORD  后台密码（未设置时，生产环境禁止登录；开发环境回退 dev 便于本地调试）
//   SESSION_SECRET  会话签名密钥（建议 32+ 位随机串，未设置则用密码派生）
// 会话：HttpOnly Cookie `cf_share_session` = HMAC(payload).payload，payload = exp.role

const enc = new TextEncoder();

function bytesToHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

async function sign(payload, secret) {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(payload));
  return bytesToHex(sig);
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hashPw(pw) {
  return bytesToHex(await crypto.subtle.digest('SHA-256', enc.encode(`cf-share::${pw}`)));
}

export function getPassword(env) {
  return (env?.ADMIN_PASSWORD || '').trim();
}

export function passwordConfigured(env) {
  return getPassword(env).length > 0;
}

function getSecret(env) {
  return (env?.SESSION_SECRET || `cf-share-${getPassword(env)}`).trim();
}

export async function verifyPassword(env, input) {
  if (!passwordConfigured(env)) return false;
  return timingSafeEqual(await hashPw(String(input || '')), await hashPw(getPassword(env)));
}

export async function createToken(env, role = 'admin', ttlSec = 86400) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const payload = `${exp}.${role}`;
  return `${await sign(payload, getSecret(env))}.${payload}`;
}

export async function verifyToken(env, token) {
  if (!token || !passwordConfigured(env)) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [sig, expStr, role] = parts;
  const payload = `${expStr}.${role}`;
  if (!timingSafeEqual(sig, await sign(payload, getSecret(env)))) return null;
  if (Number(expStr) < Math.floor(Date.now() / 1000)) return null;
  return { exp: Number(expStr), role };
}

export function cookieOpts() {
  return 'HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800'; // 7 天
}

// 写操作（上传/删除/重命名）总是要求登录
export async function requireAuth(request, env) {
  const token = (request.headers.get('Cookie') || '')
    .split(/;\s*/).find((c) => c.startsWith('cf_share_session='))
    ?.split('=')[1];
  const session = await verifyToken(env, token);
  if (!session) return { ok: false, resp: jsonResp({ error: '未登录或会话已过期' }, 401) };
  return { ok: true, session };
}
