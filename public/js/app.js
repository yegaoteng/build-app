// Cloud Share 前端 · 与 functions/api/[[path]].js 契约严格对齐
// 鉴权走 HttpOnly Cookie（cf_share_session），前端不保存任何 token
const $ = (id) => document.getElementById(id);
const ICONS = ['folder', 'image', 'video', 'audio', 'pdf', 'archive', 'doc', 'box'];

const state = {
  logged: false,
  mounts: [],
  curMount: null,     // 当前挂载对象 {id,name,path,icon}
  path: '',           // 相对挂载前缀的路径，如 "图片素材"
  files: [],
  folders: [],
  loading: false,
};

function svgIcon(name, cls = '') {
  return `<svg class="${cls}" viewBox="0 0 24 24"><use href="#i-${ICONS.includes(name) ? name : 'box'}"></use></svg>`;
}

function shortPath(p) {
  const s = String(p || '').replace(/^\/+|\/+$/g, '');
  if (!s) return '根目录';
  const a = s.split('/').filter(Boolean);
  return a[a.length - 1];
}

// 当前目录的完整 key 前缀（用于重命名 prefix、上传 prefix）
function fullPrefix() {
  const base = String(state.curMount?.path || '').replace(/^\/+|\/+$/g, '');
  const rel = String(state.path || '').replace(/^\/+|\/+$/g, '');
  return [base, rel].filter(Boolean).join('/');
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&quot;', "'": '&#39;' }[ch]));
}

async function req(path, opts = {}) {
  const r = await fetch('/api' + path, { credentials: 'same-origin', ...opts });
  let d = {};
  try { d = await r.json(); } catch (e) { /* 非 JSON 响应 */ }
  if (!r.ok || d.ok === false) throw new Error(d.error || ('HTTP ' + r.status));
  return d;
}

function fmtSize(n) {
  n = Number(n || 0);
  if (!n) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(i ? 1 : 0) + ' ' + u[i];
}

let toastTimer;
function toast(msg) {
  let el = document.querySelector('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); }
  el.textContent = msg;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

function setLogged(on) {
  state.logged = on;
  $('btnLogin').innerHTML = `<svg class="ic16"><use href="#i-key"></use></svg><span class="btn-txt">${on ? '退出' : '登录'}</span>`;
  $('btnUpload').classList.toggle('hidden', !on);
}

function show(id) {
  ['viewHome', 'viewList', 'viewAdmin'].forEach(v => $(v).classList.toggle('hidden', v !== id));
}

// ===== 站点信息 =====
async function loadSite() {
  const d = await req('/site');
  const title = d.site_title || 'Cloud Share';
  $('siteTitle').textContent = title;
  $('heroTitle').textContent = title;
  document.title = title + ' · 文件分享';
  state.mounts = d.mounts || [];
  renderMounts();
}

function renderMounts() {
  const g = $('mountGrid');
  g.innerHTML = state.mounts.map(m => `
    <div class="mount-card" data-id="${m.id}">
      <div class="mount-icon">${svgIcon(m.icon || 'folder', 'ic36')}</div>
      <div class="mount-name">${escapeHtml(m.name)}</div>
      <div class="mount-path">${escapeHtml(shortPath(m.path))}</div>
    </div>`).join('');
  g.querySelectorAll('.mount-card').forEach(c => c.onclick = () => {
    state.curMount = state.mounts.find(m => String(m.id) === String(c.dataset.id));
    state.path = '';
    show('viewList');
    loadList();
  });
  $('homeEmpty').classList.toggle('hidden', state.mounts.length > 0);
}

// ===== 目录浏览（带骨架加载动画，真实拉取 /api/list）=====
async function loadList() {
  if (!state.curMount) return;
  state.loading = true;
  $('listEmpty').classList.add('hidden');
  $('fileList').classList.add('hidden');
  $('listSkeleton').classList.remove('hidden');
  renderBreadcrumb();
  const t0 = Date.now();
  try {
    const d = await req('/list?mount=' + encodeURIComponent(state.curMount.id) + '&path=' + encodeURIComponent(state.path));
    state.files = d.files || [];
    state.folders = d.folders || [];
    renderList();
  } catch (e) {
    state.files = []; state.folders = [];
    renderList();
    $('listEmpty').textContent = '加载失败：' + e.message;
    $('listEmpty').classList.remove('hidden');
  } finally {
    // 至少展示 350ms 骨架动画，避免网络快时闪烁
    const wait = Math.max(0, 350 - (Date.now() - t0));
    setTimeout(() => { $('listSkeleton').classList.add('hidden'); $('fileList').classList.remove('hidden'); state.loading = false; }, wait);
  }
}

function renderBreadcrumb() {
  let html = `<span class="crumb root" data-i="-1">${svgIcon('folder', 'ic14')}${escapeHtml(state.curMount?.name || '首页')}</span>`;
  const parts = String(state.path || '').split('/').filter(Boolean);
  parts.forEach((p, i) => {
    html += `<span class="sep">${svgIcon('chevron')}</span><span class="crumb${i === parts.length - 1 ? ' cur' : ''}" data-i="${i}">${escapeHtml(p)}</span>`;
  });
  $('breadcrumb').innerHTML = html;
  $('breadcrumb').querySelectorAll('.crumb').forEach(c => c.onclick = () => {
    const i = Number(c.dataset.i);
    if (i < 0) { show('viewHome'); }
    else { state.path = parts.slice(0, i + 1).join('/'); loadList(); }
  });
}

function iconOf(name) {
  const e = (name.split('.').pop() || '').toLowerCase();
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'avif'].includes(e)) return 'image';
  if (['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi'].includes(e)) return 'video';
  if (['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg'].includes(e)) return 'audio';
  if (e === 'pdf') return 'pdf';
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(e)) return 'archive';
  return 'doc';
}

