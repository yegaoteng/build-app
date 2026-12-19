// Cloud Share 前端 · OpenList 风格：存储即挂载路径，可多桶，CDN 随存储配置
// 路由：真实路径 /挂载路径/子文件夹（History API，不刷新页面）；后台 /#/admin
// 鉴权走 HttpOnly Cookie（cf_share_session，7 天），前端不保存任何 token / 密码
const $ = (id) => document.getElementById(id);
const ICONS = ['folder', 'image', 'video', 'audio', 'pdf', 'archive', 'doc', 'box'];

const state = {
  logged: false,
  storages: [],
  tree: null,
  vpath: [],          // 首页虚拟目录层级（不在任何存储内时）
  curStorage: null,   // 当前存储（public 对象）
  bpath: '',          // 桶内相对路径
  files: [], folders: [], loading: false,
};

const svgIcon = (name, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24"><use href="#i-${ICONS.includes(name) ? name : 'box'}"></use></svg>`;
const escapeHtml = (s) => String(s || '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const lastSeg = (p) => (String(p || '').split('/').filter(Boolean).pop() || '根目录');

// ===== 全局加载转圈（所有异步动作统一） =====
let busyDepth = 0;
function busy(text = '加载中...') {
  busyDepth++;
  $('busyTxt').textContent = text;
  $('busy').classList.remove('hidden');
}
function unbusy() {
  busyDepth = Math.max(0, busyDepth - 1);
  if (!busyDepth) $('busy').classList.add('hidden');
}
async function withBusy(text, fn) {
  busy(text);
  try { return await fn(); } finally { unbusy(); }
}

async function req(path, opts = {}) {
  const { busy: busyText, ...fetchOpts } = opts;
  const run = async () => {
    const r = await fetch('/api' + path, { credentials: 'same-origin', ...fetchOpts });
    let d = {};
    try { d = await r.json(); } catch (e) { /* 非 JSON */ }
    if (!r.ok || d.ok === false) throw new Error(d.error || ('HTTP ' + r.status));
    return d;
  };
  return busyText ? withBusy(busyText, run) : run();
}

function fmtSize(n) {
  n = Number(n || 0);
  if (!n) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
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
function show(id) { ['viewHome', 'viewList', 'viewAdmin'].forEach(v => $(v).classList.toggle('hidden', v !== id)); }

// ===== 路由：真实路径 + History API，纯页面更新不刷新 =====
function pathSegs() {
  return location.pathname.split('/').filter(Boolean).map(s => {
    try { return decodeURIComponent(s); } catch (e) { return s; }
  });
}
const escSeg = (s) => encodeURIComponent(s);
const toPath = (segs) => '/' + segs.map(escSeg).join('/');
const storageBase = (s) => String(s?.mount_path || '').split('/').filter(Boolean);
function storagePath(s) { return '/' + storageBase(s).map(escSeg).join('/'); }
function listPath(extra = []) {
  const segs = [...storageBase(state.curStorage), ...String(state.bpath || '').split('/').filter(Boolean), ...extra];
  return '/' + segs.map(escSeg).join('/');
}
function navigate(path, replace = false) {
  // pushState / replaceState 只改地址栏，不触发请求、不刷新浏览器
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  if (location.hash && !path.includes('#')) history.replaceState(null, '', path);
  route();
}
function goAdmin() {
  if (location.pathname !== '/' || location.search) history.replaceState(null, '', '/');
  if (location.hash !== '#/admin') location.hash = '#/admin';
  else route();
}
function goHome() { navigate('/'); }

async function route() {
  // 后台优先（/#/admin）
  if (location.hash === '#/admin') {
    if (!state.logged) { openLogin(); return; }
    await withBusy('加载后台...', () => loadAdmin());
    show('viewAdmin');
    return;
  }
  const segs = pathSegs();
  if (!segs.length) {
    state.vpath = []; state.curStorage = null; state.bpath = '';
    show('viewHome'); renderHome();
    return;
  }
  // 最长匹配挂载路径：/媒体/视频专区/子目录 → 该存储 + 桶内路径 子目录
  let best = null, bestLen = 0;
  for (const s of state.storages) {
    const parts = storageBase(s);
    if (parts.length > 0 && parts.length <= segs.length
      && parts.every((p, i) => p === segs[i]) && parts.length > bestLen) {
      best = s; bestLen = parts.length;
    }
  }
  if (best) {
    state.curStorage = best;
    state.bpath = segs.slice(bestLen).join('/');
    state.vpath = [];
    show('viewList');
    await loadList();
  } else {
    state.vpath = segs;
    state.curStorage = null; state.bpath = '';
    show('viewHome'); renderHome();
    if (!nodeAt(segs)) toast('路径不存在：/' + segs.join('/'));
  }
}
window.addEventListener('hashchange', route);
window.addEventListener('popstate', route);

// ===== 站点 / 虚拟目录树 =====
async function loadSite() {
  const d = await req('/site', { busy: '加载站点...' });
  const title = d.site_title || 'Cloud Share';
  $('siteTitle').textContent = title;
  $('heroTitle').textContent = title;
  document.title = title + ' · 文件分享';
  state.storages = d.storages || [];
  state.tree = buildTree(state.storages);
  renderHome();
}

function buildTree(storages) {
  const root = { name: '', children: new Map(), storage: null };
  for (const s of storages) {
    const parts = storageBase(s);
    if (!parts.length) continue;
    let node = root;
    parts.forEach((seg, i) => {
      if (!node.children.has(seg)) node.children.set(seg, { name: seg, children: new Map(), storage: null });
      node = node.children.get(seg);
      if (i === parts.length - 1) node.storage = s;
    });
  }
  return root;
}
function nodeAt(vpath) {
  let n = state.tree;
  if (!n) return null;
  for (const seg of vpath) { n = n.children.get(seg); if (!n) break; }
  return n;
}

function renderHome() {
  const node = nodeAt(state.vpath);
  const crumb = $('homeCrumb');
  crumb.classList.toggle('hidden', state.vpath.length === 0);
  if (state.vpath.length) {
    let html = `<span class="crumb root" data-i="-1">${svgIcon('folder', 'ic14')}首页</span>`;
    state.vpath.forEach((seg, i) => {
      html += `<span class="sep">${svgIcon('chevron')}</span><span class="crumb${i === state.vpath.length - 1 ? ' cur' : ''}" data-i="${i}">${escapeHtml(seg)}</span>`;
    });
    crumb.innerHTML = html;
    crumb.querySelectorAll('.crumb').forEach(c => c.onclick = () => {
      const i = Number(c.dataset.i);
      navigate(i < 0 ? '/' : toPath(state.vpath.slice(0, i + 1)));
    });
  }

  const items = node ? [...node.children.values()] : [];
  items.sort((a, b) => {
    const sa = a.storage ? a.storage.sort : 0, sb = b.storage ? b.storage.sort : 0;
    return sa - sb || a.name.localeCompare(b.name);
  });
  if (node && node.storage) items.unshift({ ...node, name: '打开 ' + lastSeg(node.storage.mount_path), isSelf: true });

  $('mountGrid').innerHTML = items.map((it, i) => {
    const s = it.storage;
    const icon = s ? (s.icon || 'folder') : 'folder';
    const sub = it.isSelf ? '进入桶内文件' : (s ? (s.bucket || s.driver) : '目录');
    return `<div class="mount-card" data-i="${i}" style="animation-delay:${Math.min(i * 30, 240)}ms">
      <div class="mount-icon">${svgIcon(icon, 'ic36')}</div>
      <div class="mount-name">${escapeHtml(it.name)}</div>
      <div class="mount-path">${escapeHtml(sub)}</div>
    </div>`;
  }).join('');
  $('mountGrid').querySelectorAll('.mount-card').forEach(c => c.onclick = () => {
    const it = items[Number(c.dataset.i)];
    if (it.isSelf || (it.storage && it.children.size === 0)) navigate(storagePath(it.storage));
    else navigate(toPath([...state.vpath, it.name]));
  });
  $('homeEmpty').classList.toggle('hidden', items.length > 0);
}

// ===== 桶内目录浏览（骨架屏 + 全局转圈） =====
async function loadList() {
  if (!state.curStorage) return;
  state.loading = true;
  $('listEmpty').classList.add('hidden');
  $('fileList').classList.add('hidden');
  $('listSkeleton').classList.remove('hidden');
  renderBreadcrumb();
  const t0 = Date.now();
  try {
    const d = await req('/list?storage=' + encodeURIComponent(state.curStorage.id) + '&path=' + encodeURIComponent(state.bpath), { busy: '获取文件中...' });
    state.files = d.files || []; state.folders = d.folders || [];
    renderList();
  } catch (e) {
    state.files = []; state.folders = [];
    renderList();
    $('listEmpty').textContent = '加载失败：' + e.message;
    $('listEmpty').classList.remove('hidden');
  } finally {
    const wait = Math.max(0, 350 - (Date.now() - t0));
    setTimeout(() => { $('listSkeleton').classList.add('hidden'); $('fileList').classList.remove('hidden'); state.loading = false; }, wait);
  }
}

function renderBreadcrumb() {
  const mount = state.curStorage?.mount_path || '/';
  const rel = String(state.bpath || '').split('/').filter(Boolean);
  let html = `<span class="crumb root" data-i="-1">${svgIcon('folder', 'ic14')}${escapeHtml(lastSeg(mount))}</span>`;
  rel.forEach((p, i) => {
    html += `<span class="sep">${svgIcon('chevron')}</span><span class="crumb${i === rel.length - 1 ? ' cur' : ''}" data-i="${i}">${escapeHtml(p)}</span>`;
  });
  $('breadcrumb').innerHTML = html;
  $('breadcrumb').querySelectorAll('.crumb').forEach(c => c.onclick = () => {
    const i = Number(c.dataset.i);
    if (i < 0) navigate('/' + storageBase(state.curStorage).slice(0, -1).map(escSeg).join('/'));
    else navigate(toPath([...storageBase(state.curStorage), ...rel.slice(0, i + 1)]));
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
  let idx = 0, html = '';
  state.folders.forEach(f => {
    const i = idx++;
    html += `<div class="file-item folder" data-i="${i}" data-kind="folder" style="animation-delay:${Math.min(i * 30, 240)}ms">
      <div class="file-icon">${svgIcon('folder')}</div>
      <div class="file-info"><div class="file-name">${escapeHtml(f.name)}</div><div class="file-size">文件夹</div></div>
      <div class="file-ops"></div></div>`;
  });
  state.files.forEach(f => {
    const i = idx++;
    const ops = `<button class="op download" data-act="dl" title="下载"><svg class="ic16"><use href="#i-download"></use></svg></button>`
      + (state.logged
        ? `<button class="op" data-act="view" title="预览"><svg class="ic16"><use href="#i-eye"></use></svg></button>
           <button class="op" data-act="ren" title="重命名"><svg class="ic16"><use href="#i-pen"></use></svg></button>
           <button class="op danger" data-act="del" title="删除"><svg class="ic16"><use href="#i-trash"></use></svg></button>`
        : '');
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
      if (isFolder) navigate(listPath([f.name]));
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
        body: JSON.stringify({ storage: state.curStorage.id, key: f.key, name: nn.trim() }), busy: '重命名中...' });
      toast('已重命名'); await loadList();
    } catch (e) { toast('失败：' + e.message); }
  }
  if (act === 'del') {
    if (!confirm('确认删除 ' + f.name + ' ?')) return;
    try {
      await req('/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ storage: state.curStorage.id, key: f.key }), busy: '删除中...' });
      toast('已删除'); await loadList();
    } catch (e) { toast('删除失败：' + e.message); }
  }
}

// ===== 预览 / 下载 =====
async function resolveUrl(key, inline) {
  const d = await req('/url?storage=' + encodeURIComponent(state.curStorage.id)
    + '&key=' + encodeURIComponent(key) + (inline ? '&inline=1' : ''));
  return d.url;
}
function viewerLoading(text) {
  $('viewerBody').innerHTML = `<div class="loading"><div class="loading-ring"></div><span>${escapeHtml(text)}</span></div>`;
}
async function preview(f) {
  const body = $('viewerBody');
  $('viewerTitle').textContent = f.name;
  $('viewer').classList.remove('hidden');
  viewerLoading('加载中...');
  try {
    const url = await req('/url?storage=' + encodeURIComponent(state.curStorage.id)
      + '&key=' + encodeURIComponent(f.key) + '&inline=1', { busy: '获取预览地址...' });
    const link = url.url;
    const e = (f.name.split('.').pop() || '').toLowerCase();
    body.innerHTML = '';
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'avif'].includes(e)) {
      viewerLoading('图片加载中...');
      const img = new Image();
      img.alt = f.name;
      img.onload = img.onerror = () => { body.innerHTML = ''; body.appendChild(img); };
      img.src = link;
    }
    else if (['mp4', 'webm', 'mov', 'm4v', 'ogg'].includes(e)) body.innerHTML = `<video src="${link}" controls autoplay playsinline></video>`;
    else if (['mp3', 'wav', 'flac', 'm4a', 'aac'].includes(e)) body.innerHTML = `<audio src="${link}" controls autoplay></audio>`;
    else if (e === 'pdf') { viewerLoading('文档加载中...'); body.innerHTML = `<iframe src="${link}"></iframe>`; }
    else if (f.isText) {
      viewerLoading('读取文本...');
      const r = await fetch('/api/text?storage=' + encodeURIComponent(state.curStorage.id) + '&key=' + encodeURIComponent(f.key), { credentials: 'same-origin' });
      body.innerHTML = `<pre class="code">${escapeHtml(await r.text())}</pre>`;
    } else {
      body.innerHTML = `<div class="loading err"><span>该格式暂不支持在线预览</span><a class="btn primary" href="${link}" target="_blank" download>下载查看</a></div>`;
    }
  } catch (e) { body.innerHTML = `<div class="loading err"><span>预览失败：${escapeHtml(e.message)}</span></div>`; }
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
  const rel = String(state.bpath || '').split('/').filter(Boolean);
  if (rel.length) navigate(toPath([...storageBase(state.curStorage), ...rel.slice(0, -1)]));
  else navigate('/' + storageBase(state.curStorage).slice(0, -1).map(escSeg).join('/'));
};

// ===== 登录（Cookie 会话 7 天，密码只存环境变量） =====
function openLogin() { $('loginModal').classList.remove('hidden'); $('pwInput').value = ''; setTimeout(() => $('pwInput').focus(), 60); }
function closeLogin(skipRoute = false) {
  $('loginModal').classList.add('hidden');
  if (location.hash === '#/admin') {
    history.replaceState(null, '', '/');
    if (!skipRoute) route();
  }
}
$('btnLogin').onclick = () => state.logged ? doLogout() : openLogin();
$('pwSubmit').onclick = async () => {
  const pw = $('pwInput').value;
  if (!pw) return toast('请输入密码');
  const wasAdmin = location.hash === '#/admin';
  try {
    await req('/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pw }), busy: '登录中...' });
    setLogged(true); closeLogin(wasAdmin); toast('登录成功'); renderList();
    if (wasAdmin) location.hash = '#/admin';   // hashchange → 自动进后台
  } catch (e) { toast(e.message); }
};
$('pwInput').keydown = (e) => { if (e.key === 'Enter') $('pwSubmit').click(); };
document.querySelectorAll('#loginModal [data-close]').forEach(el => el.onclick = closeLogin);
async function doLogout() {
  try { await req('/logout', { method: 'POST', busy: '退出中...' }); } catch (e) { /* 忽略 */ }
  setLogged(false); toast('已退出'); renderList();
  if (location.hash === '#/admin') goHome();
}

// ===== 后台：站点 =====
$('btnAdmin').onclick = () => goAdmin();
$('brand').onclick = () => goHome();
$('saveSite').onclick = async () => {
  try {
    await req('/config', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ site_title: $('cfgTitle').value.trim() }), busy: '保存站点...' });
    toast('站点已保存'); await loadSite();
  } catch (e) { toast('保存失败：' + e.message); }
};

