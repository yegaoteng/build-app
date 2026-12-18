// ===== 状态 =====
const state = {
  logged: false,
  view: 'home',
  mounts: [],
  path: '',
  mountBase: '',       // 当前挂载前缀
  mountName: '',
  files: [],
  loading: false,
  adminTab: 's3',
  hasSk: false,
};

const $ = (id) => document.getElementById(id);
const ICONS = ['folder', 'image', 'video', 'audio', 'pdf', 'archive', 'doc', 'box'];

function svgIcon(name, cls = '') {
  const id = ICONS.includes(name) ? name : 'box';
  return `<svg class="${cls}" viewBox="0 0 24 24"><use href="#i-${id}"></use></svg>`;
}

// 挂载路径只显示 “/” 后面的最后一段：a/b/c -> c
function shortPath(p) {
  const s = String(p || '').replace(/^\/+|\/+$/g, '');
  if (!s) return '根目录';
  const parts = s.split('/').filter(Boolean);
  return parts[parts.length - 1];
}

async function req(url, opts = {}) {
  const r = await fetch(url, opts);
  let d = {};
  try { d = await r.json(); } catch (e) { /* 空响应 */ }
  if (!r.ok || d.ok === false) throw new Error(d.error || ('HTTP ' + r.status));
  return d;
}

function fmtSize(n) {
  if (n === null || n === undefined || n === '') return '-';
  n = Number(n);
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

let toastTimer;
function toast(msg) {
  let el = $('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); }
  el.textContent = msg;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

function setLogged(on) {
  state.logged = on;
  $('btnLogin').innerHTML = on
    ? '<svg class="ic16"><use href="#i-key"></use></svg><span class="btn-txt">退出</span>'
    : '<svg class="ic16"><use href="#i-key"></use></svg><span class="btn-txt">登录</span>';
  $('btnUpload').classList.toggle('hidden', !on);
}

function show(id) {
  ['viewHome', 'viewList', 'viewAdmin'].forEach(v => $(v).classList.toggle('hidden', v !== id));
  state.view = id === 'viewList' ? 'list' : (id === 'viewAdmin' ? 'admin' : 'home');
}

// ===== 站点 & 挂载 =====
async function loadSite() {
  const d = await req('/api/site');
  if (d.title) { $('siteTitle').textContent = d.title; $('heroTitle').textContent = d.title; document.title = d.title + ' · 文件分享'; }
  state.mounts = d.mounts || [];
  renderMounts();
}

function renderMounts() {
  const g = $('mountGrid');
  g.innerHTML = state.mounts.map(m => `
    <div class="mount-card" data-name="${encodeURIComponent(m.name)}" data-path="${encodeURIComponent(m.path || '')}">
      <div class="mount-icon">${svgIcon(m.icon || 'folder', 'ic36')}</div>
      <div class="mount-name">${escapeHtml(m.name)}</div>
      <div class="mount-path">${escapeHtml(shortPath(m.path))}</div>
    </div>`).join('');
  g.querySelectorAll('.mount-card').forEach(c => c.onclick = () => openMount(decodeURIComponent(c.dataset.name), decodeURIComponent(c.dataset.path)));
  $('homeEmpty').classList.toggle('hidden', state.mounts.length > 0);
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&quot;', "'": '&#39;' }[ch]));
}

// 进入挂载目录：先显示骨架动画，再拉取真实文件
function openMount(name, path) {
  state.mountName = name;
  state.mountBase = path || '';
  state.path = '';
  show('viewList');
  loadList();
}

async function loadList() {
  state.loading = true;
  $('listEmpty').classList.add('hidden');
  $('fileList').classList.add('hidden');
  $('listSkeleton').classList.remove('hidden');
  renderBreadcrumb();
  const t0 = Date.now();
  try {
    const d = await req('/api/list?prefix=' + encodeURIComponent(state.mountBase + state.path));
    state.files = (d.files || []).map(f => ({ ...f, name: f.key.slice((state.mountBase + state.path).replace(/^\/+/, '').length).replace(/^\/+/, '') }));
    renderList();
  } catch (e) {
    toast('加载失败: ' + e.message);
    $('listEmpty').textContent = '加载失败: ' + e.message;
    $('listEmpty').classList.remove('hidden');
  } finally {
    // 至少展示 350ms 动画，避免闪烁
    const wait = Math.max(0, 350 - (Date.now() - t0));
    setTimeout(() => { $('listSkeleton').classList.add('hidden'); $('fileList').classList.remove('hidden'); state.loading = false; }, wait);
  }
}

function renderBreadcrumb() {
  const b = $('breadcrumb');
  const rootName = state.mountName || '首页';
  let html = `<span class="crumb root" data-i="-1">${svgIcon('folder', 'ic14')}${escapeHtml(rootName)}</span>`;
  const parts = state.path.split('/').filter(Boolean);
  parts.forEach((p, i) => {
    html += `<span class="sep">${svgIcon('chevron')}</span><span class="crumb" data-i="${i}">${escapeHtml(p)}</span>`;
  });
  b.innerHTML = html;
  b.querySelectorAll('.crumb').forEach(c => c.onclick = () => {
    const i = Number(c.dataset.i);
    if (i < 0) { show('home'); renderMounts(); } 
    else { state.path = parts.slice(0, i + 1).join('/'); loadList(); }
  });
}

function iconOf(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'heic', 'avif'].includes(ext)) return 'image';
  if (['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg'].includes(ext)) return 'audio';
  if (ext === 'pdf') return 'pdf';
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(ext)) return 'archive';
  return 'doc';
}

