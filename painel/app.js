// Painel das cameras de casa (estatico, na Vercel). Conversa com o servidor do PC
// pelo Cloudflare Tunnel: API com cookie, ao vivo por WebSocket (MSE) ou HLS no
// iPhone antigo, microfone por WebSocket (PCM 16 bits 8 kHz).
// A tela e o video; o resto flutua por cima. Nas gravacoes, a barra de baixo e uma
// tira de quadros (miniaturas do servidor) que se arrasta como num editor de video.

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

// Token curto para midia (HLS, foto, miniaturas): vai no caminho da URL.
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

function stageMsg(msg) {
  $('#stageMsg').textContent = msg;
  $('#stageMsg').hidden = !msg;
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
const state = { cameras: [], selected: null, quality: {}, controls: null, recCam: null,
  thumbTimer: null, stateTimer: null, tab: 'live', warnedOldServer: false };
const live = new LivePlayer($('#liveVideo'), stageMsg);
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
  try { st = await api('state?view=1'); } catch (ex) { if (ex.status !== 401) { showLogin(); $('#loginError').textContent = ex.message; } return; }
  $('#login').hidden = true;
  $('#app').hidden = false;
  state.cameras = st.config.cameras;
  renderStatus(st);
  if (!state.cameras.length) { $('#camName').textContent = 'Nenhuma câmera'; stageMsg('Nenhuma câmera cadastrada.'); return; }
  renderRecCams();
  renderRail();
  if (location.hash === '#gravacoes') showTab('rec');
  else if (location.hash === '#alertas') showTab('alerts');
  else selectCamera(state.selected || state.cameras[0].id);
  prepararAvisos();
  atualizaAlertas(st);
  clearInterval(state.thumbTimer);
  state.thumbTimer = setInterval(refreshRail, 20000);
  clearInterval(state.stateTimer);
  state.stateTimer = setInterval(pollStatus, 30000);
}

function pollStatus() {
  if (document.hidden) return; // com a aba escondida ninguem le o aviso
  api('state?view=1').then(renderStatus).catch(() => {});
}

function renderStatus(st) {
  if (st.events) atualizaAlertas(st);
  renderDisco(st);
  const el = $('#recStatus');
  const recording = Object.values(st.cameras || {}).filter(c => c.recording).length;
  el.classList.toggle('on', st.recording && recording > 0);
  const texto = st.recording
    ? (recording === 1 ? 'Gravando 1 câmera' : `Gravando ${recording} câmeras`)
    : 'Gravação parada';
  // o texto vive num <span> porque no celular, com tres abas, so o ponto cabe
  $('#recStatusText').textContent = texto;
  el.title = texto;
}

// ---- abas -------------------------------------------------------------------
const HASH_ABA = { rec: '#gravacoes', alerts: '#alertas' };
function showTab(which) {
  state.tab = which;
  for (const [aba, botao] of [['live', '#tabLive'], ['rec', '#tabRec'], ['alerts', '#tabAlerts']]) {
    $(botao).setAttribute('aria-selected', String(which === aba));
  }
  $('#viewLive').hidden = which !== 'live';
  $('#viewRec').hidden = which !== 'rec';
  $('#viewAlerts').hidden = which !== 'alerts';
  $('#liveVideo').hidden = which !== 'live';
  $('#recVideo').hidden = which !== 'rec';
  history.replaceState(null, '', HASH_ABA[which] || location.pathname + location.search);
  if (which === 'live') {
    closePlayer();
    stageMsg('');
    selectCamera(state.selected);
    idlePoke();
    return;
  }
  // fora do ao vivo nada de video nem microfone abertos: gastariam dados do
  // celular sem ninguem olhando
  live.close();
  talk.stop();
  stageMsg('');
  hud.classList.remove('idle');
  if (which === 'rec') openRecordings();
  else { closePlayer(); abrirAlertas(); }
}
$('#tabLive').addEventListener('click', () => showTab('live'));
$('#tabRec').addEventListener('click', () => showTab('rec'));
$('#tabAlerts').addEventListener('click', () => showTab('alerts'));

// ---- esconder o HUD quando ninguem mexe (ao vivo) -----------------------------
const hud = $('#hud');
let idleTimer = null;
function idleLocked() {
  return state.tab !== 'live' || !$('#ptzPanel').hidden || !$('#setPanel').hidden || !!talk.ctx;
}
function idlePoke() {
  // a classe sai antes do refresh: refreshRail desiste se o HUD ainda estiver escondido
  const voltou = hud.classList.contains('idle');
  hud.classList.remove('idle');
  if (voltou) refreshRail(true); // estavam paradas: atualiza agora
  clearTimeout(idleTimer);
  if (idleLocked()) return;
  idleTimer = setTimeout(() => { if (!idleLocked()) hud.classList.add('idle'); }, 6000);
}
for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel']) {
  window.addEventListener(ev, idlePoke, { passive: true });
}

