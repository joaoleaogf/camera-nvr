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
  p.textContent = rec ? 'Gravando' : 'Parado';
  p.className = 'chip-st ' + (rec ? 'on' : 'off');
  $('#btnStart').classList.toggle('hidden', rec);
  $('#btnStop').classList.toggle('hidden', !rec);
  $('#btnLogout').classList.toggle('hidden', !c.password);

  renderStats();
  renderCameras();
  renderChips();
  renderEventos();
  renderPresenca();
  renderPush();
  renderDetect();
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
    <div class="metric"><div class="rot">${c.k}</div><div class="val">${c.v}</div>
    ${c.sub ? `<div class="sup">${c.sub}</div>` : ''}
    ${c.bar != null ? `<div class="prog"><i class="${c.bar > 90 ? 'alerta' : ''}" style="width:${c.bar}%"></i></div>` : ''}
    </div>`).join('');
}

// Foto da câmera no card. A URL só muda a cada MINIATURA_MS, então entre duas
// atualizações o navegador reaproveita a mesma imagem — sem isso, cada render
// (a cada 4 s) acordaria o RTSP das três câmeras.
const MINIATURA_MS = 30000;
const miniaturas = new Map();
function urlMiniatura(cam) {
  const agora = Date.now();
  const atual = miniaturas.get(cam.id);
  if (atual && agora - atual.em < MINIATURA_MS) return atual.url;
  const url = `/api/cameras/${encodeURIComponent(cam.id)}/snapshot?stream=1&t=${agora}`;
  miniaturas.set(cam.id, { url, em: agora });
  return url;
}

let camsHtml = '';
function renderCameras() {
  const grid = $('#cameras');
  const html = state.config.cameras.map(cam => {
    const st = state.cameras[cam.id] || {};
    const rs = state.recordings[cam.id] || {};
    const rec = !!st.recording;
    const onScreen = tiles.has(cam.id);
    const lv = (state.live || {})[cam.id];
    return `<div class="cam ${onScreen ? 'live-on' : ''}" data-id="${cam.id}">
      <div class="thumb"><img src="${urlMiniatura(cam)}" alt="" loading="lazy"
        onerror="this.remove()"><span class="thumb-nome">📷 ${escapeHtml(cam.name)}</span></div>
      <div class="body">
        <div class="name"><span class="dot ${rec ? 'rec' : 'down'}"></span>${cam.name}</div>
        <div class="meta">${cam.ip || '—'} · ${rec ? 'gravando' : 'offline'}${lv ? ` · ao vivo ${lv.streams.map(s => s === 0 ? 'HD' : 'SD').join('+')}` : ''}</div>
        <div class="meta">${rs.count || 0} arq · ${fmtBytes(rs.bytes || 0)} · últ ${ago(rs.latest)}</div>
        <div class="meta">${estadoDeteccao(cam)}</div>
        <div class="actions">
          <button class="${onScreen ? 'ghost' : 'ok'}" data-live="${cam.id}">${onScreen ? '■ Fechar' : '▶ Ao vivo'}</button>
          <button class="ghost" data-zones="${cam.id}">Zonas</button>
          <button class="ghost" data-edit="${cam.id}">Editar</button>
        </div>
      </div></div>`;
  }).join('') || '<p class="muted">Nenhuma câmera. Clique em “Adicionar câmera”.</p>';
  // só escreve quando algo mudou: evita piscar a foto a cada 4 s
  if (html === camsHtml) return;
  camsHtml = html;
  grid.innerHTML = html;
}

// Uma linha por camera dizendo o que a deteccao esta fazendo. Sem isto, "liguei
// os alertas e nao chega nada" nao tem como ser diagnosticado da tela.
function estadoDeteccao(cam) {
  if (cam.detect === 'off') return '🔕 detecção desligada';
  const d = (state.detect && state.detect.cameras[cam.id]) || null;
  if (!d) return '⏳ detecção subindo';
  const partes = [];

  // conectar não é o mesmo que funcionar: a câmera pode estar com a detecção
  // desligada no firmware e nunca empurrar nada
  const semFirmware = d.firmware && !d.firmware.human && !d.firmware.motion;
  const luz = !d.conectado ? '🔴' : semFirmware && d.modo === 'alarm' ? '🟡' : '🟢';
  partes.push(`${luz} ${d.modo === 'alarm' ? 'alarme da câmera' : 'olhando o vídeo'}`);
  if (d.modo === 'motion' && d.modoDesejado === 'alarm') partes.push('a câmera estava com a detecção desligada');
  if (d.firmware && d.modo === 'alarm') {
    partes.push(`firmware: humanoide ${d.firmware.human ? 'ligada' : '<b>desligada</b>'}` +
      `, movimento ${d.firmware.motion ? 'ligado' : 'desligado'}`);
  }
  if (d.modo === 'motion' && d.intervaloSeg) partes.push(`um quadro a cada ${d.intervaloSeg}s`);

  // "último gatilho" é o que responde "passei na frente e funcionou?" sem
  // precisar esperar um alerta chegar no celular
  const oQue = d.modo === 'motion' ? 'pessoa vista' : 'alarme';
  partes.push(d.ultimo ? `última ${oQue} ${ago(d.ultimo)}` : `nenhuma ${oQue} ainda`);

  const zonas = cam.zones || [];
  if (!zonas.length) partes.push('<b>sem zona</b> (a câmera inteira alerta)');
  else {
    // zona minúscula quase sempre é erro de desenho: o pé da pessoa nunca cai
    // dentro, e o alerta some sem dizer por quê
    const minúsculas = zonas.filter(z => areaZona(z) < 0.03).map(z => z.name);
    partes.push(`${zonas.length} zona${zonas.length > 1 ? 's' : ''}`);
    if (minúsculas.length) {
      partes.push(`<b style="color:var(--warn)">zona muito pequena (${minúsculas.map(escapeHtml).join(', ')}): ` +
        'quase nada vai cair dentro — redesenhe</b>');
    }
  }
  if (cam.notify === false) partes.push('🔕 só registra');
  if (d.erro) partes.push(`<span class="muted">${escapeHtml(d.erro)}</span>`);
  return partes.join(' · ');
}

// Área da caixa que envolve a zona, em fração do quadro. Serve de aviso grosseiro
// de desenho errado — não precisa ser a área exata do polígono.
function areaZona(z) {
  const pts = z.points || [];
  if (pts.length < 3) return 0;
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
}

function renderLogs() {
  $('#logs').innerHTML = (state.logs || []).slice().reverse().map(l =>
    `<div class="l"><span class="t">${hhmm(l.t)}</span> <span class="tag">[${l.tag}]</span> ${escapeHtml(l.msg)}</div>`).join('');
}
function escapeHtml(s) { return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

function fillSettings() {
  if (document.activeElement && $('#settingsForm').contains(document.activeElement)) return; // nao sobrescreve enquanto edita
  const c = state.config, f = $('#settingsForm');
  // `?? ''` em tudo: um campo ausente na resposta virava a palavra "undefined"
  // dentro do input, e salvar gravava isso como caminho de verdade.
  f.outBase.value = c.outBase ?? '';
  f.retentionDays.value = c.retentionDays ?? '';
  f.minFreeGB.value = c.minFreeGB ?? '';
  f.segmentMin.value = c.segmentSeconds ? Math.round(c.segmentSeconds / 60) : '';
  f.ffmpeg.value = c.ffmpeg ?? '';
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
    f.invertPan.checked = !!cam.invertPan; f.invertTilt.checked = !!cam.invertTilt;
    f.detect.value = cam.detect || 'auto'; f.detectStream.value = String(cam.detectStream != null ? cam.detectStream : 1);
    f.notify.checked = cam.notify !== false; }
  else { sugereInversao(); $('#camForm').notify.checked = true; }
  $('#probeOut').textContent = '';
  $('#btnZonas').classList.toggle('hidden', !cam);
  $('#btnProbe').classList.toggle('hidden', !cam);
  camModal.classList.remove('hidden');
}
// trocar o modelo de uma câmera nova volta o sentido para o padrão dele
$('#camForm').model.addEventListener('change', () => { if (!$('#camForm').id.value) sugereInversao(); });
$('#btnAddCam').addEventListener('click', () => openCam(null));
$('#cameras').addEventListener('click', e => {
  const live = e.target.dataset.live, edit = e.target.dataset.edit, zonas = e.target.dataset.zones;
  if (live) toggleTile(live);
  if (edit) openCam(state.config.cameras.find(c => c.id === edit));
  if (zonas) openZones(zonas);
});
$('#camForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const body = { id: f.id.value || undefined, name: f.name.value, ip: f.ip.value, model: f.model.value, user: f.user.value,
    pass: f.pass.value, recordStream: +f.recordStream.value, liveStream: +f.liveStream.value,
    invertPan: f.invertPan.checked, invertTilt: f.invertTilt.checked,
    detect: f.detect.value, detectStream: +f.detectStream.value, notify: f.notify.checked,
    // as zonas ja foram salvas pelo proprio editor; reenviar as do estado evita
    // que salvar a camera as apague
    zones: (state.config.cameras.find(c => c.id === f.id.value) || {}).zones || [] };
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
// fecha o modal em que o botao esta, e nao sempre o da camera: agora ha mais de um
$$('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('.modal').classList.add('hidden')));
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

// =============================================================================
//  ALERTAS: feed de eventos, moradores (presença), avisos no celular e zonas
// =============================================================================
let filtroEvt = '';
const TIPO_ICONE = { person: '🧍', arrival: '🏠', departure: '🚪', tamper: '⚠️', motion: '👀', note: '🔔' };

function renderEventos() {
  const alvo = $('#eventosCorpo');
  const itens = (state.events || []).filter(e => !filtroEvt || e.type === filtroEvt);
  const naoVistos = state.eventsUnseen || 0;
  const contador = $('#evtCount');
  contador.classList.toggle('hidden', !naoVistos);
  contador.textContent = `${naoVistos} novo${naoVistos > 1 ? 's' : ''}`;
  contador.className = 'chip-st sem-dot' + (naoVistos ? ' on' : ' hidden');
  // o mesmo número na barra de abas do celular
  const badge = $('#tabBadge');
  badge.textContent = naoVistos > 99 ? '99+' : String(naoVistos);
  badge.classList.toggle('hidden', !naoVistos);

  if (!itens.length) {
    alvo.innerHTML = `<tr><td colspan="5" class="tabela-vazia">Nada ainda. ${modeloOk()
      ? 'Assim que alguém aparecer, cai aqui.'
      : 'Falta o modelo de detecção — veja “Detecção” ao lado.'}</td></tr>`;
    return;
  }
  alvo.innerHTML = itens.map(e => {
    const cam = state.config.cameras.find(c => c.id === e.camId);
    const durou = e.endT > e.t + 2000 ? `durou ${Math.round((e.endT - e.t) / 1000)}s` : '';
    const zona = e.zone ? `zona ${escapeHtml(e.zone)}` : '';
    const detalhe = [zona, durou].filter(Boolean).join(' · ');
    return `<tr class="tipo-${e.type} ${e.seen ? '' : 'novo'}">
      <td>${e.snap
        ? `<img class="mini" src="/api/events/${encodeURIComponent(e.snap)}/snap" alt="" loading="lazy" data-full="${e.snap}">`
        : `<div class="mini-vazia">${TIPO_ICONE[e.type] || '🔔'}</div>`}</td>
      <td class="evento">${escapeHtml(e.text || e.type)}
        ${detalhe ? `<span class="detalhe">${detalhe}</span>` : ''}</td>
      <td class="col-cam">${cam ? escapeHtml(cam.name) : '—'}</td>
      <td class="col-conf conf">${e.score ? Math.round(e.score * 100) + '%' : '—'}</td>
      <td class="col-quando quando" title="${new Date(e.t).toLocaleString('pt-BR')}">${ago(e.t)}</td>
    </tr>`;
  }).join('');
}

// chips: alvo de toque maior que um <select> de 31px e tudo visível de uma vez
$('#evtFilter').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-filtro]');
  if (!chip) return;
  filtroEvt = chip.dataset.filtro;
  $$('#evtFilter .chip').forEach(c => {
    const ativo = c === chip;
    c.classList.toggle('on', ativo);
    c.setAttribute('aria-selected', String(ativo));
  });
  renderEventos();
});
$('#btnEvtSeen').addEventListener('click', async () => {
  const ids = (state.events || []).map(e => e.id);
  await api('events/seen', { method: 'POST', body: JSON.stringify({ ids }) });
  refresh();
});
// clique na foto abre em tamanho cheio (o evento da madrugada merece zoom)
$('#eventos').addEventListener('click', e => {
  const snap = e.target.dataset && e.target.dataset.full;
  if (snap) window.open(`/api/events/${encodeURIComponent(snap)}/snap`, '_blank');
});

// ---- moradores --------------------------------------------------------------
function renderPresenca() {
  const pr = state.presence || { pessoas: [], desconhecidos: [] };
  $('#emCasa').textContent = `🏠 ${pr.quantos || 0}`;
  // sem-dot precisa sobreviver: a pílula já tem o ícone da casa, um ponto a
  // mais só polui
  $('#emCasa').className = 'chip-st sem-dot' + (pr.quantos ? ' on' : '');
  $('#moradores').innerHTML = pr.pessoas.length ? pr.pessoas.map(p => `
    <div class="pessoa" data-person="${p.id}">
      <span class="dot ${p.emCasa ? 'rec' : 'down'}"></span>
      <span class="nome">${escapeHtml(p.name)}</span>
      <span class="quando">${p.emCasa ? 'em casa desde ' + hhmm(p.desde)
        : p.visto ? 'visto ' + ago(p.visto) : 'nunca visto'}</span>
    </div>`).join('')
    : '<p class="muted small">Ninguém cadastrado. Adicione um morador e escolha o celular dele na lista de aparelhos vistos.</p>';
  $('#presencaInfo').textContent = (pr.erro ? `erro: ${pr.erro} · ` : '') +
    (pr.ultimaVarredura ? `rede varrida ${ago(pr.ultimaVarredura)}` : 'ainda não varreu');
}
$('#moradores').addEventListener('click', e => {
  const el = e.target.closest('[data-person]');
  if (el) openPerson((state.presence.pessoas || []).find(p => p.id === el.dataset.person));
});
$('#btnScan').addEventListener('click', async (e) => {
  e.target.disabled = true; e.target.textContent = 'Varrendo…';
  try { await api('presence/scan', { method: 'POST' }); await refresh(); }
  finally { e.target.disabled = false; e.target.textContent = 'Varrer a rede agora'; }
});

const personModal = $('#personModal');
// A lista de aparelhos da LAN nao vem mais no /api/state (nao e assunto de uma
// consulta a cada 4 s): e pedida aqui, no unico lugar que a usa.
let aparelhosLan = [];
async function openPerson(p) {
  const f = $('#personForm');
  f.reset();
  $('#btnDelPerson').classList.toggle('hidden', !p);
  if (p) { f.id.value = p.id; f.name.value = p.name; f.macs.value = (p.macs || []).join('\n'); }
  $('#esteAparelhoOut').textContent = '';
  $('#macSugestoes').innerHTML = '<span class="small muted">procurando aparelhos na rede…</span>';
  personModal.classList.remove('hidden');
  try { aparelhosLan = (await api('presence')).desconhecidos || []; } catch (_) { aparelhosLan = []; }
  // aparelhos sem dono viram botão: é bem mais fácil que digitar um MAC
  const soltos = aparelhosLan;
  $('#macSugestoes').innerHTML = soltos.length
    ? '<span class="small muted">Aparelhos vistos na rede (clique para adicionar):</span>' +
      soltos.map(d => `<button type="button" class="chip" data-mac="${d.mac}">${d.mac} · ${d.ip}</button>`).join('')
    : '<span class="small muted">Nenhum aparelho sem dono na última varredura.</span>';
}
$('#btnAddPerson').addEventListener('click', () => openPerson(null));
$('#btnEsteAparelho').addEventListener('click', async (e) => {
  const out = $('#esteAparelhoOut');
  e.target.disabled = true;
  out.textContent = 'procurando este aparelho na rede…';
  try {
    const r = await api('presence/meu-aparelho', { method: 'POST', body: JSON.stringify({}) });
    if (r.error) { out.innerHTML = `<span style="color:var(--warn)">${escapeHtml(r.error)}</span>`; return; }
    const f = $('#personForm');
    const atuais = f.macs.value.split('\n').map(s => s.trim()).filter(Boolean);
    if (!atuais.includes(r.mac)) atuais.push(r.mac);
    f.macs.value = atuais.join('\n');
    out.innerHTML = `<span style="color:var(--ok)">achei: ${r.mac} (${r.ip}) — agora salve.</span>`;
  } catch (ex) { out.textContent = 'falhou: ' + ex.message; }
  finally { e.target.disabled = false; }
});
$('#macSugestoes').addEventListener('click', e => {
  const mac = e.target.dataset.mac;
  if (!mac) return;
  const f = $('#personForm');
  const atuais = f.macs.value.split('\n').map(s => s.trim()).filter(Boolean);
  if (!atuais.includes(mac)) atuais.push(mac);
  f.macs.value = atuais.join('\n');
});
$('#personForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const r = await api('people', { method: 'POST', body: JSON.stringify({
    id: f.id.value || undefined, name: f.name.value,
    macs: f.macs.value.split('\n').map(s => s.trim()).filter(Boolean) }) });
  if (r.error) return alert(r.error);
  personModal.classList.add('hidden'); refresh();
});
$('#btnDelPerson').addEventListener('click', async () => {
  const id = $('#personForm').id.value;
  if (!confirm('Remover este morador?')) return;
  await api('people/' + id, { method: 'DELETE' });
  personModal.classList.add('hidden'); refresh();
});

// ---- avisos no celular ------------------------------------------------------
// Push exige contexto seguro: em http://IP-da-LAN o navegador nem oferece. Por
// isso o app de verdade é o painel remoto (HTTPS pelo túnel); aqui o botão
// funciona só em localhost, e a mensagem explica em vez de falhar calada.
function pushSuportado() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window;
}
function b64ToBytes(b64) {
  const s = (b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}
async function renderPush() {
  const alvo = $('#pushEstado');
  const inscritos = (state.push && state.push.inscritos) || [];
  $('#pushAparelhos').innerHTML = inscritos.length
    ? inscritos.map(a => `${escapeHtml(a.apelido)} · ${a.servico}`).join('<br>')
    : 'nenhum aparelho inscrito';
  $('#btnPushTest').disabled = !inscritos.length;
  if (!pushSuportado()) {
    alvo.innerHTML = window.isSecureContext
      ? 'Este navegador não faz notificação web.'
      : 'Avisos exigem HTTPS. Use o <b>painel remoto</b> no celular (o do túnel) e instale-o na tela de início.';
    $('#btnPush').disabled = true;
    return;
  }
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg && await reg.pushManager.getSubscription();
  alvo.textContent = sub ? 'Este aparelho está recebendo avisos.' : 'Este aparelho ainda não recebe avisos.';
  $('#btnPush').textContent = sub ? 'Desativar neste aparelho' : 'Ativar neste aparelho';
  $('#btnPush').className = sub ? 'ghost' : 'ok';
  fillNotify();
}
$('#btnPush').addEventListener('click', async () => {
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const atual = await reg.pushManager.getSubscription();
    if (atual) {
      await api('push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: atual.endpoint }) });
      await atual.unsubscribe();
      toast('Avisos desligados neste aparelho');
      return refresh();
    }
    if (await Notification.requestPermission() !== 'granted') return alert('Você precisa permitir as notificações.');
    const { chavePublica } = await api('push/key');
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(chavePublica) });
    const r = await api('push/subscribe', { method: 'POST', body: JSON.stringify({
      subscription: sub.toJSON(), apelido: navigator.platform || 'aparelho' }) });
    if (r.error) return alert(r.error);
    toast('Avisos ligados neste aparelho');
    refresh();
  } catch (e) { alert('Não consegui ativar: ' + e.message); }
});
$('#btnPushTest').addEventListener('click', async () => {
  const r = await api('push/test', { method: 'POST' });
  toast(`Enviado para ${r.enviados} aparelho(s)${r.removidos ? `, ${r.removidos} removido(s)` : ''}`);
  if (!r.enviados) refresh();
});
function fillNotify() {
  const f = $('#notifyForm');
  if (document.activeElement && f.contains(document.activeElement)) return;
  const n = state.config.notify || {};
  f.person.checked = n.person !== false;
  f.arrival.checked = n.arrival !== false;
  f.departure.checked = n.departure === true;
  f.tamper.checked = n.tamper !== false;
  f.quietFrom.value = (n.quiet && n.quiet.from) || '';
  f.quietTo.value = (n.quiet && n.quiet.to) || '';
}
$('#notifyForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const quiet = f.quietFrom.value && f.quietTo.value ? { from: f.quietFrom.value, to: f.quietTo.value } : null;
  await api('settings', { method: 'POST', body: JSON.stringify({ notify: {
    person: f.person.checked, arrival: f.arrival.checked,
    departure: f.departure.checked, tamper: f.tamper.checked, quiet } }) });
  toast('Avisos salvos');
  refresh();
});

// ---- detecção ---------------------------------------------------------------
const modeloOk = () => !!(state && state.detect && state.detect.modelo && state.detect.modelo.ok);
function renderDetect() {
  const d = state.detect || {};
  const m = d.modelo || {};
  const cams = Object.entries(d.cameras || {});
  const linhaCams = cams.length
    ? cams.map(([id, c]) => {
        const nome = (state.config.cameras.find(x => x.id === id) || {}).name || id;
        const como = c.modo === 'alarm' ? 'alarme da câmera' : 'olhando o vídeo';
        return `<div>${c.conectado ? '🟢' : '🔴'} ${escapeHtml(nome)} · ${como}` +
          `${c.erro ? ` · <span class="muted">${escapeHtml(c.erro)}</span>` : ''}</div>`;
      }).join('')
    : '<div class="muted">nenhuma câmera com detecção ligada</div>';
  $('#modeloEstado').innerHTML = (m.ok
    ? `<div style="color:var(--ok)">✔ modelo pronto${m.carregado ? '' : ' (carrega no primeiro alerta)'}</div>`
    : `<div style="color:var(--warn)">⚠ ${escapeHtml(m.motivo || 'modelo indisponível')}</div>
       <div class="muted small">Sem ele o alerta sai sem confirmar se é gente. Veja o README para instalar.</div>`) +
    linhaCams;
  const f = $('#detectForm');
  if (document.activeElement && f.contains(document.activeElement)) return;
  const c = state.config;
  f.yoloModel.value = c.yoloModel ?? '';
  f.detectMinScore.value = c.detectMinScore ?? '';
  f.detectCooldownSec.value = Math.round((c.detectCooldownMs || 4000) / 1000);
  f.detectIntervalSec.value = c.detectIntervalSec ?? '';
  f.presenceIntervalSec.value = c.presenceIntervalSec ?? '';
}
$('#detectForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  await api('settings', { method: 'POST', body: JSON.stringify({
    yoloModel: f.yoloModel.value, detectMinScore: +f.detectMinScore.value,
    detectCooldownMs: (+f.detectCooldownSec.value) * 1000,
    detectIntervalSec: +f.detectIntervalSec.value, presenceIntervalSec: +f.presenceIntervalSec.value }) });
  toast('Detecção salva');
  refresh();
});
$('#btnProbe').addEventListener('click', async () => {
  const id = $('#camForm').id.value;
  const out = $('#probeOut');
  out.textContent = 'perguntando à câmera…';
  const r = await api('detect/probe/' + id);
  if (r.error) { out.textContent = 'não consegui: ' + r.error; return; }
  const achados = Object.entries(r.deteccoes || {});
  out.innerHTML = !r.alarme ? escapeHtml(r.motivo || 'esta câmera não empurra alarme')
    : achados.length
      ? '<b>Detecções do firmware:</b><br>' + achados.map(([k, v]) =>
          `${k.replace('Detect.', '')}: ${v && v.Enable ? '<span style="color:var(--ok)">ligada</span>'
            : '<span style="color:var(--warn)">desligada</span> (ligue no app iCSee)'}`).join('<br>')
      : 'conectou, mas este firmware não expõe os blocos de detecção — vai funcionar pelo alarme comum de movimento.';
});

// ---- editor de zonas --------------------------------------------------------
const zoneModal = $('#zoneModal');
let zoneCamId = null, zonas = [], emCurso = [], zoneBoxes = [];
function openZones(camId) {
  zoneCamId = camId;
  const cam = state.config.cameras.find(c => c.id === camId);
  zonas = JSON.parse(JSON.stringify(cam.zones || []));
  emCurso = []; zoneBoxes = [];
  $('#zoneCam').textContent = cam.name;
  $('#zoneOut').textContent = '';
  const img = $('#zoneImg');
  $('#zoneSemFoto').classList.add('hidden');
  img.onload = () => { $('#zoneSemFoto').classList.add('hidden'); desenhaZonas(); };
  // camera fora do ar nao pode deixar o editor mudo: avisa e segue desenhavel
  img.onerror = () => { img.removeAttribute('src'); $('#zoneSemFoto').classList.remove('hidden'); desenhaZonas(); };
  img.src = `/api/cameras/${camId}/snapshot?stream=${cam.detectStream != null ? cam.detectStream : 1}&t=${Date.now()}`;
  zoneModal.classList.remove('hidden');
  desenhaZonas();
}
$('#btnZonas').addEventListener('click', () => {
  const id = $('#camForm').id.value;
  if (id) { camModal.classList.add('hidden'); openZones(id); }
});
function zoneCtx() {
  const cv = $('#zoneCanvas'), st = $('.zone-stage');
  cv.width = st.clientWidth || 640;
  cv.height = st.clientHeight || Math.round((st.clientWidth || 640) * 9 / 16);
  return cv.getContext('2d');
}
function desenhaZonas() {
  const ctx = zoneCtx();
  const { width: W, height: H } = ctx.canvas;
  ctx.clearRect(0, 0, W, H);
  const pinta = (pts, cor, fecha) => {
    if (!pts.length) return;
    ctx.beginPath();
    pts.forEach((p, i) => i ? ctx.lineTo(p[0] * W, p[1] * H) : ctx.moveTo(p[0] * W, p[1] * H));
    if (fecha) ctx.closePath();
    ctx.strokeStyle = cor; ctx.lineWidth = 2; ctx.stroke();
    if (fecha) { ctx.fillStyle = cor.replace('rgb', 'rgba').replace(')', ',.18)'); ctx.fill(); }
    pts.forEach(p => { ctx.beginPath(); ctx.arc(p[0] * W, p[1] * H, 4, 0, 7); ctx.fillStyle = cor; ctx.fill(); });
  };
  zonas.forEach(z => {
    pinta(z.points, 'rgb(59,130,246)', true);
    const p = z.points[0];
    ctx.fillStyle = '#fff'; ctx.font = '13px system-ui';
    ctx.fillText(z.name, p[0] * W + 6, p[1] * H - 6);
  });
  pinta(emCurso, 'rgb(245,158,11)', false);
  // resultado do "testar agora": caixa da pessoa + o pé, que é o que decide a zona
  zoneBoxes.forEach(b => {
    ctx.strokeStyle = 'rgb(34,197,94)'; ctx.lineWidth = 2;
    ctx.strokeRect(b.x * W, b.y * H, b.w * W, b.h * H);
    ctx.beginPath(); ctx.arc((b.x + b.w / 2) * W, (b.y + b.h) * H, 5, 0, 7);
    ctx.fillStyle = 'rgb(34,197,94)'; ctx.fill();
  });
  $('#zoneCanvas').title = 'Cantos perto da borda grudam nela: a pessoa mais perto da câmera tem os pés no limite do quadro.';
  $('#zoneList').innerHTML = zonas.map((z, i) =>
    `<span class="chip zona">${escapeHtml(z.name)} <b data-rmzone="${i}">✕</b></span>`).join('')
    || '<span class="small muted">Sem zona: a câmera inteira gera alerta.</span>';
}
// Canto perto da borda gruda NA borda. Sem isto, uma zona desenhada "até
// embaixo" para em 0,97 e a pessoa mais perto da câmera — cujos pés ficam
// exatamente na borda de baixo do quadro, ou abaixo dela — não conta. É o caso
// mais comum numa câmera de portão, e o erro seria invisível: alerta nenhum.
const GRUDA = 0.04;
const naBorda = (v) => v < GRUDA ? 0 : v > 1 - GRUDA ? 1 : v;
$('#zoneCanvas').addEventListener('click', e => {
  const r = e.target.getBoundingClientRect();
  emCurso.push([naBorda((e.clientX - r.left) / r.width), naBorda((e.clientY - r.top) / r.height)]);
  desenhaZonas();
});
$('#btnZoneUndo').addEventListener('click', () => { emCurso.pop(); desenhaZonas(); });
$('#btnZoneDone').addEventListener('click', () => {
  if (emCurso.length < 3) return alert('Uma zona precisa de pelo menos 3 cantos.');
  zonas.push({ id: 'z' + (zonas.length + 1), name: $('#zoneName').value.trim() || `zona ${zonas.length + 1}`, points: emCurso });
  emCurso = []; $('#zoneName').value = '';
  desenhaZonas();
});
$('#zoneList').addEventListener('click', e => {
  const i = e.target.dataset.rmzone;
  if (i != null) { zonas.splice(+i, 1); desenhaZonas(); }
});
$('#btnZoneSave').addEventListener('click', async () => {
  const r = await api(`cameras/${zoneCamId}/zones`, { method: 'POST', body: JSON.stringify({ zones: zonas }) });
  if (r.error) return alert(r.error);
  toast('Zonas salvas');
  zoneModal.classList.add('hidden');
  refresh();
});
$('#btnZoneTest').addEventListener('click', async (e) => {
  e.target.disabled = true;
  $('#zoneOut').textContent = 'olhando a câmera agora…';
  try {
    const r = await api(`detect/test/${zoneCamId}`, { method: 'POST' });
    if (r.error) { $('#zoneOut').textContent = r.error; return; }
    zoneBoxes = (r.pessoas || []).map(p => p.box);
    $('#zoneImg').src = `/api/cameras/${zoneCamId}/snapshot?stream=1&t=${Date.now()}`;
    const dentro = (r.pessoas || []).filter(p => p.zone).length;
    $('#zoneOut').textContent = !r.pessoas.length ? 'nenhuma pessoa no quadro agora'
      : `${r.pessoas.length} pessoa(s) no quadro, ${zonas.length ? `${dentro} dentro de alguma zona` : 'sem zonas definidas'}`;
    desenhaZonas();
  } finally { e.target.disabled = false; }
});
$$('[data-close-zone]').forEach(b => b.addEventListener('click', () => zoneModal.classList.add('hidden')));
window.addEventListener('resize', () => { if (!zoneModal.classList.contains('hidden')) desenhaZonas(); });

// =============================================================================
//  NAVEGAÇÃO E ESTADO VISUAL  (só apresentação; nada de regra de negócio aqui)
// =============================================================================

// ---- abas do celular --------------------------------------------------------
// Em ≤900px a lateral deixa de ser lateral e cada seção vira uma aba. No desktop
// as quatro ficam visíveis ao mesmo tempo e estes botões nem aparecem — por isso
// a troca mexe só em classe, sem esconder nada por JS em tela grande.
const ABA_PADRAO = 'cameras';
function abrirAba(qual) {
  $$('.pane').forEach(p => p.classList.toggle('ativo', p.dataset.pane === qual));
  $$('.tabbar button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === qual)));
  try { localStorage.setItem('nvr.aba', qual); } catch (_) {}
  window.scrollTo(0, 0);
}
$('.tabbar').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (b) abrirAba(b.dataset.tab);
});
(() => {
  let salva = ABA_PADRAO;
  try { salva = localStorage.getItem('nvr.aba') || ABA_PADRAO; } catch (_) {}
  abrirAba($$('.pane').some(p => p.dataset.pane === salva) ? salva : ABA_PADRAO);
})();

// ---- grupos colapsáveis lembram o estado ------------------------------------
$$('details.grupo').forEach(d => {
  const chave = `nvr.grupo.${d.id}`;
  try { const v = localStorage.getItem(chave); if (v !== null) d.open = v === '1'; } catch (_) {}
  d.addEventListener('toggle', () => {
    try { localStorage.setItem(chave, d.open ? '1' : '0'); } catch (_) {}
  });
});

// ---- menu do header (só existe em ≤600px) -----------------------------------
const menuPop = $('#hdrMenuPop');
$('#btnMenu').addEventListener('click', (e) => {
  e.stopPropagation();
  const aberto = menuPop.classList.toggle('aberto');
  $('#btnMenu').setAttribute('aria-expanded', String(aberto));
});
document.addEventListener('click', (e) => {
  if (!menuPop.classList.contains('aberto')) return;
  if (e.target.closest('.hdr-menu')) return;
  menuPop.classList.remove('aberto');
  $('#btnMenu').setAttribute('aria-expanded', 'false');
});

// ---- esqueleto enquanto o primeiro /api/state não volta ---------------------
// Área preta vazia parece defeito; um esqueleto diz "está vindo".
(function esqueleto() {
  if (state) return;   // o primeiro refresh já chegou: nada de apagar a tela
  $('#stats').innerHTML = Array.from({ length: 4 }, () =>
    '<div class="metric"><div class="rot skel linha" style="width:60%"></div>' +
    '<div class="val skel linha" style="width:45%;height:26px"></div></div>').join('');
  $('#cameras').innerHTML = Array.from({ length: 2 }, () =>
    '<div class="cam"><div class="thumb skel"></div><div class="body">' +
    '<div class="name skel linha" style="width:55%"></div>' +
    '<div class="meta skel linha" style="width:75%"></div>' +
    '<div class="meta skel linha" style="width:40%"></div></div></div>').join('');
})();


// ---- tema: segue o sistema, com troca manual --------------------------------
// Os tokens já existem para os dois temas; aqui só se escolhe qual vale.
const TEMAS = ['auto', 'claro', 'escuro'];
const ROTULO_TEMA = { auto: '🌓 Tema: automático', claro: '☀️ Tema: claro', escuro: '🌙 Tema: escuro' };
function aplicaTema(t) {
  if (t === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t === 'claro' ? 'light' : 'dark');
  $('#btnTema').textContent = ROTULO_TEMA[t];
  try { localStorage.setItem('nvr.tema', t); } catch (_) {}
}
$('#btnTema').addEventListener('click', () => {
  let atual = 'auto';
  try { atual = localStorage.getItem('nvr.tema') || 'auto'; } catch (_) {}
  aplicaTema(TEMAS[(TEMAS.indexOf(atual) + 1) % TEMAS.length]);
});
(() => {
  let t = 'auto';
  try { t = localStorage.getItem('nvr.tema') || 'auto'; } catch (_) {}
  aplicaTema(TEMAS.includes(t) ? t : 'auto');
})();