function renderList() {
  const el = $('fileList');
  el.innerHTML = state.files.map((f, i) => {
    const ic = f.isDir ? 'folder' : iconOf(f.name);
    const ops = f.isDir
      ? (state.logged ? `<button class="op danger" data-act="del" data-i="${i}" title="删除"><svg class="ic16"><use href="#i-trash"></use></svg></button>` : '')
      : (state.logged
        ? `<button class="op" data-act="view" data-i="${i}" title="预览"><svg class="ic16"><use href="#i-eye"></use></svg></button>
           <button class="op" data-act="ren" data-i="${i}" title="重命名"><svg class="ic16"><use href="#i-pen"></use></svg></button>
           <button class="op danger" data-act="del" data-i="${i}" title="删除"><svg class="ic16"><use href="#i-trash"></use></svg></button>`
        : `<button class="op download" data-act="dl" data-i="${i}" title="下载"><svg class="ic16"><use href="#i-download"></use></svg></button>`);
    return `<div class="file-item ${f.isDir ? 'folder' : 'file'}" data-i="${i}" style="animation-delay:${Math.min(i * 30, 240)}ms">
      <div class="file-icon">${svgIcon(ic)}</div>
      <div class="file-info">
        <div class="file-name">${escapeHtml(f.name)}</div>
        <div class="file-size">${f.isDir ? '文件夹' : fmtSize(f.size)}</div>
      </div>
      <div class="file-ops">${ops}</div>
    </div>`;
  }).join('');
  $('listEmpty').textContent = '此文件夹为空';
  $('listEmpty').classList.toggle('hidden', state.files.length > 0);

  el.querySelectorAll('.file-item').forEach(row => {
    const f = state.files[Number(row.dataset.i)];
    row.onclick = (e) => {
      const btn = e.target.closest('.op');
      if (btn) { e.stopPropagation(); handleAct(btn.dataset.act, f); return; }
      if (f.isDir) { state.path = (state.path ? state.path + '/' : '') + f.name; loadList(); }
      else preview(f);
    };
    // 双击：文件预览，文件夹进入
    row.ondblclick = () => { if (!f.isDir) preview(f); };
  });
}