// ---- palco: toque e tela cheia ------------------------------------------------
$('#stage').addEventListener('click', () => {
  if (state.tab === 'rec') { togglePlay(); return; }
  if (hud.classList.contains('idle')) idlePoke();
  else { clearTimeout(idleTimer); hud.classList.add('idle'); }
});
$('#stage').addEventListener('dblclick', () => {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen?.().catch(() => {});
});
$('#btnFit').addEventListener('click', () => {
  const fill = $('#app').dataset.fit !== 'fill';
  $('#app').dataset.fit = fill ? 'fill' : 'fit';
  $('#btnFit').setAttribute('aria-pressed', String(fill));
  $('#btnFit').setAttribute('aria-label', fill ? 'Ajustar à tela' : 'Preencher a tela');
});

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
  for (const b of $('#camRail').children) b.setAttribute('aria-current', String(b.dataset.cam === id));
  loadControls(id);
}

function renderRail() {
  const box = $('#camRail');
  box.replaceChildren(...state.cameras.map(cam => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rail-cam';
    b.dataset.cam = cam.id;
    b.setAttribute('aria-current', String(cam.id === state.selected));
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    b.append(img, Object.assign(document.createElement('span'), { textContent: cam.name }));
    b.addEventListener('click', () => { if (cam.id !== state.selected) selectCamera(cam.id); });
    return b;
  }));
  refreshRail(true);
}

