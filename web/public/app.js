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
  renderChips();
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
    const apertado = state.config.minFreeGB > 0 && disk.free < state.config.minFreeGB * 1.5e9;
    cards.push({ k: `Disco ${disk.drive}`, v: fmtBytes(disk.free) + ' livre', bar: pct,
      sub: apertado ? `no limite de ${state.config.minFreeGB} GB: apagando os mais antigos` : undefined });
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
    const onScreen = tiles.has(cam.id);
    const lv = (state.live || {})[cam.id];
    return `<div class="cam ${onScreen ? 'live-on' : ''}" data-id="${cam.id}">
      <div class="thumb">📷 ${cam.name}</div>
      <div class="body">
        <div class="name"><span class="dot ${rec ? 'rec' : 'down'}"></span>${cam.name}</div>
        <div class="meta">${cam.ip} · ${rec ? 'gravando' : 'offline'}${lv ? ` · ao vivo ${lv.streams.map(s => s === 0 ? 'HD' : 'SD').join('+')}` : ''}</div>
        <div class="meta">${rs.count || 0} arq · ${fmtBytes(rs.bytes || 0)} · últ ${ago(rs.latest)}</div>
        <div class="actions">
          <button class="${onScreen ? 'ghost' : 'ok'}" data-live="${cam.id}">${onScreen ? '■ Fechar' : '▶ Ao vivo'}</button>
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
  f.minFreeGB.value = c.minFreeGB;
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
    minFreeGB: +f.minFreeGB.value,
    segmentSeconds: (+f.segmentMin.value) * 60, ffmpeg: f.ffmpeg.value };
  if (f.password.value) body.password = f.password.value;
  await api('settings', { method: 'POST', body: JSON.stringify(body) });
  toast('Configurações salvas');
  refresh();
});

// modal câmera
const camModal = $('#camModal');
// Sentido padrão do D-pad por modelo (igual ao MODELS.*.ptzInvert do servidor):
// as Xiongmai respondem ao contrário. Serve só de sugestão ao cadastrar.
const INVERT_PADRAO = { xiongmai: true, yoosee: false };
function sugereInversao() {
  const f = $('#camForm');
  const inv = !!INVERT_PADRAO[f.model.value];
  f.invertPan.checked = inv; f.invertTilt.checked = inv;
}
function openCam(cam) {
  const f = $('#camForm');
  f.reset();
  $('#camModalTitle').textContent = cam ? 'Editar câmera' : 'Nova câmera';
  $('#btnDelCam').classList.toggle('hidden', !cam);
  if (cam) { f.id.value = cam.id; f.name.value = cam.name; f.ip.value = cam.ip; f.user.value = cam.user;
    f.model.value = cam.model || 'xiongmai';
    f.recordStream.value = cam.recordStream; f.liveStream.value = cam.liveStream;
    f.invertPan.checked = !!cam.invertPan; f.invertTilt.checked = !!cam.invertTilt; }
  else sugereInversao();
  camModal.classList.remove('hidden');
}
// trocar o modelo de uma câmera nova volta o sentido para o padrão dele
$('#camForm').model.addEventListener('change', () => { if (!$('#camForm').id.value) sugereInversao(); });
$('#btnAddCam').addEventListener('click', () => openCam(null));
$('#cameras').addEventListener('click', e => {
  const live = e.target.dataset.live, edit = e.target.dataset.edit;
  if (live) toggleTile(live);
  if (edit) openCam(state.config.cameras.find(c => c.id === edit));
});
$('#camForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const body = { id: f.id.value || undefined, name: f.name.value, ip: f.ip.value, model: f.model.value, user: f.user.value,
    pass: f.pass.value, recordStream: +f.recordStream.value, liveStream: +f.liveStream.value,
    invertPan: f.invertPan.checked, invertTilt: f.invertTilt.checked };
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

// ---- player ao vivo (mini / teatro, até 4 câmeras lado a lado) ---------------
const MAX_TILES = 4;
const playerEl = $('#player'), pgrid = $('#playerGrid'), pbar = $('#pbar');
const tiles = new Map();          // camId -> { id, wrap, video, hls, stream, tries, retryT }
let pmode = localStorage.getItem('nvr.player.mode') === 'mini' ? 'mini' : 'theater';
let solo = null;

const camById = id => (state && state.config.cameras.find(c => c.id === id)) || { id, name: id };

function playerOpen() {
  playerEl.classList.remove('hidden');
  setMode(pmode);
}
function playerClose() {
  [...tiles.keys()].forEach(removeTile);
  solo = null;
  playerEl.classList.add('hidden');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  lockScroll();
  renderCameras();
}
function setMode(m) {
  pmode = m;
  localStorage.setItem('nvr.player.mode', m);
  playerEl.dataset.mode = m;
  playerEl.classList.toggle('mini', m === 'mini');
  playerEl.classList.toggle('theater', m === 'theater');
  $('#btnMode').textContent = m === 'mini' ? 'Teatro' : 'Mini';
  if (m === 'mini') restoreGeom(); else clearGeom();
  lockScroll();
}
// teatro cobre a tela: trava a rolagem do painel atrás dele
function lockScroll() {
  const on = !playerEl.classList.contains('hidden') && pmode === 'theater';
  document.body.classList.toggle('theater-lock', on);
}

// --- tiles -------------------------------------------------------------------
function addTile(camId) {
  if (tiles.has(camId)) return;
  if (tiles.size >= MAX_TILES) return toast(`Máximo de ${MAX_TILES} câmeras ao vivo`);
  const cam = camById(camId);
  const wrap = document.createElement('div');
  wrap.className = 'tile';
  wrap.dataset.id = camId;
  wrap.innerHTML = `
    <video muted playsinline autoplay></video>
    <div class="tile-top">
      <span class="tile-name"><span class="live-dot"></span>${escapeHtml(cam.name)}</span>
      <span class="tile-btns">
        <button data-q="1" title="Sub-stream (leve)">SD</button>
        <button data-q="0" title="Stream principal (pesado)">HD</button>
        <button data-solo title="Só esta câmera (duplo clique no vídeo)">⤢</button>
        <button data-x title="Fechar esta câmera">✕</button>
      </span>
    </div>
    <div class="tile-status"></div>`;
  pgrid.appendChild(wrap);
  const t = { id: camId, wrap, video: wrap.querySelector('video'),
    status: wrap.querySelector('.tile-status'), hls: null,
    stream: Number(cam.liveStream) || 0, tries: 0, retryT: null };
  const clear = () => { t.tries = 0; setStatus(t, null); };
  t.video.addEventListener('playing', clear);
  t.video.addEventListener('timeupdate', clear);   // mais confiável que 'playing' em live
  t.video.addEventListener('dblclick', () => setSolo(solo === camId ? null : camId));
  tiles.set(camId, t);
  attachTile(t);
  layout();
  renderCameras();
}
function removeTile(camId) {
  const t = tiles.get(camId);
  if (!t) return;
  detachHls(t);
  clearTimeout(t.retryT);
  t.wrap.remove();
  tiles.delete(camId);
  if (solo === camId) solo = null;
  layout();
  renderCameras();
  if (!tiles.size) playerClose();
}
function toggleTile(camId) {
  if (tiles.has(camId)) return removeTile(camId);
  if (playerEl.classList.contains('hidden')) playerOpen();
  addTile(camId);
}

function detachHls(t) {
  if (t.hls) { try { t.hls.destroy(); } catch (_) {} t.hls = null; }
  t.video.removeAttribute('src');
  try { t.video.load(); } catch (_) {}
}
function attachTile(t) {
  detachHls(t);
  t.lastCt = 0; t.stallSince = 0;
  setStatus(t, 'conectando…', true);
  const src = `/api/live/${t.id}/${t.stream}/stream.m3u8?_=${Date.now()}`;
  if (window.Hls && Hls.isSupported()) {
    const hls = new Hls({ liveSyncDurationCount: 2, lowLatencyMode: true, backBufferLength: 10,
      manifestLoadingTimeOut: 25000, manifestLoadingMaxRetry: 3, manifestLoadingRetryDelay: 1500,
      levelLoadingTimeOut: 25000, fragLoadingTimeOut: 25000 });
    t.hls = hls;
    hls.on(Hls.Events.ERROR, (_, d) => {
      if (!d.fatal) return;
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR) { try { return hls.recoverMediaError(); } catch (_) {} }
      retryTile(t);
    });
    hls.loadSource(src); hls.attachMedia(t.video);
  } else { t.video.src = src; } // Safari toca HLS nativo
  t.video.play().catch(() => {});
  t.wrap.querySelectorAll('[data-q]').forEach(b => b.classList.toggle('on', +b.dataset.q === t.stream));
}
// Watchdog: o que vale é o tempo do vídeo andando. Se anda, some com o aviso;
// se congela com buffer cheio (câmera travada / ffmpeg morto), reconecta.
setInterval(() => {
  tiles.forEach(t => {
    const v = t.video;
    // num live HLS o currentTime já nasce alto: só conta como "andando" depois
    // do primeiro tick com buffer (readyState >= 2), comparando com o anterior.
    const advancing = v.currentTime > (t.lastCt || 0) + 0.01;
    t.lastCt = v.currentTime;
    if (v.readyState < 2) return;
    if (advancing) {
      t.stallSince = 0; t.tries = 0;
      if (!t.status.classList.contains('hidden')) setStatus(t, null);
    } else if (!t.status.dataset.retry) {
      t.stallSince = t.stallSince || Date.now();
      if (Date.now() - t.stallSince > 8000) { t.stallSince = 0; attachTile(t); }
    }
  });
}, 1000);

function retryTile(t) {
  clearTimeout(t.retryT);
  t.tries++;
  if (t.tries > 8) return setStatus(t, '⚠ sem sinal · clique para tentar de novo', false, true);
  setStatus(t, `reconectando… (${t.tries})`, true);
  t.retryT = setTimeout(() => attachTile(t), 1500);
}
function setStatus(t, text, spinner, clickable) {
  const el = t.status;
  el.classList.toggle('hidden', !text);
  // se já existe imagem na tela, avisa num selo discreto em vez de escurecer tudo
  el.classList.toggle('soft', t.video.readyState >= 2);
  el.style.cursor = clickable ? 'pointer' : '';
  el.dataset.retry = clickable ? '1' : '';
  el.innerHTML = text ? `<div>${spinner ? '<div class="spin"></div>' : ''}${escapeHtml(text)}</div>` : '';
}
function setTileStream(t, s) {
  if (t.stream === s) return;
  t.stream = s; t.tries = 0;
  attachTile(t);   // o servidor reinicia o ffmpeg na qualidade pedida
}
function setSolo(id) { solo = id; layout(); }

function layout() {
  const ids = [...tiles.keys()];
  if (solo && !tiles.has(solo)) solo = null;
  const shown = solo ? [solo] : ids;
  tiles.forEach((t, id) => {
    t.wrap.classList.toggle('hidden', !shown.includes(id));
    t.wrap.querySelector('[data-solo]').classList.toggle('on', solo === id);
  });
  playerEl.dataset.n = shown.length;
  pgrid.dataset.cols = shown.length >= 2 ? 2 : 1;
  renderChips();
}
function renderChips() {
  const cams = (state && state.config.cameras) || [];
  $('#pchips').innerHTML = cams.map(c =>
    `<button class="chip ${tiles.has(c.id) ? 'on' : ''}" data-chip="${c.id}">${escapeHtml(c.name)}</button>`).join('');
}

// --- controles ---------------------------------------------------------------
pgrid.addEventListener('click', e => {
  const wrap = e.target.closest('.tile'); if (!wrap) return;
  const t = tiles.get(wrap.dataset.id); if (!t) return;
  const b = e.target.closest('button');
  if (b) {
    if (b.dataset.q != null) return setTileStream(t, +b.dataset.q);
    if (b.hasAttribute('data-solo')) return setSolo(solo === t.id ? null : t.id);
    if (b.hasAttribute('data-x')) return removeTile(t.id);
  }
  if (e.target.classList.contains('tile-status') && e.target.dataset.retry) { t.tries = 0; attachTile(t); }
});
$('#pchips').addEventListener('click', e => { const id = e.target.dataset.chip; if (id) toggleTile(id); });
$('#btnMode').addEventListener('click', () => setMode(pmode === 'mini' ? 'theater' : 'mini'));
function setFill(on) {
  pgrid.classList.toggle('fill', on);
  $('#btnFill').classList.toggle('on', on);
  localStorage.setItem('nvr.player.fill', on ? '1' : '0');
}
$('#btnFill').addEventListener('click', () => setFill(!pgrid.classList.contains('fill')));
setFill(localStorage.getItem('nvr.player.fill') === '1');
$('#btnPlayerClose').addEventListener('click', playerClose);
$('#btnFull').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else { if (pmode !== 'theater') setMode('theater'); playerEl.requestFullscreen().catch(() => {}); }
});
$('#btnLiveAll').addEventListener('click', () => {
  if (!state || !state.config.cameras.length) return;
  playerOpen();
  state.config.cameras.slice(0, MAX_TILES).forEach(c => addTile(c.id));
});

// --- mini: arrastar e lembrar posição/tamanho --------------------------------
function saveGeom() {
  if (pmode !== 'mini') return;
  const r = playerEl.getBoundingClientRect();
  localStorage.setItem('nvr.player.geom', JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height }));
}
function restoreGeom() {
  let g = null;
  try { g = JSON.parse(localStorage.getItem('nvr.player.geom') || 'null'); } catch (_) {}
  if (!g) return;
  const w = Math.min(g.w, innerWidth - 20), h = Math.min(g.h, innerHeight - 20);
  Object.assign(playerEl.style, { left: Math.max(0, Math.min(g.x, innerWidth - w)) + 'px',
    top: Math.max(0, Math.min(g.y, innerHeight - h)) + 'px', right: 'auto', bottom: 'auto',
    width: w + 'px', height: h + 'px' });
}
function clearGeom() { ['left', 'top', 'right', 'bottom', 'width', 'height'].forEach(p => playerEl.style.removeProperty(p)); }
pbar.addEventListener('pointerdown', e => {
  if (pmode !== 'mini' || e.target.closest('button')) return;
  const r = playerEl.getBoundingClientRect();
  const dx = e.clientX - r.left, dy = e.clientY - r.top;
  playerEl.classList.add('dragging');
  pbar.setPointerCapture(e.pointerId);
  const move = ev => {
    Object.assign(playerEl.style, {
      left: Math.max(0, Math.min(ev.clientX - dx, innerWidth - r.width)) + 'px',
      top: Math.max(0, Math.min(ev.clientY - dy, innerHeight - r.height)) + 'px',
      right: 'auto', bottom: 'auto', width: r.width + 'px', height: r.height + 'px' });
  };
  const up = ev => {
    pbar.removeEventListener('pointermove', move); pbar.removeEventListener('pointerup', up);
    try { pbar.releasePointerCapture(ev.pointerId); } catch (_) {}
    playerEl.classList.remove('dragging'); saveGeom();
  };
  pbar.addEventListener('pointermove', move); pbar.addEventListener('pointerup', up);
});
if (window.ResizeObserver) new ResizeObserver(() => saveGeom()).observe(playerEl);

// ---- fechar modais / atalhos ------------------------------------------------
$$('[data-close]').forEach(b => b.addEventListener('click', () => camModal.classList.add('hidden')));
camModal.addEventListener('click', e => { if (e.target === camModal) camModal.classList.add('hidden'); });
document.addEventListener('keydown', e => {
  if (e.target.matches('input,select,textarea')) return;
  const playerOn = !playerEl.classList.contains('hidden');
  if (e.key === 'Escape') {
    if (!camModal.classList.contains('hidden')) return camModal.classList.add('hidden');
    if (document.fullscreenElement) return;           // o próprio browser sai do fullscreen
    if (playerOn) playerClose();
  }
  if (!playerOn) return;
  if (e.key === 't' || e.key === 'T') setMode(pmode === 'mini' ? 'theater' : 'mini');
  if (e.key === 'f' || e.key === 'F') $('#btnFull').click();
  if (e.key === 'p' || e.key === 'P') setFill(!pgrid.classList.contains('fill'));
});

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
// Abre o player direto pela URL: #live=cam1,cam2&mode=theater (link de parede).
function applyHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const ids = (h.get('live') || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!ids.length) return;
  if (h.get('mode') === 'mini' || h.get('mode') === 'theater') setMode(h.get('mode'));
  if (h.has('fill')) setFill(h.get('fill') !== '0');
  playerOpen();
  ids.slice(0, MAX_TILES).forEach(id => { if (camById(id).ip) addTile(id); });
}

async function boot() {
  const na = await fetch('/api/needs-auth').then(r => r.json()).catch(() => ({}));
  if (na.needsAuth && !na.authed) { showLogin(); return; }
  await refresh();
  applyHash();
}
boot();
// o mini player continua rodando enquanto o painel atualiza; em teatro o painel
// esta coberto, entao nao adianta gastar requisicao.
setInterval(() => {
  if ($('#app').classList.contains('hidden')) return;
  const theaterOn = !playerEl.classList.contains('hidden') && pmode === 'theater';
  if (!theaterOn) refresh();
}, 4000);