function renderList() {
  const el = $('fileList');
  let idx = 0;
  let html = '';
  state.folders.forEach(f => {
    const i = idx++;
    html += `<div class="file-item folder" data-i="${i}" data-kind="folder" style="animation-delay:${Math.min(i * 30, 240)}ms">
      <div class="file-icon">${svgIcon('folder')}</div>
      <div class="file-info"><div class="file-name">${escapeHtml(f.name)}</div><div class="file-size">文件夹</div></div>
      <div class="file-ops"></div></div>`;
  });
  state.files.forEach(f => {
    const i = idx++;
    const ops = state.logged
      ? `<button class="op" data-act="view" title="预览"><svg class="ic16"><use href="#i-eye"></use></svg></button>
         <button class="op" data-act="ren" title="重命名"><svg class="ic16"><use href="#i-pen"></use></svg></button>
         <button class="op danger" data-act="del" title="删除"><svg class="ic16"><use href="#i-trash"></use></svg></button>`
      : `<button class="op download" data-act="dl" title="下载"><svg class="ic16"><use href="#i-download"></use></svg></button>`;
    html += `<div class="file-item file" data-i="${i}" data-kind="file" style="animation-delay:${Math.min(i * 30, 240)}ms">
      <div class="file-icon">${svgIcon(iconOf(f.name))}</div>
      <div class="file-info"><div class="file-name">${escapeHtml(f.name)}</div><div class="file-size">${fmtSize(f.size)}</div></div>
      <div class="file-ops">${ops}</div></div>`;
  });
  el.innerHTML = html;
  $('listEmpty').textContent = '此文件夹为空';
  $('listEmpty').classList.toggle('hidden', idx > 0);

  el.querySelectorAll('.file-item').forEach(row => {
    const i = Number(row.dataset.i);
    const isFolder = row.dataset.kind === 'folder';
    const f = isFolder ? state.folders[i] : state.files[i - state.folders.length];
    row.onclick = (e) => {
      const btn = e.target.closest('.op');
      if (btn) { e.stopPropagation(); handleAct(btn.dataset.act, f); return; }
      if (isFolder) { state.path = state.path ? state.path + '/' + f.name : f.name; loadList(); }
      else preview(f);
    };
    row.ondblclick = () => { if (!isFolder) preview(f); };
  });
}