async function handleAct(act, f) {
  if (act === 'dl') return download(f);
  if (act === 'view') return preview(f);
  if (act === 'ren') {
    const nn = prompt('重命名为', f.name);
    if (!nn || nn === f.name) return;
    try { await req('/api/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: f.key, newName: nn }) }); toast('已重命名'); loadList(); }
    catch (e) { toast('失败: ' + e.message); }
  }
  if (act === 'del') {
    if (!confirm('确认删除 ' + f.name + ' ?')) return;
    try { await req('/api/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: f.key }) }); toast('已删除'); loadList(); }
    catch (e) { toast('删除失败: ' + e.message); }
  }
}

async function resolveUrl(key, filename) {
  const d = await req('/api/url?key=' + encodeURIComponent(key) + '&filename=' + encodeURIComponent(filename || ''));
  return d.url;
}

async function preview(f) {
  const body = $('viewerBody');
  $('viewerTitle').textContent = f.name;
  $('viewer').classList.remove('hidden');
  body.innerHTML = '<div class="loading"><div class="spinner"></div><span>加载中...</span></div>';
  try {
    const url = await resolveUrl(f.key, f.name);
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    body.innerHTML = '';
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'avif'].includes(ext)) body.innerHTML = `<img src="${url}" alt="">`;
    else if (['mp4', 'webm', 'mov', 'm4v'].includes(ext)) body.innerHTML = `<video src="${url}" controls autoplay playsinline></video>`;
    else if (['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg'].includes(ext)) body.innerHTML = `<audio src="${url}" controls autoplay></audio>`;
    else if (ext === 'pdf') body.innerHTML = `<iframe src="${url}"></iframe>`;
    else if (['txt', 'md', 'json', 'js', 'css', 'html', 'xml', 'yml', 'log', 'csv'].includes(ext)) {
      const r = await fetch(url); body.innerHTML = `<pre class="code">${escapeHtml(await r.text())}</pre>`;
    } else {
      body.innerHTML = `<div class="loading err"><span>该格式暂不支持在线预览</span>
        <a class="btn primary" href="${url}" target="_blank" download>下载查看</a></div>`;
    }
  } catch (e) {
    body.innerHTML = `<div class="loading err"><span>预览失败: ${escapeHtml(e.message)}</span></div>`;
  }
}

async function download(f) {
  try {
    const url = await resolveUrl(f.key, f.name);
    const a = document.createElement('a'); a.href = url; a.download = f.name; a.target = '_blank';
    document.body.appendChild(a); a.click(); a.remove();
  } catch (e) { toast('下载失败: ' + e.message); }
}

$('viewerClose').onclick = () => { $('viewer').classList.add('hidden'); $('viewerBody').innerHTML = ''; };
$('viewer').onclick = (e) => { if (e.target === $('viewer')) $('viewerClose').click(); };
$('btnBack').onclick = () => {
  if (state.loading) return;
  if (state.path) { const p = state.path.split('/'); p.pop(); state.path = p.join('/'); loadList(); }
  else { show('home'); renderMounts(); }
};

// ===== 登录（密码只读环境变量，前端不保存） =====
function openLogin() { $('loginModal').classList.remove('hidden'); $('pwInput').value = ''; $('pwInput').focus(); }
function closeLogin() { $('loginModal').classList.add('hidden'); }
$('btnLogin').onclick = () => { state.logged ? doLogout() : openLogin(); };
$('pwSubmit').onclick = async () => {
  const pw = $('pwInput').value;
  if (!pw) return toast('请输入密码');
  try {
    await req('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) });
    setLogged(true); closeLogin(); toast('登录成功');
  } catch (e) { toast(e.message); }
};
$('pwInput').keydown = (e) => { if (e.key === 'Enter') $('pwSubmit').click(); };
document.querySelectorAll('#loginModal [data-close]').forEach(el => el.onclick = closeLogin);
async function doLogout() { try { await req('/api/logout', { method: 'POST' }); } catch (e) {} setLogged(false); toast('已退出'); }

// ===== 后台 =====
$('btnAdmin').onclick = () => { if (state.logged) { loadAdmin(); show('viewAdmin'); } else openLogin(); };
$('brand').onclick = () => show('home');

document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === t));
  state.adminTab = t.dataset.tab;
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === 'tab-' + state.adminTab));
});

async function loadAdmin() {
  try {
    const d = await req('/api/settings');
    const s = d.settings || {};
    $('cfgEndpoint').value = s.endpoint || ''; $('cfgBucket').value = s.bucket || '';
    $('cfgRegion').value = s.region || ''; $('cfgAk').value = s.accessKeyId || '';
    $('cfgSk').value = ''; $('cfgPathStyle').checked = s.pathStyle !== false;
    $('cfgTitle').value = s.title || ''; $('cfgCdn').value = s.cdnBase || '';
    $('cfgCdnEnabled').checked = !!s.cdnEnabled; $('cfgExp').value = s.expire || 86400;
    $('cfgForceDl').checked = !!s.forceDownload;
    $('skHint').textContent = s.hasSecretKey ? '已配置，留空表示不修改' : '未配置';
    loadMounts();
  } catch (e) { toast(e.message); }
}

