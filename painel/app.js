// Painel das cameras de casa (estatico, na Vercel). Conversa com o servidor do PC
// pelo Cloudflare Tunnel: API com cookie, ao vivo por WebSocket (MSE) ou HLS no
// iPhone antigo, microfone por WebSocket (PCM 16 bits 8 kHz).

const API = (() => {
  const fromQuery = new URLSearchParams(location.search).get('api');
  try { if (fromQuery) localStorage.setItem('nvr.api', fromQuery); } catch (_) {}
  let saved = null;
  try { saved = localStorage.getItem('nvr.api'); } catch (_) {}
  return (fromQuery || saved || 'https://nvr.joaoleao.fun').replace(/\/$/, '');
})();
const WS_API = API.replace(/^http/, 'ws');
const $ = (sel, root = document) => root.querySelector(sel);

// ---- API -------------------------------------------------------------------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`${API}/api/${path}`, {
      method,
      credentials: 'include',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (_) {
    throw new HttpError(0, 'Sem conexão com o PC de casa. Verifique a internet ou se o PC está ligado.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== 'login') { showLogin(); throw new HttpError(401, 'Entre de novo para continuar.'); }
  if (!res.ok) throw new HttpError(res.status, data.error || `O servidor respondeu ${res.status}.`);
  return data;
}

// Token curto para midia (HLS, foto): vai no caminho da URL.
let token = null;
async function mediaUrl(path) {
  if (!token || token.exp - Date.now() < 5 * 60e3) {
    const r = await api('media-token');
    token = { value: r.token, exp: Date.now() + r.ttlMs };
  }
  return `${API}/api/t/${token.value}/${path}`;
}

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

// ---- ao vivo ----------------------------------------------------------------
const CODECS = ['avc1.640029', 'avc1.64002A', 'avc1.640033', 'hvc1.1.6.L153.B0', 'mp4a.40.2', 'mp4a.40.5', 'flac', 'opus'];

class LivePlayer {
  constructor(video, onMessage) {
    this.video = video;
    this.onMessage = onMessage;
    this.ws = null;
    this.retry = null;
    this.active = false;
  }

  async open(camId, stream) {
    this.close();
    Object.assign(this, { camId, stream, active: true });
    this.onMessage('Conectando…');
    const MS = window.ManagedMediaSource || window.MediaSource;
    if (MS) return this._mse(MS);
    if (this.video.canPlayType('application/vnd.apple.mpegurl')) {
      this.video.src = await mediaUrl(`cameras/${camId}/hls/stream.m3u8?stream=${stream}`);
      this.video.addEventListener('playing', () => this.onMessage(''), { once: true });
      this.video.play().catch(() => {});
      return;
    }
    this.onMessage('Este navegador não consegue tocar o vídeo ao vivo.');
  }

  _mse(MS) {
    const video = this.video;
    const managed = MS === window.ManagedMediaSource;
    const ms = new MS();
    const ws = this.ws = new WebSocket(`${WS_API}/api/cameras/${this.camId}/live?stream=${this.stream}`);
    ws.binaryType = 'arraybuffer';
    let sb = null;
    const queue = [];
    const pump = () => {
      if (!sb || sb.updating || !queue.length) return;
      try { sb.appendBuffer(queue.shift()); } catch (_) { queue.length = 0; }
    };

    ms.addEventListener('sourceopen', () => {
      if (!managed) URL.revokeObjectURL(video.src);
      const codecs = CODECS.filter(c => MS.isTypeSupported(`video/mp4; codecs="${c}"`)).join();
      const send = () => ws.send(JSON.stringify({ type: 'mse', value: codecs }));
      if (ws.readyState === WebSocket.OPEN) send(); else ws.addEventListener('open', send, { once: true });
    }, { once: true });

    if (managed) { video.disableRemotePlayback = true; video.srcObject = ms; }
    else { video.srcObject = null; video.src = URL.createObjectURL(ms); }

    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'mse' && !sb) {
          sb = ms.addSourceBuffer(msg.value);
          sb.mode = 'segments';
          sb.addEventListener('updateend', () => { this._keepLive(sb, ms); pump(); });
        } else if (msg.type === 'error') {
          this.onMessage('A câmera não respondeu. Tentando de novo…');
        }
        return;
      }
      queue.push(ev.data);
      pump();
    };
    ws.onclose = () => {
      if (this.active && this.ws === ws) {
        this.onMessage('Conexão perdida. Tentando de novo…');
        this.retry = setTimeout(() => this.open(this.camId, this.stream), 3000);
      }
    };
    video.addEventListener('playing', () => this.onMessage(''), { once: true });
    video.play().catch(() => {});
  }

  // Mantem so os ultimos 5s no buffer e acelera se ficar para tras (como o go2rtc).
  _keepLive(sb, ms) {
    if (sb.updating || !sb.buffered.length) return;
    const end = sb.buffered.end(sb.buffered.length - 1);
    const start0 = sb.buffered.start(0);
    const keep = end - 5;
    if (keep > start0) {
      try { sb.remove(start0, keep); } catch (_) {}
      if (ms.setLiveSeekableRange) { try { ms.setLiveSeekableRange(keep, end); } catch (_) {} }
    }
    const v = this.video;
    if (v.currentTime < keep) v.currentTime = keep;
    const gap = end - v.currentTime;
    v.playbackRate = Math.min(2, Math.max(0.1, gap));
  }

  close() {
    this.active = false;
    clearTimeout(this.retry);
    if (this.ws) { this.ws.onclose = null; this.ws.close(); this.ws = null; }
    this.video.removeAttribute('src');
    this.video.srcObject = null;
    this.video.load();
  }
}

