'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const api = async (p, opt) => {
  const r = await fetch('/api/' + p, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opt));
  if (r.status === 401) { showLogin(); throw new Error('auth'); }
  return r.json();
};
function fmtBytes(b) {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; b = Number(b);
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return b.toFixed(b < 10 && i > 0 ? 1 : 0) + ' ' + u[i];
}
function ago(ts) {
  if (!ts) return 'nunca';
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return s + 's atrás';
  if (s < 3600) return Math.floor(s / 60) + 'min atrás';
  if (s < 86400) return Math.floor(s / 3600) + 'h atrás';
  return Math.floor(s / 86400) + 'd atrás';
}
function hhmm(ts) { const d = new Date(ts); return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }

let state = null;

// ---- login ------------------------------------------------------------------
function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); }
function showApp() { $('#login').classList.add('hidden'); $('#app').classList.remove('hidden'); }
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: $('#loginPass').value }) }).then(r => r.json());
  if (r.ok) { showApp(); refresh(); } else $('#loginErr').textContent = r.error || 'falhou';
});
$('#btnLogout').addEventListener('click', async () => { await fetch('/api/logout', { method: 'POST' }); location.reload(); });

// ---- render -----------------------------------------------------------------
function render() {
  if (!state) return;
  const c = state.config;
  // rec state
  const rec = state.recording;
  const p = $('#recState');
  p.textContent = rec ? '● Gravando' : '● Parado';
  p.className = 'pill ' + (rec ? 'on' : 'off');
  $('#btnStart').classList.toggle('hidden', rec);
  $('#btnStop').classList.toggle('hidden', !rec);
  $('#btnLogout').classList.toggle('hidden', !c.password);

  renderStats();
  renderCameras();
  renderLogs();
  fillSettings();
}

function renderStats() {
  const rs = state.recordings, disk = state.disk;
  let files = 0, bytes = 0;
  Object.values(rs).forEach(x => { files += x.count; bytes += x.bytes; });
  const cams = state.config.cameras.length;
  const recCams = Object.values(state.cameras).filter(x => x.recording).length;
  const cards = [
    { k: 'Câmeras', v: `${recCams}/${cams}`, sub: 'gravando' },
    { k: 'Gravações', v: fmtBytes(bytes), sub: `${files} arquivos` },
    { k: 'Retenção', v: state.config.retentionDays + ' dias' }
  ];
  if (disk) {
    const pct = Math.round(disk.used / disk.total * 100);
    cards.push({ k: `Disco ${disk.drive}`, v: fmtBytes(disk.free) + ' livre', bar: pct });
  }
  $('#stats').innerHTML = cards.map(c => `
    <div class="stat"><div class="k">${c.k}</div><div class="v">${c.v}</div>
    ${c.sub ? `<div class="k">${c.sub}</div>` : ''}
    ${c.bar != null ? `<div class="bar"><i style="width:${c.bar}%;background:${c.bar > 90 ? 'var(--danger)' : 'var(--accent)'}"></i></div>` : ''}
    </div>`).join('');
}

function renderCameras() {
  const grid = $('#cameras');
  grid.innerHTML = state.config.cameras.map(cam => {
    const st = state.cameras[cam.id] || {};
    const rs = state.recordings[cam.id] || {};
    const rec = !!st.recording;
    return `<div class="cam" data-id="${cam.id}">
      <div class="thumb">📷 ${cam.name}</div>
      <div class="body">
        <div class="name"><span class="dot ${rec ? 'rec' : 'down'}"></span>${cam.name}</div>
        <div class="meta">${cam.ip} · ${rec ? 'gravando' : 'offline'}</div>
        <div class="meta">${rs.count || 0} arq · ${fmtBytes(rs.bytes || 0)} · últ ${ago(rs.latest)}</div>
        <div class="actions">
          <button class="ok" data-live="${cam.id}">▶ Ao vivo</button>
          <button class="ghost" data-edit="${cam.id}">Editar</button>
        </div>
      </div></div>`;
  }).join('') || '<p class="muted">Nenhuma câmera. Clique em “Adicionar câmera”.</p>';
}

function renderLogs() {
  $('#logs').innerHTML = (state.logs || []).slice().reverse().map(l =>
    `<div class="l"><span class="t">${hhmm(l.t)}</span> <span class="tag">[${l.tag}]</span> ${escapeHtml(l.msg)}</div>`).join('');
}
function escapeHtml(s) { return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

function fillSettings() {
  if (document.activeElement && $('#settingsForm').contains(document.activeElement)) return; // nao sobrescreve enquanto edita
  const c = state.config, f = $('#settingsForm');
  f.outBase.value = c.outBase;
  f.retentionDays.value = c.retentionDays;
  f.segmentMin.value = Math.round(c.segmentSeconds / 60);
  f.ffmpeg.value = c.ffmpeg;
  f.password.value = '';
}

// ---- ações ------------------------------------------------------------------
$('#btnStart').addEventListener('click', async () => { await api('sync/start', { method: 'POST' }); refresh(); });
$('#btnStop').addEventListener('click', async () => { if (confirm('Parar a gravação de todas as câmeras?')) { await api('sync/stop', { method: 'POST' }); refresh(); } });
$('#btnCleanup').addEventListener('click', async () => { const r = await api('cleanup', { method: 'POST' }); alert(`Removidos ${r.removed} arquivos (${fmtBytes(r.freed)}).`); refresh(); });

$('#settingsForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const body = { outBase: f.outBase.value, retentionDays: +f.retentionDays.value,
    segmentSeconds: (+f.segmentMin.value) * 60, ffmpeg: f.ffmpeg.value };
  if (f.password.value) body.password = f.password.value;
  await api('settings', { method: 'POST', body: JSON.stringify(body) });
  toast('Configurações salvas');
  refresh();
});