// ===== 后台：存储管理（挂载路径 + 桶 + CDN 一体） =====
let adminStorages = [];
async function loadAdmin() {
  try {
    const c = await req('/config', { busy: '读取配置...' });
    $('cfgTitle').value = c.site_title || '';
    const d = await req('/storages', { busy: '读取存储列表...' });
    adminStorages = d.storages || [];
    renderStorageList();
  } catch (e) { $('adminMsg').textContent = '读取配置失败：' + e.message; toast('读取配置失败：' + e.message); }
}

function renderStorageList() {
  const el = $('storageList');
  el.innerHTML = adminStorages.map((s, i) => `
    <div class="storage-card" style="animation-delay:${Math.min(i * 30, 240)}ms">
      <div class="sc-ic">${svgIcon(s.icon || 'folder')}</div>
      <div class="sc-info">
        <div class="sc-name">${escapeHtml(lastSeg(s.mount_path))}
          <span class="tag ${s.enabled ? 'on' : 'off'}">${s.enabled ? '启用' : '停用'}</span>
          <span class="tag ${s.cdn_enabled && s.cdn_base ? 'on' : 'off'}">${s.cdn_enabled && s.cdn_base ? 'CDN' : '签名'}</span>
        </div>
        <div class="sc-meta">${escapeHtml(s.mount_path)} · ${escapeHtml(s.bucket || '未填桶')} · ${Math.round((s.sign_expires || 86400) / 86400 * 10) / 10} 天${s.secret_key_set ? '' : ' · 密钥未填'}</div>
      </div>
      <div class="sc-ops">
        <button class="op" data-act="edit" data-id="${s.id}" title="编辑"><svg class="ic16"><use href="#i-pen"></use></svg></button>
        <button class="op danger" data-act="del" data-id="${s.id}" title="删除"><svg class="ic16"><use href="#i-trash"></use></svg></button>
      </div>
    </div>`).join('');
  $('storageEmpty').classList.toggle('hidden', adminStorages.length > 0);
  el.querySelectorAll('button').forEach(b => b.onclick = async () => {
    const id = Number(b.dataset.id);
    if (b.dataset.act === 'del') {
      if (!confirm('删除该存储？仅删配置，不删桶内文件')) return;
      try {
        await req('/storages/' + id, { method: 'DELETE', busy: '删除存储...' });
        toast('已删除'); await loadAdmin(); await loadSite();
      } catch (e) { toast(e.message); }
    } else {
      const s = adminStorages.find(x => x.id === id);
      if (s) fillForm(s);
    }
  });
}

