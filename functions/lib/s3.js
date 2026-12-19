// ============================================================
// S3 / R2 兼容的 AWS Signature V4 签名工具
// 运行在 Cloudflare Workers 运行时（使用 Web Crypto API）
// 用于：生成预签名下载/上传 URL、直接调用 S3 API
// ============================================================

// --- 工具：把字符串转成 ArrayBuffer ---
function utf8Encode(str) {
  return new TextEncoder().encode(str);
}

// --- SHA256 哈希，返回 hex ---
async function sha256Hex(message) {
  const data = typeof message === 'string' ? utf8Encode(message) : message;
  const hash = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// --- HMAC-SHA256，返回 ArrayBuffer ---
async function hmacSha256(key, message) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    typeof key === 'string' ? utf8Encode(key) : key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return await crypto.subtle.sign('HMAC', cryptoKey, utf8Encode(message));
}

// --- 获取签名用的日期串 ---
function getAmzDate(date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
}
function getDateStamp(amzDate) {
  return amzDate.slice(0, 8);
}

// --- URI 编码（S3 规范：不编码斜杠的场景由调用方控制）---
function uriEncode(str, encodeSlash = true) {
  let result = '';
  for (const ch of encodeURIComponent(str)) {
    if (ch === '%') {
      // 已编码，保持大写
      result += ch;
    } else if (ch === '/') {
      result += encodeSlash ? '%2F' : '/';
    } else {
      result += ch;
    }
  }
  return result.replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

// ============================================================
// 生成预签名 URL（GET 下载 / PUT 上传）
// config: { endpoint, bucket, region, accessKeyId, secretAccessKey, forcePathStyle }
// ============================================================
export async function presignUrl(config, key, options = {}) {
  const {
    method = 'GET',
    expiresIn = 86400,     // 默认 1 天
    contentType = '',
    extraQuery = {},
  } = options;

  const endpoint = normalizeEndpoint(config.endpoint);
  const region = config.region || 'auto';
  const service = 's3';
  const amzDate = getAmzDate(new Date());
  const dateStamp = getDateStamp(amzDate);

  // host
  const url = new URL(endpoint);
  const isPathStyle = config.forcePathStyle !== false; // 默认 path-style，兼容更多 S3
  const host = url.host;

  let canonicalUri;
  let pathForUrl;
  if (isPathStyle) {
    canonicalUri = `/${config.bucket}/${uriEncode(key, false)}`;
    pathForUrl = `/${config.bucket}/${uriEncode(key, false)}`;
  } else {
    // virtual-host style: bucket.host
    canonicalUri = `/${uriEncode(key, false)}`;
    pathForUrl = `/${uriEncode(key, false)}`;
  }

  // 查询参数
  const queryParams = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${config.accessKeyId}/${dateStamp}/${region}/${service}/aws4_request`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresIn),
    'X-Amz-SignedHeaders': 'host',
    ...extraQuery,
  };
  // 排序并编码
  // PUT 预签名时把 Content-Type 一起签进去，避免前端/代理 PUT 时头不匹配
  const signedHeaders = contentType ? 'content-type;host' : 'host';
  queryParams['X-Amz-SignedHeaders'] = signedHeaders;
  const canonicalHeaders = contentType
    ? `content-type:${contentType}\nhost:${host}\n`
    : `host:${host}\n`;

  const sortedKeys = Object.keys(queryParams).sort();
  const canonicalQueryString = sortedKeys
    .map(k => `${uriEncode(k)}=${uriEncode(queryParams[k])}`)
    .join('&');

  const payloadHash = 'UNSIGNED-PAYLOAD';

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    `${dateStamp}/${region}/${service}/aws4_request`,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  // 派生签名密钥
  const kDate = await hmacSha256('AWS4' + config.secretAccessKey, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = [...new Uint8Array(await hmacSha256(kSigning, stringToSign))]
    .map(b => b.toString(16).padStart(2, '0')).join('');

  const baseUrl = isPathStyle
    ? `${endpoint.replace(/\/$/, '')}${pathForUrl}`
    : `${url.protocol}//${config.bucket}.${host}${pathForUrl}`;

  return `${baseUrl}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}

// ============================================================
// 直接请求 S3 API（列目录 / 删除 / 重命名 / 上传）
// ============================================================
async function signAndFetch(config, { method, key = '', query = {}, headers = {}, body = null }) {
  const endpoint = normalizeEndpoint(config.endpoint);
  const region = config.region || 'auto';
  const service = 's3';
  const amzDate = getAmzDate(new Date());
  const dateStamp = getDateStamp(amzDate);
  const url = new URL(endpoint);
  const host = url.host;
  const isPathStyle = config.forcePathStyle !== false;

  const canonicalUri = isPathStyle
    ? `/${config.bucket}/${uriEncode(key, false)}`
    : `/${uriEncode(key, false)}`;

  const allHeaders = {
    host,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': body ? await sha256Hex(body) : 'UNSIGNED-PAYLOAD',
    ...headers,
  };

  const sortedHeaderKeys = Object.keys(allHeaders).sort();
  const canonicalHeaders = sortedHeaderKeys.map(k => `${k}:${allHeaders[k].trim()}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const sortedQueryKeys = Object.keys(query).sort();
  const canonicalQueryString = sortedQueryKeys
    .map(k => `${uriEncode(k)}=${uriEncode(query[k])}`)
    .join('&');

  const payloadHash = allHeaders['x-amz-content-sha256'];
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    `${dateStamp}/${region}/${service}/aws4_request`,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = await hmacSha256('AWS4' + config.secretAccessKey, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = [...new Uint8Array(await hmacSha256(kSigning, stringToSign))]
    .map(b => b.toString(16).padStart(2, '0')).join('');

  const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${dateStamp}/${region}/${service}/aws4_request, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const reqUrl = isPathStyle
    ? `${endpoint.replace(/\/$/, '')}/${config.bucket}/${uriEncode(key, false)}`
    : `${url.protocol}//${config.bucket}.${host}/${uriEncode(key, false)}`;

  const finalUrl = canonicalQueryString ? `${reqUrl}?${canonicalQueryString}` : reqUrl;
  const fetchHeaders = { ...allHeaders, authorization };
  delete fetchHeaders.host; // host 由 fetch 自动设置

  return await fetch(finalUrl, { method, headers: fetchHeaders, body });
}

// --- 列出目录（返回对象 + 公共前缀）---
export async function listBucket(config, prefix = '', delimiter = '/', continuationToken = '') {
  const query = {
    'list-type': '2',
    prefix,
    delimiter,
    'max-keys': '1000',
  };
  if (continuationToken) query['continuation-token'] = continuationToken;
  const res = await signAndFetch(config, { method: 'GET', query });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`列目录失败 ${res.status}: ${text}`);
  }
  const xml = await res.text();
  return parseListXml(xml);
}