async function refreshRail(all = false) {
  // Cada foto acorda o RTSP da camera no PC e gasta dados do celular: so renova
  // se alguem estiver de fato olhando o trilho.
  if (state.tab !== 'live' || document.hidden || hud.classList.contains('idle')) return;
  for (const b of $('#camRail').children) {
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
  $('#btnSound').setAttribute('aria-pressed', String(on));
  $('#btnSound').setAttribute('aria-label', on ? 'Desligar som' : 'Ligar som');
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

// paineis flutuantes: um de cada vez
function togglePanel(btnSel, panelSel) {
  const panel = $(panelSel), btn = $(btnSel);
  const open = panel.hidden;
  for (const [b, p] of [['#btnPtz', '#ptzPanel'], ['#btnSet', '#setPanel']]) {
    $(p).hidden = true;
    $(b).setAttribute('aria-pressed', 'false');
  }
  panel.hidden = !open;
  btn.setAttribute('aria-pressed', String(open));
  idlePoke();
}
$('#btnPtz').addEventListener('click', () => togglePanel('#btnPtz', '#ptzPanel'));
$('#btnSet').addEventListener('click', () => togglePanel('#btnSet', '#setPanel'));

// ---- falar --------------------------------------------------------------------
const talkBtn = $('#btnTalk');
function talkState(s, message) {
  talkBtn.dataset.state = s;
  if (s === 'error') { toast(message); talkBtn.dataset.state = 'idle'; }
  $('#talkHint').textContent = s === 'talking' ? 'Falando… solte para parar.'
    : s === 'connecting' ? 'Conectando…' : (talkBtn.dataset.hint || '');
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
  $('#noControls').hidden = true;
  talkBtn.disabled = true;
  talkBtn.dataset.hint = '';
  $('#talkHint').textContent = '';
  for (const b of ['#btnPtz', '#btnSet']) $(b).disabled = true;
  let info;
  try { info = await api(`cameras/${id}/controls`); } catch (ex) {
    // o servidor manda o motivo (câmera fora do ar, ONVIF desligado no app...)
    const motivo = ex.status && ex.status !== 401 ? ex.message.replace(/^onvif:\s*/, '') : 'a câmera não respondeu.';
    if (state.selected === id) {
      talkBtn.dataset.hint = `Controles indisponíveis agora: ${motivo}`;
      $('#talkHint').textContent = talkBtn.dataset.hint;
    }
    return;
  }
  if (state.selected !== id) return;
  state.controls = info;
  if (!info.supported) {
    $('#btnSet').disabled = false;
    $('#noControls').hidden = false;
    $('#lightBox').hidden = $('#volumeBox').hidden = true;
    talkBtn.dataset.hint = 'Esta câmera não tem alto-falante.';
    $('#talkHint').textContent = talkBtn.dataset.hint;
    return;
  }
  const ab = info.abilities;
  talkBtn.disabled = !ab.talk;
  talkBtn.dataset.hint = ab.talk ? 'Segure para falar pela câmera.' : 'Esta câmera não tem alto-falante.';
  $('#talkHint').textContent = talkBtn.dataset.hint;
  $('#btnPtz').disabled = !ab.ptz;
  $('#btnSet').disabled = !(ab.light || ab.volume);
  $('#lightBox').hidden = !ab.light;
  $('#volumeBox').hidden = !ab.volume;
  if (ab.light && info.light) renderLight(info.light);
  if (ab.volume) { $('#volume').value = info.volume; $('#volumeOut').textContent = info.volume; }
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

// ============================================================================
//  Gravacoes: linha do tempo com tira de quadros
// ============================================================================
const CELL_W = 112;                  // largura de um "quadro" na tira
const ZOOMS = [                      // quanto tempo cabe em cada quadro
  { step: 3600, label: '1 h' },
  { step: 1800, label: '30 min' },
  { step: 600, label: '10 min' },
  { step: 300, label: '5 min' },
  { step: 60, label: '1 min' },
  { step: 15, label: '15 s' }
];
const TICKS = [15, 30, 60, 300, 600, 1800, 3600, 7200, 21600, 43200, 86400];

const clock = ms => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const hhmm = ms => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
// nos zooms curtos, sem os segundos as etiquetas ficariam todas iguais
const stamp = (ms, stepSec) => (stepSec < 60 ? clock(ms) : hhmm(ms));
function midnight(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
// Alinha na grade contando a partir da meia-noite local: os quadros caem sempre
// em horas redondas (:00, :05...) e as miniaturas se reaproveitam entre zooms.
function gridFloor(ms, stepSec) {
  const base = midnight(ms), s = stepSec * 1000;
  return base + Math.floor((ms - base) / s) * s;
}
// Inicio pelo nome do arquivo (%Y-%m-%d_%H-%M-%S.mkv). A lista de arquivos nao
// depende do startMs do servidor: assim ela serve tambem quando o PC de casa
// ainda esta numa versao antiga, que e quando mais se precisa dela.
function startOfName(name) {
  const m = /(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)(?:-(\d\d))?/.exec(name || '');
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime() : null;
}
function dayLabel(ms) {
  const diff = Math.round((midnight(Date.now()) - midnight(ms)) / 86400000);
  if (diff === 0) return 'Hoje';
  if (diff === 1) return 'Ontem';
  return new Date(ms).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
}

// Fila das miniaturas: poucas de cada vez e sempre a mais perto do cursor primeiro
// (do lado do servidor cada uma e um ffmpeg).
const thumbQueue = {
  pending: new Map(), // cell -> { cam, file, sec }
  running: 0,
  max: 4,   // o servidor aceita 4 ao mesmo tempo
  push(cell, job) { this.pending.set(cell, job); this.pump(); },
  drop(cell) { this.pending.delete(cell); },
  pump() {
    while (this.running < this.max && this.pending.size) {
      let best = null, bestD = Infinity;
      for (const [cell, job] of this.pending) {
        const d = Math.abs(Number(cell.dataset.dist) || 0);
        if (d < bestD) { bestD = d; best = [cell, job]; }
      }
      const [cell, job] = best;
      this.pending.delete(cell);
      this.running++;
      this.load(cell, job).finally(() => { this.running--; this.pump(); });
    }
  },
  async load(cell, job, attempt = 0) {
    const img = cell.querySelector('img');
    if (!img || !cell.isConnected) return;
    try {
      const src = await mediaUrl(`recordings/${job.cam}/thumb/${encodeURIComponent(job.file)}/${job.sec}`);
      await new Promise((resolve, reject) => {
        img.onload = () => { img.classList.add('ready'); cell.dataset.src = src; resolve(); };
        img.onerror = reject;
        img.src = src;
      });
    } catch (_) {
      // 503 = fila cheia no PC; 404 = quadro que nao existe (arquivo curto)
      if (attempt < 1 && cell.isConnected) {
        await new Promise(r => setTimeout(r, 1500));
        return this.load(cell, job, attempt + 1);
      }
      cell.classList.add('gap');
    }
  }
};

class Timeline {
  constructor() {
    this.strip = $('#tlStrip');
    this.track = $('#tlTrack');
    this.ruler = $('#tlRuler');
    this.segs = [];
    this.cells = new Map();  // instante do quadro -> elemento
    this.center = Date.now();
    this.zoom = 3;
    this.dragging = false;
    this.loadTimer = null;
    this._bind();
  }

  get step() { return ZOOMS[this.zoom].step; }
  get pxPerSec() { return CELL_W / this.step; }

  setSegments(items) {
    this.segs = items
      .filter(it => it.startMs && it.durationMs > 1000)
      .map(it => ({ name: it.name, start: it.startMs, end: it.startMs + it.durationMs, growing: it.growing }))
      .sort((a, b) => a.start - b.start);
    this.min = this.segs.length ? this.segs[0].start : Date.now();
    this.max = this.segs.length ? this.segs[this.segs.length - 1].end : Date.now();
    $('#tlEmpty').hidden = !!this.segs.length;
    this.strip.hidden = !this.segs.length;
  }

  // Que gravacao cobre este instante (e a que segundo dela).
  at(ms) {
    for (const seg of this.segs) {
      if (ms >= seg.start && ms < seg.end) return { seg, sec: Math.floor((ms - seg.start) / 1000) };
    }
    return null;
  }

  clamp(ms) { return Math.min(this.max - 500, Math.max(this.min, ms)); }

  render() {
    const W = this.strip.clientWidth;
    if (!W || !this.segs.length) return;
    const pps = this.pxPerSec;
    const spanMs = (W / pps) * 1000;
    const left = this.center - spanMs / 2;
    const margin = spanMs / 2;
    const xOf = ms => (ms - left) / 1000 * pps;

    // quadros: um por passo da grade, na largura exata do passo
    const stepMs = this.step * 1000;
    const from = gridFloor(left - margin, this.step);
    const to = left + spanMs + margin;
    const want = new Set();
    for (let t = from; t < to; t += stepMs) {
      if (t + stepMs <= this.min || t >= this.max) continue; // fora do que existe gravado
      want.add(t);
      let cell = this.cells.get(t);
      if (!cell) { cell = this._cell(t, stepMs, this.step); this.cells.set(t, cell); this.track.append(cell); }
      cell.dataset.dist = String(Math.round((t + stepMs / 2 - this.center) / 1000));
      cell.style.left = `${xOf(t) + 1}px`;
      cell.style.width = `${Math.max(2, xOf(t + stepMs) - xOf(t) - 2)}px`;
    }
    for (const [t, cell] of this.cells) {
      if (want.has(t)) continue;
      thumbQueue.drop(cell);
      cell.remove();
      this.cells.delete(t);
    }
    thumbQueue.pump();

    // regua: marcas em tempos redondos, com pelo menos ~150px entre elas
    const tickSec = TICKS.find(s => s * pps >= 150) || TICKS[TICKS.length - 1];
    const ticks = [];
    let firstTick = gridFloor(left, tickSec);
    if (firstTick < left) firstTick += tickSec * 1000; // senao a etiqueta sai cortada
    for (let t = firstTick; t < left + spanMs; t += tickSec * 1000) {
      const el = document.createElement('span');
      el.className = 'tl-tick';
      el.style.left = `${xOf(t)}px`;
      el.textContent = tickSec >= 86400 ? dayLabel(t) : stamp(t, tickSec);
      ticks.push(el);
    }
    this.ruler.replaceChildren(...ticks);

    $('#tlClock').textContent = clock(this.center);
    $('#tlDay').textContent = dayLabel(this.center);
    $('#tlZoom').textContent = ZOOMS[this.zoom].label;
    this.strip.setAttribute('aria-valuemin', String(Math.round(this.min / 1000)));
    this.strip.setAttribute('aria-valuemax', String(Math.round(this.max / 1000)));
    this.strip.setAttribute('aria-valuenow', String(Math.round(this.center / 1000)));
    this.strip.setAttribute('aria-valuetext', `${dayLabel(this.center)}, ${clock(this.center)}`);
  }

  _cell(t, stepMs, stepSec) {
    const cell = document.createElement('div');
    cell.className = 'tl-cell';
    const hit = this.at(t + Math.min(stepMs, 4000) / 2);
    if (!hit) { cell.classList.add('gap'); return cell; }
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    cell.append(img, Object.assign(document.createElement('time'), { textContent: stamp(t, stepSec) }));
    thumbQueue.push(cell, { cam: state.recCam, file: hit.seg.name, sec: hit.sec });
    return cell;
  }

  // Quadro sob o cursor, para a previa em tela cheia enquanto arrasta.
  frameUnderHead() {
    const t = gridFloor(this.center, this.step);
    const cell = this.cells.get(t);
    return cell && cell.dataset.src;
  }

  goTo(ms, { load = true } = {}) {
    this.center = this.clamp(ms);
    this.render();
    if (load) this.scheduleLoad();
  }

  panPx(dx) { this.goTo(this.center - dx / this.pxPerSec * 1000, { load: false }); }

  clearCells() {
    for (const [, cell] of this.cells) { thumbQueue.drop(cell); cell.remove(); }
    this.cells.clear();
  }

  setZoom(i) {
    const next = Math.min(ZOOMS.length - 1, Math.max(0, i));
    if (next === this.zoom) return;
    this.zoom = next;
    this.clearCells();
    this.render();
  }

  cancelLoad() { clearTimeout(this.loadTimer); }

  scheduleLoad() {
    clearTimeout(this.loadTimer);
    // cada ponto novo abre uma conversao no PC: espera a mao parar
    this.loadTimer = setTimeout(() => playAt(this.center), 400);
  }

  _bind() {
    const strip = this.strip;
    const points = new Map();
    let lastX = 0, pinch = 0, moved = 0, vel = 0, lastT = 0, inertia = null;

    const stopInertia = () => { cancelAnimationFrame(inertia); inertia = null; };

    strip.addEventListener('pointerdown', (e) => {
      if (!this.segs.length) return;
      strip.setPointerCapture(e.pointerId);
      points.set(e.pointerId, e.clientX);
      stopInertia();
      if (points.size === 1) {
        this.dragging = true;
        strip.classList.add('dragging');
        lastX = e.clientX; moved = 0; vel = 0; lastT = e.timeStamp;
        follow.off();
      } else if (points.size === 2) {
        const [a, b] = [...points.values()];
        pinch = Math.abs(a - b);
      }
    });

    strip.addEventListener('pointermove', (e) => {
      if (!points.has(e.pointerId)) return;
      points.set(e.pointerId, e.clientX);
      if (points.size >= 2) {
        const [a, b] = [...points.values()];
        const d = Math.abs(a - b);
        if (pinch && Math.abs(d - pinch) > 60) { this.setZoom(this.zoom + (d > pinch ? 1 : -1)); pinch = d; }
        return;
      }
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      moved += Math.abs(dx);
      const dt = e.timeStamp - lastT || 16;
      vel = dx / dt; lastT = e.timeStamp;
      this.panPx(dx);
      showScrub(this.frameUnderHead());
    });

    const up = (e) => {
      if (!points.delete(e.pointerId)) return;
      if (points.size) return;
      this.dragging = false;
      strip.classList.remove('dragging');
      if (moved < 4) { // toque seco: vai para o ponto tocado
        const r = strip.getBoundingClientRect();
        this.goTo(this.center + (e.clientX - (r.left + r.width / 2)) / this.pxPerSec * 1000);
        return;
      }
      // pequena inercia, como numa mesa de corte
      const startVel = vel;
      const t0 = performance.now();
      const glide = (now) => {
        const k = Math.exp(-(now - t0) / 140);
        const dx = startVel * 16 * k;
        if (Math.abs(dx) < 0.4) { inertia = null; return this.scheduleLoad(); }
        this.panPx(dx);
        inertia = requestAnimationFrame(glide);
      };
      if (Math.abs(startVel) > 0.15) inertia = requestAnimationFrame(glide);
      else this.scheduleLoad();
    };
    strip.addEventListener('pointerup', up);
    strip.addEventListener('pointercancel', up);

    strip.addEventListener('wheel', (e) => {
      if (!this.segs.length) return;
      e.preventDefault();
      stopInertia();
      follow.off();
      if (e.ctrlKey) { this.setZoom(this.zoom + (e.deltaY < 0 ? 1 : -1)); this.scheduleLoad(); return; }
      this.panPx(-(Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY));
      this.scheduleLoad();
    }, { passive: false });

    strip.addEventListener('keydown', (e) => {
      const big = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowLeft') { follow.off(); this.goTo(this.center - this.step * 1000 * big); }
      else if (e.key === 'ArrowRight') { follow.off(); this.goTo(this.center + this.step * 1000 * big); }
      else if (e.key === '+' || e.key === '=') this.setZoom(this.zoom + 1);
      else if (e.key === '-') this.setZoom(this.zoom - 1);
      else return;
      e.preventDefault();
    });

    addEventListener('resize', () => this.render());
  }
}

const tl = new Timeline();

// A previa e o proprio quadro da tira: aparece durante o arrasto e sai quando o
// video volta a tocar naquele ponto.
function showScrub(src) {
  const el = $('#scrubFrame');
  if (!src) return;
  if (el.getAttribute('src') !== src) el.src = src;
  el.hidden = false;
}
function hideScrub() { clearTimeout(scrubTimer); $('#scrubFrame').hidden = true; }
let scrubTimer = null;
// se o video nao comecar, a previa sai sozinha (senao ficaria congelada na tela)
function scrubFallback() { clearTimeout(scrubTimer); scrubTimer = setTimeout(hideScrub, 12000); }

// Acompanha o video: o cursor anda junto com o que esta tocando.
const follow = {
  on: true,
  off() { this.on = false; },
  tick() {
    if (!this.on || tl.dragging || player.startSec == null || !player.seg) return;
    const v = $('#recVideo');
    if (v.paused) return;
    tl.center = tl.clamp(player.seg.start + (player.startSec + v.currentTime) * 1000);
    tl.render();
  }
};

const player = { seg: null, startSec: null, hls: null };
let Hls = null;

async function openRecordings() {
  await loadRecordings();
  if (!tl.segs.length) return;
  follow.on = true;
  tl.goTo(tl.max - 30000);
}

function renderRecCams() {
  if (!state.recCam) state.recCam = state.cameras[0].id;
  $('#recCams').replaceChildren(...state.cameras.map(cam => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(cam.id === state.recCam));
    b.textContent = cam.name;
    b.addEventListener('click', () => {
      if (cam.id === state.recCam) return;
      state.recCam = cam.id;
      renderRecCams();
      tl.cancelLoad();
      closePlayer();
      tl.clearCells(); // os quadros sao de outra camera
      openRecordings();
    });
    return b;
  }));
}

async function loadRecordings() {
  let items;
  try { items = (await api(`recordings/${state.recCam}`)).items; } catch (ex) {
    if (ex.status !== 401) { $('#tlEmpty').hidden = false; $('#tlEmpty').textContent = ex.message; tl.strip.hidden = true; }
    return;
  }
  // O painel (Vercel) e o servidor de casa sobem separados: se vierem gravacoes
  // sem startMs, quem esta velho e o servidor - e o aviso tem de dizer isso, em
  // vez de "nao ha gravacoes" com a lista cheia de arquivos ao lado.
  $('#tlEmpty').textContent = items.length
    ? 'O servidor de casa está numa versão antiga: reinicie o NVR para ver a linha do tempo. Os arquivos continuam na lista.'
    : 'Ainda não há gravações desta câmera.';
  tl.setSegments(items);
  renderFiles(items);
  if (items.length && !tl.segs.length && !state.warnedOldServer) { state.warnedOldServer = true; setFiles(true); }
}

function renderFiles(items) {
  const list = $('#recList');
  if (!items.length) {
    list.replaceChildren(Object.assign(document.createElement('p'), { className: 'rec-empty', textContent: 'Ainda não há gravações desta câmera.' }));
    return;
  }
  const nodes = [];
  let lastDay = '';
  for (const it of items) {
    const start = it.startMs || startOfName(it.name);
    if (!start) continue;
    const day = dayLabel(start);
    if (day !== lastDay) { nodes.push(Object.assign(document.createElement('h3'), { className: 'rec-day', textContent: day })); lastDay = day; }
    const row = document.createElement('div');
    row.className = 'rec-row';
    const time = Object.assign(document.createElement('button'), {
      type: 'button', className: 'rec-time', textContent: hhmm(start), title: 'Ir para este ponto'
    });
    time.addEventListener('click', () => { follow.on = true; tl.goTo(start + 1000); });
    const meta = Object.assign(document.createElement('span'), { className: 'rec-meta', textContent: `${Math.round(it.bytes / 1e6)} MB` });
    const growing = it.growing != null ? it.growing : Date.now() - it.mtime < 3 * 60e3;
    if (growing) meta.append(' ', Object.assign(document.createElement('span'), { className: 'now', textContent: 'gravando agora' }));
    const down = document.createElement('button');
    down.type = 'button';
    down.className = 'ico';
    down.setAttribute('aria-label', `Baixar gravação de ${hhmm(start)}`);
    down.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v10m0 0l-3.5-3.5M12 14l3.5-3.5M5 19h14"/></svg>';
    down.addEventListener('click', async () => { location.href = await mediaUrl(`recordings/${state.recCam}/download?file=${encodeURIComponent(it.name)}`); });
    row.append(time, meta, down);
    nodes.push(row);
  }
  list.replaceChildren(...nodes);
}

function setFiles(open) {
  $('#filesPanel').hidden = !open;
  $('#btnFiles').setAttribute('aria-pressed', String(open));
}
$('#btnFiles').addEventListener('click', () => setFiles($('#filesPanel').hidden));
$('#btnFilesClose').addEventListener('click', () => setFiles(false));

// Toca a partir de um instante do dia: reaproveita a conversao aberta quando o
// ponto ja esta no video carregado, senao abre outra no PC.
async function playAt(ms) {
  const hit = tl.at(ms);
  const video = $('#recVideo');
  if (!hit) { hideScrub(); stageMsg('Nada gravado neste horário.'); return; }
  stageMsg('');
  follow.on = true; // dai em diante o cursor anda junto com o video
  scrubFallback();
  if (player.seg && player.seg.name === hit.seg.name && player.startSec != null) {
    const t = hit.sec - player.startSec;
    const end = video.seekable.length ? video.seekable.end(video.seekable.length - 1) : 0;
    if (t >= 0 && t <= end) {
      video.currentTime = t;
      video.play().catch(() => {});
      return;
    }
  }
  player.seg = hit.seg;
  player.startSec = hit.sec;
  const src = await mediaUrl(`recordings/${state.recCam}/play/${encodeURIComponent(hit.seg.name)}/${hit.sec}/index.m3u8`);
  if (player.hls) { player.hls.destroy(); player.hls = null; }
  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = src;
  } else {
    if (!Hls) Hls = (await import('https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.mjs')).default;
    player.hls = new Hls({ maxBufferLength: 20 });
    player.hls.loadSource(src);
    player.hls.attachMedia(video);
  }
  video.play().catch(() => {});
}

function togglePlay() {
  const v = $('#recVideo');
  if (!player.seg) { tl.scheduleLoad(); return; }
  if (v.paused) { follow.on = true; v.play().catch(() => {}); } else v.pause();
  $('#btnPlay').dataset.playing = String(!v.paused);
}
$('#btnPlay').addEventListener('click', togglePlay);

const recVideo = $('#recVideo');
recVideo.addEventListener('playing', () => { hideScrub(); $('#btnPlay').dataset.playing = 'true'; stageMsg(''); });
recVideo.addEventListener('pause', () => { $('#btnPlay').dataset.playing = 'false'; });
recVideo.addEventListener('waiting', () => { if (state.tab === 'rec') stageMsg('Preparando o vídeo…'); });
recVideo.addEventListener('timeupdate', () => follow.tick());
recVideo.addEventListener('ended', () => {
  // acabou o arquivo: segue no seguinte, se houver
  const next = tl.segs.find(s => player.seg && s.start >= player.seg.end);
  if (next) { follow.on = true; tl.goTo(next.start + 1000); }
});

function closePlayer() {
  const video = $('#recVideo');
  if (player.hls) { player.hls.destroy(); player.hls = null; }
  video.removeAttribute('src');
  video.load();
  player.seg = null;
  player.startSec = null;
  hideScrub();
  $('#btnPlay').dataset.playing = 'false';
}

$('#btnNow').addEventListener('click', async () => { await loadRecordings(); follow.on = true; tl.goTo(tl.max - 30000); });
$('#btnDayPrev').addEventListener('click', () => { follow.off(); tl.goTo(tl.center - 86400000); });
$('#btnDayNext').addEventListener('click', () => { follow.off(); tl.goTo(tl.center + 86400000); });
$('#btnZoomIn').addEventListener('click', () => tl.setZoom(tl.zoom + 1));
$('#btnZoomOut').addEventListener('click', () => tl.setZoom(tl.zoom - 1));

// a gravacao em curso cresce: atualiza a lista de vez em quando
setInterval(() => { if (state.tab === 'rec' && !document.hidden && !tl.dragging) loadRecordings(); }, 60000);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { talk.stop(); talkState('idle'); return; }
  pollStatus();
  if (state.tab === 'live') refreshRail(true);
});