// ---- microfone -> alto-falante ------------------------------------------------
// AudioWorklet: media as amostras do microfone ate 8 kHz e manda blocos de 40 ms.
const DOWNSAMPLER = `
class Down8k extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 8000; this.acc = 0; this.sum = 0; this.n = 0; this.out = new Int16Array(320); this.len = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.n++; this.acc++;
      if (this.acc >= this.ratio) {
        this.acc -= this.ratio;
        const v = Math.max(-1, Math.min(1, (this.sum / this.n) * 1.5));
        this.sum = 0; this.n = 0;
        this.out[this.len++] = v * 32767;
        if (this.len === 320) { this.port.postMessage(this.out.buffer.slice(0)); this.len = 0; }
      }
    }
    return true;
  }
}
registerProcessor('down-8k', Down8k);`;

class Talk {
  async start(camId, onState) {
    this.stop();
    this.onState = onState;
    onState('connecting');
    // o AudioContext precisa nascer dentro do toque (iOS)
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    try {
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (_) {
      this.stop();
      onState('error', 'Permita o uso do microfone para falar pela câmera.');
      return;
    }
    if (this.ctx !== ctx) { this.mic.getTracks().forEach(t => t.stop()); return; } // soltou antes da permissao
    await ctx.resume();
    const moduleUrl = URL.createObjectURL(new Blob([DOWNSAMPLER], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(moduleUrl);
    URL.revokeObjectURL(moduleUrl);
    if (this.ctx !== ctx) return;
    const node = new AudioWorkletNode(ctx, 'down-8k');
    const silent = ctx.createGain();
    silent.gain.value = 0; // processa sem tocar o proprio microfone no aparelho
    ctx.createMediaStreamSource(this.mic).connect(node).connect(silent).connect(ctx.destination);

    const ws = this.ws = new WebSocket(`${WS_API}/api/cameras/${camId}/talk`);
    ws.binaryType = 'arraybuffer';
    node.port.onmessage = (e) => { if (this.ready && ws.readyState === WebSocket.OPEN) ws.send(e.data); };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'ready') { this.ready = true; onState('talking'); }
      else if (msg.type === 'error') { onState('error', msg.error); this.stop(); }
    };
    ws.onclose = () => { if (this.ws === ws) { this.stop(); onState('idle'); } };
  }

  stop() {
    this.ready = false;
    if (this.ws) { const ws = this.ws; this.ws = null; ws.close(); }
    if (this.mic) { this.mic.getTracks().forEach(t => t.stop()); this.mic = null; }
    if (this.ctx) { this.ctx.close().catch(() => {}); this.ctx = null; }
  }
}

// ---- estado da tela -----------------------------------------------------------
const state = { cameras: [], selected: null, quality: {}, controls: null, recCam: null, thumbTimer: null };
const live = new LivePlayer($('#liveVideo'), (msg) => { $('#liveMsg').textContent = msg; $('#liveMsg').hidden = !msg; });
const talk = new Talk();

function showLogin() {
  live.close();
  talk.stop();
  clearInterval(state.thumbTimer);
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#password').focus();
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#loginError');
  err.textContent = '';
  try {
    await api('login', { method: 'POST', body: { password: $('#password').value } });
    $('#password').value = '';
    start();
  } catch (ex) {
    err.textContent = ex.status === 401 ? 'Senha incorreta.'
      : ex.status === 429 ? 'Muitas tentativas. Tente de novo em 15 minutos.' : ex.message;
  }
});