$('saveS3').onclick = async () => {
  const body = {
    endpoint: $('cfgEndpoint').value.trim(), bucket: $('cfgBucket').value.trim(), region: $('cfgRegion').value.trim(),
    accessKeyId: $('cfgAk').value.trim(), pathStyle: $('cfgPathStyle').checked, title: $('cfgTitle').value.trim(),
  };
  if ($('cfgSk').value) body.secretAccessKey = $('cfgSk').value;
  try { await req('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); toast('S3 配置已保存'); loadSite(); }
  catch (e) { toast('保存失败: ' + e.message); }
};
$('saveCdn').onclick = async () => {
  const body = { cdnEnabled: $('cfgCdnEnabled').checked, cdnBase: $('cfgCdn').value.trim(), expire: Number($('cfgExp').value) || 86400, forceDownload: $('cfgForceDl').checked };
  try { await req('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); toast('链接配置已保存'); }
  catch (e) { toast('保存失败: ' + e.message); }
};

async function loadMounts() {
  const d = await req('/api/mounts');
  $('mountBody').innerHTML = (d.mounts || []).map(m => `
    <tr>
      <td class="name"><span class="mi">${svgIcon(m.icon || 'folder')}${escapeHtml(m.name)}</span></td>
      <td class="path">${escapeHtml(m.path || '')}</td>
      <td class="${m.enabled ? 'ok' : 'off'}">${m.enabled ? '启用' : '停用'}</td>
      <td><button class="op txt" data-act="edit" data-id="${m.id}">编辑</button>
          <button class="op danger" data-act="del" data-id="${m.id}"><svg class="ic16"><use href="#i-trash"></use></svg></button></td>
    </tr>`).join('');
  $('mountBody').querySelectorAll('button').forEach(b => b.onclick = async () => {
    const id = b.dataset.id;
    if (b.dataset.act === 'del') {
      if (!confirm('删除该挂载？')) return;
      try { await req('/api/mounts/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }); loadMounts(); loadSite(); toast('已删除'); }
      catch (e) { toast(e.message); }
    } else {
      const m = (state.mounts.length ? state.mounts : (d.mounts || [])).find(x => String(x.id) === id);
      if (!m) return;
      $('mId').value = m.id; $('mName').value = m.name; $('mPath').value = m.path || '';
      $('mIcon').value = m.icon || 'folder'; $('mSort').value = m.sort || 0; $('mEnabled').checked = !!m.enabled;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });
}

$('mountForm').onsubmit = async (e) => {
  e.preventDefault();
  const body = { id: $('mId').value || undefined, name: $('mName').value.trim(), path: $('mPath').value.trim(), icon: $('mIcon').value, sort: Number($('mSort').value) || 0, enabled: $('mEnabled').checked };
  try {
    await req('/api/mounts/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    toast('挂载已保存'); $('mId').value = ''; $('mName').value = ''; $('mPath').value = ''; e.target.reset();
    loadMounts(); loadSite();
  } catch (err) { toast('保存失败: ' + err.message); }
};
$('mCancel').onclick = () => $('mountForm').reset();

// ===== 上传 =====
$('btnUpload').onclick = () => { if (state.logged) $('fileInput').click(); };
$('fileInput').onchange = async (e) => {
  const files = [...e.target.files]; e.target.value = '';
  for (const f of files) {
    const key = (state.mountBase + state.path).replace(/^\/+/, '') + (state.path ? '/' : '') + f.name;
    try {
      const u = await req('/api/upload-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, contentType: f.type || 'application/octet-stream' }) });
      const r = await fetch(u.url, { method: 'PUT', headers: u.headers || {}, body: f });
      if (!r.ok) throw new Error('上传失败 HTTP ' + r.status);
      toast(f.name + ' 上传成功');
    } catch (err) { toast(f.name + ': ' + err.message); }
  }
  if (files.length) loadList();
};

// ===== 初始化 =====
init();
async function init() {
  try { await loadSite(); } catch (e) { toast('站点加载失败: ' + e.message); }
  try { state.logged = await req('/api/me').then(d => d.logged); } catch (e) {}
  setLogged(state.logged);
  show('home');
}