async function handleAct(act, f) {
  if (act === 'dl') return download(f);
  if (act === 'view') return preview(f);
  if (act === 'ren') {
    const nn = prompt('重命名为', f.name);
    if (!nn || nn === f.name) return;
    try {
      await req('/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: f.key, name: nn.trim(), prefix: dirOf(f.key) }) });
      toast('已重命名'); loadList();
    } catch (e) { toast('失败：' + e.message); }
  }
  if (act === 'del') {
    if (!confirm('确认删除 ' + f.name + ' ?')) return;
    try {
      await req('/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: f.key }) });
      toast('已删除'); loadList();
    } catch (e) { toast('删除失败：' + e.message); }
  }
}

function dirOf(key) {
  const i = String(key).lastIndexOf('/');
  return i >= 0 ? key.slice(0, i) : '';
}

// ===== 预览 / 下载 =====
async function resolveUrl(key, inline) {
  const d = await req('/url?key=' + encodeURIComponent(key) + (inline ? '&inline=1' : ''));
  return d.url;
}

async function preview(f) {
  const body = $('viewerBody');
  $('viewerTitle').textContent = f.name;
  $('viewer').classList.remove('hidden');
  body.innerHTML = '<div class="loading"><div class="spinner"></div><span>加载中...</span></div>';
  try {
    const url = await resolveUrl(f.key, true);
    const e = (f.name.split('.').pop() || '').toLowerCase();
    body.innerHTML = '';
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'avif'].includes(e)) body.innerHTML = `<img src="${url}" alt="">`;
    else if (['mp4', 'webm', 'mov', 'm4v', 'ogg'].includes(e)) body.innerHTML = `<video src="${url}" controls autoplay playsinline></video>`;
    else if (['mp3', 'wav', 'flac', 'm4a', 'aac'].includes(e)) body.innerHTML = `<audio src="${url}" controls autoplay></audio>`;
    else if (e === 'pdf') body.innerHTML = `<iframe src="${url}"></iframe>`;
    else if (f.isText) {
      const r = await fetch('/api/text?key=' + encodeURIComponent(f.key), { credentials: 'same-origin' });
      body.innerHTML = `<pre class="code">${escapeHtml(await r.text())}</pre>`;
    } else {
      body.innerHTML = `<div class="loading err"><span>该格式暂不支持在线预览</span><a class="btn primary" href="${url}" target="_blank" download>下载查看</a></div>`;
    }
  } catch (e) {
    body.innerHTML = `<div class="loading err"><span>预览失败：${escapeHtml(e.message)}</span></div>`;
  }
}

async function download(f) {
  try {
    const url = await resolveUrl(f.key, false);
    const a = document.createElement('a');
    a.href = url; a.download = f.name; a.target = '_blank';
    document.body.appendChild(a); a.click(); a.remove();
  } catch (e) { toast('下载失败：' + e.message); }
}

$('viewerClose').onclick = () => { $('viewer').classList.add('hidden'); $('viewerBody').innerHTML = ''; };
$('viewer').onclick = (e) => { if (e.target === $('viewer')) $('viewerClose').click(); };
$('btnBack').onclick = () => {
  if (state.loading) return;
  const p = String(state.path).split('/').filter(Boolean);
  if (p.length) { p.pop(); state.path = p.join('/'); loadList(); }
  else show('viewHome');
};

// ===== 登录（Cookie 会话，密码只存环境变量）=====
function openLogin() { $('loginModal').classList.remove('hidden'); $('pwInput').value = ''; $('pwInput').focus(); }
function closeLogin() { $('loginModal').classList.add('hidden'); }
$('btnLogin').onclick = () => state.logged ? doLogout() : openLogin();
$('pwSubmit').onclick = async () => {
  const pw = $('pwInput').value;
  if (!pw) return toast('请输入密码');
  try {
    await req('/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) });
    setLogged(true); closeLogin(); toast('登录成功'); renderList();
  } catch (e) { toast(e.message); }
};
$('pwInput').keydown = (e) => { if (e.key === 'Enter') $('pwSubmit').click(); };
document.querySelectorAll('#loginModal [data-close]').forEach(el => el.onclick = closeLogin);
async function doLogout() {
  try { await req('/logout', { method: 'POST' }); } catch (e) { /* 忽略 */ }
  setLogged(false); toast('已退出'); renderList();
}

// ===== 后台 =====
$('btnAdmin').onclick = () => { if (state.logged) { loadAdmin(); show('viewAdmin'); } else openLogin(); };
$('brand').onclick = () => show('viewHome');
document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === t));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === 'tab-' + t.dataset.tab));
});

async function loadAdmin() {
  try {
    const c = await req('/config');
    $('cfgEndpoint').value = c.s3_endpoint || '';
    $('cfgBucket').value = c.s3_bucket || '';
    $('cfgRegion').value = c.s3_region || 'auto';
    $('cfgAk').value = c.s3_access_key || '';
    $('cfgSk').value = '';
    $('skHint').textContent = c.s3_secret_key_set ? '已配置，留空表示不修改' : '未配置';
    $('cfgTitle').value = c.site_title || '';
    $('cfgPathStyle').checked = !!c.s3_path_style;
    $('cfgCdnEnabled').checked = !!c.cdn_enabled;
    $('cfgCdn').value = c.cdn_base || '';
    $('cfgExp').value = c.sign_expires || 86400;
    $('cfgForceDl').checked = !!c.force_download;
    await loadMounts();
  } catch (e) { toast('读取配置失败：' + e.message); }
}