// modal câmera
const camModal = $('#camModal');
function openCam(cam) {
  const f = $('#camForm');
  f.reset();
  $('#camModalTitle').textContent = cam ? 'Editar câmera' : 'Nova câmera';
  $('#btnDelCam').classList.toggle('hidden', !cam);
  if (cam) { f.id.value = cam.id; f.name.value = cam.name; f.ip.value = cam.ip; f.user.value = cam.user;
    f.recordStream.value = cam.recordStream; f.liveStream.value = cam.liveStream; }
  camModal.classList.remove('hidden');
}
$('#btnAddCam').addEventListener('click', () => openCam(null));
$('#cameras').addEventListener('click', e => {
  const live = e.target.dataset.live, edit = e.target.dataset.edit;
  if (live) openLive(live);
  if (edit) openCam(state.config.cameras.find(c => c.id === edit));
});
$('#camForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const body = { id: f.id.value || undefined, name: f.name.value, ip: f.ip.value, user: f.user.value,
    pass: f.pass.value, recordStream: +f.recordStream.value, liveStream: +f.liveStream.value };
  const r = await api('cameras', { method: 'POST', body: JSON.stringify(body) });
  if (r.error) return alert(r.error);
  camModal.classList.add('hidden'); refresh();
});
$('#btnDelCam').addEventListener('click', async () => {
  const id = $('#camForm').id.value;
  if (!confirm('Remover esta câmera? (as gravações no disco permanecem)')) return;
  await api('cameras/' + id, { method: 'DELETE' });
  camModal.classList.add('hidden'); refresh();
});

// ---- ao vivo ----------------------------------------------------------------
let hls = null;
function openLive(camId) {
  const cam = state.config.cameras.find(c => c.id === camId);
  $('#liveTitle').textContent = 'Ao vivo · ' + (cam ? cam.name : camId);
  const v = $('#liveVideo');
  const src = `/api/live/${camId}/stream.m3u8`;
  $('#liveModal').classList.remove('hidden');
  if (window.Hls && Hls.isSupported()) {
    if (hls) hls.destroy();
    hls = new Hls({ liveSyncDurationCount: 2, lowLatencyMode: true });
    hls.loadSource(src); hls.attachMedia(v);
    hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) { try { hls.startLoad(); } catch (_) {} } });
  } else { v.src = src; } // Safari
  v.play().catch(() => {});
}
function closeLive() {
  $('#liveModal').classList.add('hidden');
  const v = $('#liveVideo');
  if (hls) { hls.destroy(); hls = null; }
  v.removeAttribute('src'); v.load();
}

// ---- fechar modais ----------------------------------------------------------
$$('[data-close]').forEach(b => b.addEventListener('click', () => camModal.classList.add('hidden')));
$$('[data-close-live]').forEach(b => b.addEventListener('click', closeLive));
document.addEventListener('keydown', e => { if (e.key === 'Escape') { camModal.classList.add('hidden'); closeLive(); } });
[camModal, $('#liveModal')].forEach(m => m.addEventListener('click', e => { if (e.target === m) { m.classList.add('hidden'); if (m.id === 'liveModal') closeLive(); } }));

// ---- toast ------------------------------------------------------------------
let toastT;
function toast(msg) {
  let el = $('#toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.style.cssText =
    'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:var(--panel);border:1px solid var(--line);padding:.7em 1.2em;border-radius:8px;z-index:50;box-shadow:0 6px 24px rgba(0,0,0,.4)';
    document.body.appendChild(el); }
  el.textContent = msg; el.style.opacity = '1';
  clearTimeout(toastT); toastT = setTimeout(() => { el.style.transition = 'opacity .4s'; el.style.opacity = '0'; }, 1800);
}

// ---- loop -------------------------------------------------------------------
async function refresh() {
  try { state = await api('state'); showApp(); render(); }
  catch (e) { /* auth mostra login */ }
}
async function boot() {
  const na = await fetch('/api/needs-auth').then(r => r.json()).catch(() => ({}));
  if (na.needsAuth && !na.authed) { showLogin(); return; }
  refresh();
}
boot();
setInterval(() => { if (!$('#app').classList.contains('hidden') && $('#liveModal').classList.contains('hidden')) refresh(); }, 4000);