start();

// ---- alertas ----------------------------------------------------------------
// A aba vive de dois pedaços: quem está em casa (vem da varredura de Wi-Fi do
// servidor) e o que as câmeras viram. Chega junto com o /api/state, que o painel
// já busca de 30 em 30 s; abrir a aba força uma busca na hora.
const ICONE_ALERTA = { person: '🧍', arrival: '🏠', departure: '🚪', tamper: '⚠️', motion: '👀', note: '🔔' };
const quando = (ms) => {
  const s = Math.floor((Date.now() - ms) / 1000);
  if (s < 60) return 'agora';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
};
const escapa = (t) => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function atualizaAlertas(st) {
  if (st.presence) renderCasa(st.presence);
  if (st.events) renderFeed(st.events);
  const n = st.eventsUnseen || 0;
  const badge = $('#alertBadge');
  badge.hidden = !n;
  badge.textContent = n > 99 ? '99+' : String(n);
}

// "guardando 7 dias · 51 GB livres", e em ambar quando estiver perto do minimo.
// Abaixo de minFreeGB a retencao passa a apagar as gravacoes mais antigas antes
// do prazo: o historico encolhe sem ninguem perceber.
const GB = (b) => `${(b / 1e9).toFixed(b < 1e10 ? 1 : 0)} GB`;
function renderDisco(st) {
  const el = $('#disco');
  if (!el) return;
  const d = st.disk, c = st.config || {};
  if (!d || !d.total) { el.textContent = ''; return; }
  const minimo = (c.minFreeGB || 0) * 1e9;
  const apertado = minimo > 0 && d.free < minimo * 1.5;
  el.classList.toggle('apertado', apertado);
  el.textContent = apertado
    ? `${GB(d.free)} livres — perto do mínimo de ${c.minFreeGB} GB: as gravações mais antigas começam a ser apagadas antes dos ${c.retentionDays} dias.`
    : `Guardando ${c.retentionDays} dias · ${GB(d.free)} livres de ${GB(d.total)}`;
}