$('saveS3').onclick = async () => {
  const body = {
    s3_endpoint: $('cfgEndpoint').value.trim(), s3_bucket: $('cfgBucket').value.trim(),
    s3_region: $('cfgRegion').value.trim() || 'auto', s3_access_key: $('cfgAk').value.trim(),
    s3_path_style: $('cfgPathStyle').checked, site_title: $('cfgTitle').value.trim(),
  };
  if ($('cfgSk').value) body.s3_secret_key = $('cfgSk').value;
  try { await req('/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); toast('S3 配置已保存'); loadSite(); loadAdmin(); }
  catch (e) { toast('保存失败：' + e.message); }
};
$('saveCdn').onclick = async () => {
  const body = {
    cdn_enabled: $('cfgCdnEnabled').checked, cdn_base: $('cfgCdn').value.trim().replace(/\/+$/, ''),
    sign_expires: Number($('cfgExp').value) || 86400, force_download: $('cfgForceDl').checked,
  };
  try { await req('/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); toast('链接配置已保存'); }
  catch (e) { toast('保存失败：' + e.message); }
};

let mountsCache = [];
async function loadMounts() {
  const d = await req('/mounts');
  mountsCache = d.mounts || [];
  $('mountBody').innerHTML = mountsCache.map(m => `
    <tr>
      <td class="name"><span class="mi">${svgIcon(m.icon || 'folder')}${escapeHtml(m.name)}</span></td>
      <td class="path">/${escapeHtml(m.path || '')}</td>
      <td class="${m.enabled ? 'ok' : 'off'}">${m.enabled ? '启用' : '停用'}</td>
      <td><button class="op txt" data-act="edit" data-id="${m.id}">编辑</button>
          <button class="op danger" data-act="del" data-id="${m.id}"><svg class="ic16"><use href="#i-trash"></use></svg></button></td>
    </tr>`).join('');
  $('mountBody').querySelectorAll('button').forEach(b => b.onclick = async () => {
    const id = b.dataset.id;
    if (b.dataset.act === 'del') {
      if (!confirm('删除该挂载？')) return;
      try { await req('/mounts/' + id, { method: 'DELETE' }); loadMounts(); loadSite(); toast('已删除'); }
      catch (e) { toast(e.message); }
    } else {
      const m = mountsCache.find(x => String(x.id) === String(id));
      if (!m) return;
      $('mId').value = m.id; $('mName').value = m.name; $('mPath').value = m.path || '';
      $('mIcon').value = m.icon || 'folder'; $('mSort').value = m.sort || 0; $('mEnabled').checked = !!m.enabled;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });
}

$('mountForm').onsubmit = async (e) => {
  e.preventDefault();
  const body = {
    name: $('mName').value.trim(), path: $('mPath').value.trim(),
    icon: $('mIcon').value, sort: Number($('mSort').value) || 0, enabled: $('mEnabled').checked,
  };
  const id = $('mId').value;
  try {
    if (id) await req('/mounts/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    else await req('/mounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    toast('挂载已保存'); $('mId').value = ''; e.target.reset();
    await loadMounts(); await loadSite();
  } catch (err) { toast('保存失败：' + err.message); }
};
$('mCancel').onclick = () => { $('mId').value = ''; $('mountForm').reset(); };

// ===== 上传（走 /api/upload 表单，由 Worker 转发到 S3）=====
$('btnUpload').onclick = () => { if (state.logged) $('fileInput').click(); };
$('fileInput').onchange = async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  for (const f of files) {
    const fd = new FormData();
    fd.append('file', f);
    fd.append('prefix', fullPrefix());
    try {
      await req('/upload', { method: 'POST', body: fd });
      toast(f.name + ' 上传成功');
    } catch (err) { toast(f.name + '：' + err.message); }
  }
  loadList();
};

// ===== 初始化 =====
(async function init() {
  try { await loadSite(); } catch (e) { toast('站点加载失败：' + e.message); }
  try { const d = await req('/me'); state.logged = !!d.ok; } catch (e) { state.logged = false; }
  setLogged(state.logged);
  show('viewHome');
})();