// --- 删除对象 ---
export async function deleteObject(config, key) {
  const res = await signAndFetch(config, { method: 'DELETE', key });
  if (!res.ok && res.status !== 204) {
    const text = await res.text().catch(() => '');
    throw new Error(`删除失败 ${res.status}: ${text}`);
  }
  return true;
}

// --- 重命名（复制 + 删除原文件）---
export async function renameObject(config, srcKey, dstKey) {
  const endpoint = normalizeEndpoint(config.endpoint);
  const host = new URL(endpoint).host;
  const isPathStyle = config.forcePathStyle !== false;
  const copySource = isPathStyle
    ? `/${config.bucket}/${srcKey.split('/').map(encodeURIComponent).join('/')}`
    : `${config.bucket}/${srcKey.split('/').map(encodeURIComponent).join('/')}`;
  const res = await signAndFetch(config, {
    method: 'PUT',
    key: dstKey,
    headers: { 'x-amz-copy-source': copySource },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`重命名复制失败 ${res.status}: ${text}`);
  }
  await deleteObject(config, srcKey);
  return true;
}

// --- 解析 S3 ListBucket XML ---
function parseListXml(xml) {
  const getTag = (block, tag) => {
    const m = block.match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`));
    return m ? m[1].trim() : '';
  };
  const contents = [];
  const contentBlocks = xml.match(/<Contents>([\s\S]*?)<\/Contents>/g) || [];
  for (const block of contentBlocks) {
    const inner = block.replace(/<\/?Contents>/g, '');
    contents.push({
      key: getTag(inner, 'Key'),
      size: parseInt(getTag(inner, 'Size') || '0', 10),
      lastModified: getTag(inner, 'LastModified'),
      etag: getTag(inner, 'ETag'),
    });
  }
  const prefixes = [];
  const prefixBlocks = xml.match(/<CommonPrefixes>([\s\S]*?)<\/CommonPrefixes>/g) || [];
  for (const block of prefixBlocks) {
    const p = getTag(block.replace(/<\/?CommonPrefixes>/g, ''), 'Prefix');
    if (p) prefixes.push(p);
  }
  const isTruncated = getTag(xml, 'IsTruncated') === 'true';
  const nextToken = getTag(xml, 'NextContinuationToken');
  return { contents, prefixes, isTruncated, nextToken };
}

// --- 规范化 endpoint ---
function normalizeEndpoint(endpoint) {
  if (!endpoint) return '';
  let e = endpoint.trim();
  if (!/^https?:\/\//i.test(e)) e = 'https://' + e;
  return e.replace(/\/$/, '');
}

// --- 获取上传预签名 URL（签名放在 query，不经 Authorization 头） ---
export async function presignUploadUrl(config, key, contentType, expiresIn = 3600) {
  return await presignUrl(config, key, { method: 'PUT', expiresIn, contentType });
}

/* ============================================================
 * 以下为路由层适配（供 ../api/[[path]].js 使用）
 * 把 D1 中的配置（settings 行）转成 S3 config 并统一返回结构
 * ========================================================== */

export function jsonResp(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

// D1 settings 行 -> S3 config
function toS3Config(s) {
  return {
    endpoint: s.s3_endpoint,
    bucket: s.s3_bucket,
    region: s.s3_region || 'auto',
    accessKeyId: s.s3_access_key,
    secretAccessKey: s.s3_secret_key,
    forcePathStyle: !!s.s3_path_style,
  };
}

export async function s3Request(s, method, key, options = {}) {
  const cfg = toS3Config(s);
  const res = await signAndFetch(cfg, {
    method,
    key,
    query: options.query || {},
    headers: options.headers || {},
    body: options.body || null,
  });
  return { response: res, status: res.status, body: res };
}

export async function listObjects(s, prefix) {
  const cfg = toS3Config(s);
  const r = await listBucket(cfg, prefix, '/');
  return {
    files: r.contents.filter((c) => c.key && c.key !== prefix),
    prefixes: r.prefixes || [],
    isTruncated: r.isTruncated,
    nextToken: r.nextToken,
  };
}

export async function deleteObjectByKey(s, key) {
  return deleteObject(toS3Config(s), key);
}

export async function copyObject(s, srcKey, dstKey) {
  const cfg = toS3Config(s);
  const host = new URL(normalizeEndpoint(cfg.endpoint)).host;
  const enc = (k) => k.split('/').map(encodeURIComponent).join('/');
  const copySource = cfg.forcePathStyle ? `/${cfg.bucket}/${enc(srcKey)}` : `${cfg.bucket}/${enc(srcKey)}`;
  const res = await signAndFetch(cfg, { method: 'PUT', key: dstKey, headers: { 'x-amz-copy-source': copySource } });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`复制失败 ${res.status}: ${t}`);
  }
  return true;
}

export async function headObject(s, key) {
  const { response } = await s3Request(s, 'HEAD', key);
  if (!response.ok) return null;
  return {
    size: parseInt(response.headers.get('Content-Length') || '0', 10),
    contentType: response.headers.get('Content-Type') || 'application/octet-stream',
    etag: response.headers.get('ETag') || '',
    lastModified: response.headers.get('Last-Modified') || '',
  };
}

export function publicUrl(s, key) {
  const base = String(s.cdn_base || '').replace(/\/+$/, '');
  return `${base}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

export async function presignedGetUrl(s, key, expiresIn = 86400, extra = {}) {
  const cfg = toS3Config(s);
  const extraQuery = {};
  if (extra.responseContentType) extraQuery['response-content-type'] = extra.responseContentType;
  if (extra.responseContentDisposition) extraQuery['response-content-disposition'] = extra.responseContentDisposition;
  return presignUrl(cfg, key, { method: 'GET', expiresIn, extraQuery });
}

// 基于 D1 settings 行生成预签名 PUT URL
export async function presignedPutUrl(s, key, contentType, expiresIn = 3600) {
  return presignUploadUrl(toS3Config(s), key, contentType, expiresIn);
}

// 用预签名 URL 做 PUT（签名在 query，兼容会剥离 Authorization 头的 CDN / 代理）
export async function putObjectPresigned(s, key, body, contentType) {
  const url = await presignedPutUrl(s, key, contentType);
  const res = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body,
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`上传失败 ${res.status}: ${t}`);
  }
  return true;
}

export async function putObject(s, key, body, contentType = 'application/octet-stream') {
  return putObjectPresigned(s, key, body, contentType);
}

// 兼容旧命名