function formDefaults() {
  $('sId').value = ''; $('sMount').value = ''; $('sIcon').value = 'folder';
  $('sSort').value = '0'; $('sRemark').value = '';
  $('sEndpoint').value = ''; $('sBucket').value = ''; $('sRegion').value = 'auto';
  $('sAk').value = ''; $('sSk').value = ''; $('sRoot').value = '';
  $('sPathStyle').checked = true;
  $('sCdnEnabled').checked = false; $('sCdn').value = '';
  $('sExp').value = '86400'; $('sForceDl').checked = false; $('sEnabled').checked = true;
  $('skHint').textContent = '';
}
function fillForm(s) {
  $('sId').value = s.id; $('sMount').value = s.mount_path || '';
  $('sIcon').value = s.icon || 'folder'; $('sSort').value = s.sort || 0; $('sRemark').value = s.remark || '';
  $('sEndpoint').value = s.endpoint || ''; $('sBucket').value = s.bucket || '';
  $('sRegion').value = s.region || 'auto'; $('sAk').value = s.access_key || '';
  $('sSk').value = ''; $('sRoot').value = s.root_path || '';
  $('sPathStyle').checked = !!s.path_style;
  $('sCdnEnabled').checked = !!s.cdn_enabled; $('sCdn').value = s.cdn_base || '';
  $('sExp').value = s.sign_expires || 86400; $('sForceDl').checked = !!s.force_download;
  $('sEnabled').checked = !!s.enabled;
  $('skHint').textContent = s.secret_key_set ? '已配置，留空表示不修改' : '未配置';
  $('editorTitle').textContent = '编辑存储 · ' + lastSeg(s.mount_path);
  $('storageEditor').classList.remove('hidden');
  try { $('sMount').scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { /* 忽略 */ }
}
function openEditor() {
  formDefaults();
  $('editorTitle').textContent = '添加存储';
  $('storageEditor').classList.remove('hidden');
  $('adminMsg').textContent = '';
  toast('已展开，向下填写存储配置');
  try { $('sMount').scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { /* 忽略 */ }
  setTimeout(() => { try { $('sMount').focus({ preventScroll: true }); } catch (e) { /* 忽略 */ } }, 260);
}
$('btnNewStorage').addEventListener('click', openEditor);
$('sCancel').onclick = () => $('storageEditor').classList.add('hidden');

$('storageForm').onsubmit = async (e) => {
  e.preventDefault();
  const body = {
    mount_path: $('sMount').value.trim(), icon: $('sIcon').value,
    sort: Number($('sSort').value) || 0, remark: $('sRemark').value.trim(),
    endpoint: $('sEndpoint').value.trim(), bucket: $('sBucket').value.trim(),
    region: $('sRegion').value.trim() || 'auto', access_key: $('sAk').value.trim(),
    root_path: $('sRoot').value.trim(), path_style: $('sPathStyle').checked,
    cdn_enabled: $('sCdnEnabled').checked, cdn_base: $('sCdn').value.trim(),
    sign_expires: Number($('sExp').value) || 86400, force_download: $('sForceDl').checked,
    enabled: $('sEnabled').checked,
  };
  if ($('sSk').value) body.secret_key = $('sSk').value;
  const id = $('sId').value;
  try {
    await req(id ? '/storages/' + id : '/storages', {
      method: id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), busy: '保存存储...',
    });
    toast('存储已保存'); $('storageEditor').classList.add('hidden');
    await loadAdmin(); await loadSite();
  } catch (err) {
    $('adminMsg').textContent = '保存失败：' + err.message;
    toast('保存失败：' + err.message);
  }
};

// ===== 上传：只走 Worker 代理，XHR 上报真实进度 =====
function setProgress(loaded, total) {
  const r = total > 0 ? Math.min(1, loaded / total) : 0;
  $('upBar').style.width = (r * 100).toFixed(1) + '%';
  $('upPct').textContent = Math.round(r * 100) + '%';
  $('upBytes').textContent = fmtSize(loaded) + ' / ' + fmtSize(total);
}
function uploadFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const q = '/api/upload?storage=' + encodeURIComponent(state.curStorage.id)
      + '&prefix=' + encodeURIComponent(state.bpath || '');
    const xhr = new XMLHttpRequest();
    xhr.open('POST', q, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
    xhr.onload = () => {
      let d = {};
      try { d = JSON.parse(xhr.responseText); } catch (e) { /* 非 JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && d.ok !== false) resolve(d);
      else reject(new Error(d.error || ('HTTP ' + xhr.status)));
    };
    xhr.onerror = () => reject(new Error('网络错误'));
    xhr.onabort = () => reject(new Error('已取消'));
    xhr.send(file);
  });
}

$('btnUpload').onclick = () => { if (state.logged) $('fileInput').click(); };
$('fileInput').onchange = async (e) => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length || !state.curStorage) return;
  $('uploadPanel').classList.remove('hidden');
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    $('upCount').textContent = (i + 1) + ' / ' + files.length;
    $('upName').textContent = f.name;
    setProgress(0, f.size || 0);
    try {
      await uploadFile(f, setProgress);
      setProgress(f.size || 0, f.size || 0);
      toast(f.name + ' 上传成功');
    } catch (err) { toast(f.name + '：' + err.message); }
  }
  $('upName').textContent = '上传完成';
  setTimeout(() => $('uploadPanel').classList.add('hidden'), 800);
  await loadList();
};

// ===== 初始化 =====
(async function init() {
  try { await loadSite(); } catch (e) { toast('站点加载失败：' + e.message); }
  try { const d = await req('/me', { busy: '检查登录...' }); state.logged = !!d.ok; } catch (e) { state.logged = false; }
  setLogged(state.logged);
  await route();
})();