function renderCasa(pr) {
  const alvo = $('#casaPessoas');
  if (!pr.pessoas || !pr.pessoas.length) {
    alvo.innerHTML = '<p class="casa-vazio">Ninguém cadastrado ainda. Cadastre os moradores no painel de casa.</p>';
    return;
  }
  const ordenados = pr.pessoas.slice().sort((a, b) => (b.emCasa - a.emCasa) || a.name.localeCompare(b.name));
  alvo.innerHTML = ordenados.map(p =>
    `<span class="morador ${p.emCasa ? 'dentro' : 'fora'}">${escapa(p.name)}</span>`).join('');
}

function renderFeed(eventos) {
  const alvo = $('#feedList');
  if (!eventos.length) {
    alvo.innerHTML = '<p class="alert-vazio">Nenhum alerta ainda.</p>';
    return;
  }
  alvo.innerHTML = eventos.map(e => {
    const cam = state.cameras.find(c => c.id === e.camId);
    const sub = [cam && cam.name, e.score ? `${Math.round(e.score * 100)}%` : null].filter(Boolean).join(' · ');
    return `<article class="alerta tipo-${e.type} ${e.seen ? '' : 'novo'}">
      ${e.snap ? `<img alt="" data-snap="${escapa(e.snap)}">`
        : `<div class="marca">${ICONE_ALERTA[e.type] || '🔔'}</div>`}
      <div class="corpo">
        <p class="titulo">${escapa(e.text || e.type)}</p>
        ${sub ? `<p class="sub">${escapa(sub)}</p>` : ''}
      </div>
      <span class="quando">${quando(e.t)}</span>
    </article>`;
  }).join('');
  // as fotos vão por token de mídia no caminho (o <img> de outra origem não
  // manda o cookie da sessão)
  for (const img of alvo.querySelectorAll('img[data-snap]')) {
    mediaUrl(`events/${encodeURIComponent(img.dataset.snap)}/snap`)
      .then(u => { img.src = u; })
      .catch(() => { img.remove(); });
  }
}