async function start() {
  let st;
  try { st = await api('state'); } catch (ex) { if (ex.status !== 401) { showLogin(); $('#loginError').textContent = ex.message; } return; }
  $('#login').hidden = true;
  $('#app').hidden = false;
  state.cameras = st.config.cameras;
  renderStatus(st);
  if (!state.cameras.length) { $('#camName').textContent = 'Nenhuma câmera cadastrada'; return; }
  renderRecCams();
  if (location.hash === '#gravacoes') showTab('rec');
  else selectCamera(state.selected || state.cameras[0].id);
  clearInterval(state.thumbTimer);
  state.thumbTimer = setInterval(refreshThumbs, 20000);
  setInterval(() => api('state').then(renderStatus).catch(() => {}), 30000);
}

function renderStatus(st) {
  const el = $('#recStatus');
  const recording = Object.values(st.cameras || {}).filter(c => c.recording).length;
  el.classList.toggle('on', st.recording && recording > 0);
  el.textContent = st.recording
    ? (recording === 1 ? 'Gravando 1 câmera' : `Gravando ${recording} câmeras`)
    : 'Gravação parada';
}

// ---- abas -------------------------------------------------------------------
function showTab(which) {
  const isLive = which === 'live';
  $('#tabLive').setAttribute('aria-selected', String(isLive));
  $('#tabRec').setAttribute('aria-selected', String(!isLive));
  $('#viewLive').hidden = !isLive;
  $('#viewRec').hidden = isLive;
  history.replaceState(null, '', isLive ? location.pathname + location.search : '#gravacoes');
  if (isLive) { selectCamera(state.selected); closePlayer(); }
  else { live.close(); talk.stop(); loadRecordings(); }
}
$('#tabLive').addEventListener('click', () => showTab('live'));
$('#tabRec').addEventListener('click', () => showTab('rec'));

// ---- camera selecionada -------------------------------------------------------
function camById(id) { return state.cameras.find(c => c.id === id); }

function selectCamera(id) {
  const cam = camById(id);
  if (!cam) return;
  state.selected = id;
  $('#camName').textContent = cam.name;
  if (state.quality[id] == null) state.quality[id] = cam.liveStream === 0 ? 0 : 1;
  updateQualityButton();
  setSound(false);
  live.open(id, state.quality[id]);
  renderThumbs();
  loadControls(id);
}

function renderThumbs() {
  const box = $('#thumbs');
  box.replaceChildren(...state.cameras.map(cam => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'thumb';
    b.dataset.cam = cam.id;
    b.setAttribute('aria-current', String(cam.id === state.selected));
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    b.append(img, document.createTextNode(cam.name));
    b.addEventListener('click', () => { if (cam.id !== state.selected) selectCamera(cam.id); });
    return b;
  }));
  refreshThumbs(true);
}

async function refreshThumbs(all = false) {
  if ($('#viewLive').hidden || document.hidden) return;
  for (const b of $('#thumbs').children) {
    if (!all && b.dataset.cam === state.selected) continue; // a selecionada ja esta ao vivo
    try { b.querySelector('img').src = `${await mediaUrl(`cameras/${b.dataset.cam}/snapshot?stream=1`)}&_=${Date.now()}`; } catch (_) {}
  }
}

function updateQualityButton() {
  const hd = state.quality[state.selected] === 0;
  $('#btnQuality').textContent = hd ? 'HD' : 'SD';
  $('#btnQuality').setAttribute('aria-pressed', String(hd));
  $('#btnQuality').setAttribute('aria-label', hd ? 'Qualidade alta; tocar para economizar dados' : 'Qualidade econômica; tocar para alta');
}
$('#btnQuality').addEventListener('click', () => {
  state.quality[state.selected] = state.quality[state.selected] === 0 ? 1 : 0;
  updateQualityButton();
  live.open(state.selected, state.quality[state.selected]);
});

function setSound(on) {
  const v = $('#liveVideo');
  v.muted = !on;
  $('#btnSound').textContent = on ? 'Desligar som' : 'Ligar som';
  $('#btnSound').setAttribute('aria-pressed', String(on));
  if (on) v.play().catch(() => {});
}
$('#btnSound').addEventListener('click', () => setSound($('#liveVideo').muted));

$('#btnPhoto').addEventListener('click', async () => {
  const cam = camById(state.selected);
  try {
    const res = await fetch(`${API}/api/cameras/${cam.id}/snapshot?stream=0`, { credentials: 'include' });
    if (!res.ok) throw new Error();
    const blob = await res.blob();
    const a = document.createElement('a');
    const stamp = new Date().toLocaleString('sv-SE').replace(/[: ]/g, '-');
    a.href = URL.createObjectURL(blob);
    a.download = `${cam.name}-${stamp}.jpg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (_) {
    toast('Não foi possível salvar a foto. Tente de novo.');
  }
});

// ---- falar --------------------------------------------------------------------
const talkBtn = $('#btnTalk');
function talkState(s, message) {
  talkBtn.dataset.state = s;
  $('.talk-label', talkBtn).textContent = s === 'talking' ? 'Falando…' : s === 'connecting' ? 'Conectando…' : 'Segure para falar';
  if (s === 'error') { toast(message); talkBtn.dataset.state = 'idle'; }
}
function talkDown(e) {
  if (talkBtn.disabled || talk.ctx) return;
  e.preventDefault();
  setSound(false); // evita o som da camera voltar pelo microfone
  talk.start(state.selected, talkState);
}
function talkUp() {
  if (!talk.ctx) return;
  talk.stop();
  talkState('idle');
}
talkBtn.addEventListener('pointerdown', (e) => { talkBtn.setPointerCapture(e.pointerId); talkDown(e); });
talkBtn.addEventListener('pointerup', talkUp);
talkBtn.addEventListener('pointercancel', talkUp);
talkBtn.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) talkDown(e); });
talkBtn.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') talkUp(); });
talkBtn.addEventListener('contextmenu', (e) => e.preventDefault());

// ---- controles ----------------------------------------------------------------
async function loadControls(id) {
  $('#controls').hidden = true;
  $('#noControls').hidden = true;
  talkBtn.disabled = true;
  $('#talkHint').textContent = '';
  let info;
  try { info = await api(`cameras/${id}/controls`); } catch (ex) {
    // o servidor manda o motivo (câmera fora do ar, ONVIF desligado no app...)
    const motivo = ex.status && ex.status !== 401 ? ex.message.replace(/^onvif:\s*/, '') : 'a câmera não respondeu.';
    if (state.selected === id) $('#talkHint').textContent = `Controles indisponíveis agora: ${motivo}`;
    return;
  }
  if (state.selected !== id) return;
  state.controls = info;
  if (!info.supported) {
    $('#noControls').hidden = false;
    $('#talkHint').textContent = 'Esta câmera não tem alto-falante disponível.';
    return;
  }
  const ab = info.abilities;
  talkBtn.disabled = !ab.talk;
  $('#talkHint').textContent = ab.talk ? 'Solte para parar. O som da câmera fica mudo enquanto você fala.' : 'Esta câmera não tem alto-falante disponível.';
  $('#ptzBox').hidden = !ab.ptz;
  $('#lightBox').hidden = !ab.light;
  $('#volumeBox').hidden = !ab.volume;
  if (ab.light && info.light) renderLight(info.light);
  if (ab.volume) { $('#volume').value = info.volume; $('#volumeOut').textContent = info.volume; }
  $('#controls').hidden = false;
}

function renderLight(light) {
  for (const b of document.querySelectorAll('[data-light]')) b.setAttribute('aria-checked', String(b.dataset.light === light.WorkMode));
  $('#brightness').value = light.Brightness;
  $('#brightnessOut').textContent = light.Brightness;
}

async function control(path, body, doneMessage) {
  try {
    const r = await api(`cameras/${state.selected}/${path}`, { method: 'POST', body });
    if (doneMessage) toast(doneMessage);
    return r;
  } catch (ex) {
    if (ex.status !== 401) toast(ex.message);
    return null;
  }
}

for (const b of document.querySelectorAll('[data-ptz]')) {
  const cmd = b.dataset.ptz;
  const stop = () => { if (!b.classList.contains('moving')) return; b.classList.remove('moving'); control('ptz', { command: cmd, action: 'stop' }); };
  b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); b.classList.add('moving'); control('ptz', { command: cmd, action: 'start' }); });
  b.addEventListener('pointerup', stop);
  b.addEventListener('pointercancel', stop);
  b.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); b.classList.add('moving'); control('ptz', { command: cmd, action: 'start' }); } });
  b.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') stop(); });
}

for (const b of document.querySelectorAll('[data-light]')) {
  b.addEventListener('click', async () => {
    const r = await control('light', { mode: b.dataset.light });
    if (r) renderLight(r.light);
  });
}
$('#brightness').addEventListener('input', () => { $('#brightnessOut').textContent = $('#brightness').value; });
$('#brightness').addEventListener('change', async () => {
  const r = await control('light', { brightness: Number($('#brightness').value) });
  if (r) renderLight(r.light);
});
$('#volume').addEventListener('input', () => { $('#volumeOut').textContent = $('#volume').value; });
$('#volume').addEventListener('change', () => control('volume', { volume: Number($('#volume').value) }, 'Volume ajustado'));
$('#btnReboot').addEventListener('click', async () => {
  const cam = camById(state.selected);
  if (!confirm(`Reiniciar ${cam.name}? A gravação dela para por cerca de um minuto.`)) return;
  if (await control('reboot', {}, `${cam.name} está reiniciando`)) live.open(cam.id, state.quality[cam.id]);
});

// ---- gravacoes ----------------------------------------------------------------
let Hls = null;
const player = { cam: null, file: null, hls: null };

function renderRecCams() {
  if (!state.recCam) state.recCam = state.cameras[0].id;
  $('#recCams').replaceChildren(...state.cameras.map(cam => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(cam.id === state.recCam));
    b.textContent = cam.name;
    b.addEventListener('click', () => { state.recCam = cam.id; renderRecCams(); loadRecordings(); });
    return b;
  }));
}

function dayLabel(date) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - date) / 86400000);
  if (diff === 0) return 'Hoje';
  if (diff === 1) return 'Ontem';
  return date.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
}

async function loadRecordings() {
  const list = $('#recList');
  let items;
  try { items = (await api(`recordings/${state.recCam}`)).items; } catch (ex) {
    if (ex.status !== 401) list.replaceChildren(Object.assign(document.createElement('p'), { className: 'rec-empty', textContent: ex.message }));
    return;
  }
  if (!items.length) {
    list.replaceChildren(Object.assign(document.createElement('p'), { className: 'rec-empty', textContent: 'Ainda não há gravações desta câmera.' }));
    return;
  }
  const nodes = [];
  let lastDay = '';
  for (const it of items) {
    const m = /(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)/.exec(it.name);
    if (!m) continue;
    const date = new Date(+m[1], m[2] - 1, +m[3]);
    const day = dayLabel(date);
    if (day !== lastDay) { nodes.push(Object.assign(document.createElement('h3'), { className: 'rec-day', textContent: day })); lastDay = day; }
    const row = document.createElement('div');
    row.className = 'rec-row';
    const time = Object.assign(document.createElement('span'), { className: 'rec-time', textContent: `${m[4]}:${m[5]}` });
    const meta = Object.assign(document.createElement('span'), { className: 'rec-meta', textContent: `${Math.round(it.bytes / 1e6)} MB` });
    if (Date.now() - it.mtime < 3 * 60e3) meta.append(' ', Object.assign(document.createElement('span'), { className: 'now', textContent: 'gravando agora' }));
    const btns = document.createElement('span');
    btns.className = 'btns';
    const watch = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-ghost', textContent: 'Assistir' });
    watch.addEventListener('click', () => openPlayer(state.recCam, it.name, `${day}, ${m[4]}:${m[5]}`));
    const down = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-ghost', textContent: 'Baixar' });
    down.addEventListener('click', async () => { location.href = await mediaUrl(`recordings/${state.recCam}/download?file=${encodeURIComponent(it.name)}`); });
    btns.append(watch, down);
    row.append(time, meta, btns);
    nodes.push(row);
  }
  list.replaceChildren(...nodes);
}

async function openPlayer(camId, file, title) {
  Object.assign(player, { cam: camId, file });
  $('#player').hidden = false;
  $('#playerTitle').textContent = `${camById(camId).name}, ${title}`;
  $('#recStart').value = 0;
  $('#recStartOut').textContent = '00:00';
  $('#player').scrollIntoView({ behavior: 'smooth', block: 'start' });
  await playFrom(0);
}

async function playFrom(minute) {
  const video = $('#recVideo');
  const src = await mediaUrl(`recordings/${player.cam}/play/${encodeURIComponent(player.file)}/${minute * 60}/index.m3u8`);
  if (player.hls) { player.hls.destroy(); player.hls = null; }
  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = src;
  } else {
    if (!Hls) Hls = (await import('https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.mjs')).default;
    player.hls = new Hls();
    player.hls.loadSource(src);
    player.hls.attachMedia(video);
  }
  video.play().catch(() => {});
}

$('#recStart').addEventListener('input', () => { $('#recStartOut').textContent = `${String($('#recStart').value).padStart(2, '0')}:00`; });
$('#recStart').addEventListener('change', () => playFrom(Number($('#recStart').value)));

function closePlayer() {
  const video = $('#recVideo');
  if (player.hls) { player.hls.destroy(); player.hls = null; }
  video.removeAttribute('src');
  video.load();
  $('#player').hidden = true;
}
$('#btnClosePlayer').addEventListener('click', closePlayer);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { talk.stop(); talkState('idle'); }
});

start();