async function abrirAlertas() {
  try {
    const r = await api('events?limit=50');
    renderFeed(r.items || []);
    const badge = $('#alertBadge');
    badge.hidden = !r.naoVistos;
    badge.textContent = r.naoVistos > 99 ? '99+' : String(r.naoVistos || '');
    const pr = await api('presence?view=1');
    renderCasa(pr);
  } catch (ex) { if (ex.status !== 401) toast(ex.message); }
}

$('#btnFeedSeen').addEventListener('click', async () => {
  const ids = [...$('#feedList').querySelectorAll('.alerta.novo')].length;
  try {
    const r = await api('events?limit=100');
    await api('events/seen', { method: 'POST', body: { ids: (r.items || []).map(e => e.id) } });
    abrirAlertas();
    toast(ids ? 'Alertas marcados como lidos' : 'Nada novo por aqui');
  } catch (ex) { if (ex.status !== 401) toast(ex.message); }
});

// ---- avisos no celular ------------------------------------------------------
// Só funciona em HTTPS. No **iPhone** ainda exige "Adicionar à Tela de Início":
// o Safari não deixa um site comum pedir notificação. No **Android** não exige —
// instalar só dá o ícone e a janela sem barra. A dica diz qual é o seu caso, em
// vez de deixar um botão que falha sem explicação.
const noIphone = /iPad|iPhone|iPod/.test(navigator.userAgent);
const noAndroid = /Android/.test(navigator.userAgent);
const instalado = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// O Android avisa quando o app pode ser instalado; guardamos o evento para
// oferecer um botão de verdade, em vez de mandar o usuário caçar no menu ⋮.
let promptInstalar = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  promptInstalar = e;
  $('#btnInstalar').hidden = false;
});
window.addEventListener('appinstalled', () => {
  promptInstalar = null;
  $('#btnInstalar').hidden = true;
  toast('App instalado. Abra pelo ícone para receber os avisos.');
});
$('#btnInstalar').addEventListener('click', async () => {
  if (!promptInstalar) return;
  promptInstalar.prompt();
  const escolha = await promptInstalar.userChoice.catch(() => ({ outcome: 'dismissed' }));
  if (escolha.outcome === 'accepted') { promptInstalar = null; $('#btnInstalar').hidden = true; }
});

function pushPossivel() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window;
}
function bytesDaChave(b64) {
  const s = (b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}

async function prepararAvisos() {
  const botao = $('#btnPush'), dica = $('#pushHint');
  if (!pushPossivel()) {
    botao.hidden = true;
    dica.textContent = !window.isSecureContext
      ? 'Os avisos exigem HTTPS. Abra o painel pelo endereço do túnel, não pelo IP da rede local.'
      : noIphone && !instalado
        ? 'No iPhone, toque em Compartilhar › Adicionar à Tela de Início e abra o painel por esse ícone.'
        : 'Este navegador não faz notificação web.';
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    // o worker precisa saber o endereço do servidor de casa para buscar a foto
    // do alerta quando o app estiver fechado
    const c = await caches.open('nvr-config');
    await c.put('/api-base', new Response(API));
    await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    botao.hidden = false;
    botao.textContent = sub ? 'Desativar' : 'Ativar';
    dica.textContent = sub
      ? (instalado || !promptInstalar
        ? 'Este aparelho recebe avisos de pessoa detectada e de quem chega em casa.'
        : 'Recebendo avisos. Instale o app para abrir direto pelo ícone.')
      : noIphone && !instalado
        ? 'No iPhone, adicione à Tela de Início antes de ativar.'
        : noAndroid && !instalado
          ? 'Pode ativar já. Instalar o app é opcional: dá ícone próprio e tela cheia.'
          : 'Ligue para receber aviso quando alguém aparecer nas câmeras.';
  } catch (ex) {
    botao.hidden = true;
    dica.textContent = `Não consegui preparar os avisos: ${ex.message}`;
  }
}

$('#btnPush').addEventListener('click', async () => {
  const botao = $('#btnPush');
  botao.disabled = true;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const atual = await reg.pushManager.getSubscription();
    if (atual) {
      await api('push/unsubscribe', { method: 'POST', body: { endpoint: atual.endpoint } });
      await atual.unsubscribe();
      toast('Avisos desligados neste aparelho');
    } else {
      if (await Notification.requestPermission() !== 'granted') {
        toast('Você precisa permitir as notificações.');
        return;
      }
      const { chavePublica } = await api('push/key');
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: bytesDaChave(chavePublica)
      });
      await api('push/subscribe', {
        method: 'POST',
        body: { subscription: sub.toJSON(),
          apelido: noIphone ? 'iPhone' : noAndroid ? 'Android' : (navigator.platform || 'aparelho') }
      });
      toast('Pronto: os avisos chegam neste aparelho');
    }
    await prepararAvisos();
  } catch (ex) {
    toast(`Não consegui: ${ex.message}`);
  } finally { botao.disabled = false; }
});

// Abrir pela notificação cai direto nos alertas.
window.addEventListener('hashchange', () => {
  if (location.hash === '#alertas' && state.tab !== 'alerts') showTab('alerts');
});
