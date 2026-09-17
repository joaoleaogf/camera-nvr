'use strict';
// Carrega/salva a configuracao do NVR (nvr.config.json).
// Contem SENHAS das cameras -> nao versionar (esta no .gitignore).
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = (() => {
  if (process.env.NVR_CONFIG) return process.env.NVR_CONFIG;
  const windowsConfig = path.join('C:\\', 'CameraGravacoes', 'nvr.config.json');
  if (fs.existsSync(windowsConfig)) return windowsConfig;
  return path.join(__dirname, '..', 'nvr.config.json');
})();

const DEFAULTS = {
  outBase: 'C:\\CameraGravacoes',
  ffmpeg: 'C:\\CameraGravacoes\\bin\\ffmpeg.exe',
  ffprobe: 'C:\\CameraGravacoes\\bin\\ffprobe.exe',
  go2rtc: 'C:\\CameraGravacoes\\bin\\go2rtc.exe',
  liveHardware: 'cuda',  // aceleracao do H.264 ao vivo no go2rtc ('' = CPU)
  cloudflared: 'C:\\CameraGravacoes\\bin\\cloudflared.exe',
  tunnelConfig: 'C:\\CameraGravacoes\\cloudflared\\config.yml', // tunel so sobe se existir
  allowedOrigins: [],    // origens extras aceitas em WebSocket (ex.: o painel na Vercel)
  retentionDays: 7,
  minFreeGB: 15,         // abaixo disto a retencao apaga as gravacoes mais antigas
  thumbCacheMB: 512,     // teto do cache de miniaturas das gravacoes
  segmentSeconds: 3600,
  port: 8080,
  password: '',          // vazio = sem login
  recordOnStart: true,   // comecar a gravar assim que o servidor sobe
  cameras: []            // { id, name, ip, model, user, pass, recordStream, liveStream,
                         //   invertPan, invertTilt }
};

function load() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[config] erro ao ler:', e.message);
  }
  const cfg = Object.assign({}, DEFAULTS, raw);
  cfg.cameras = (raw.cameras || []).map(normalizeCamera).filter(Boolean);
  return cfg;
}

function save(cfg) {
  const clean = Object.assign({}, DEFAULTS, cfg);
  clean.cameras = (cfg.cameras || []).map(normalizeCamera).filter(Boolean);
  const tmp = CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 2));
  fs.renameSync(tmp, CONFIG_PATH);
  return clean;
}

function slug(s) {
  return String(s || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'cam';
}

function normalizeCamera(c) {
  if (!c || !c.ip) return null;
  return {
    id: c.id || slug(c.name || c.ip),
    name: c.name || c.ip,
    ip: String(c.ip).trim(),
    model: MODELS[c.model] ? c.model : 'xiongmai',
    user: c.user || '',
    pass: c.pass || '',
    recordStream: c.recordStream != null ? Number(c.recordStream) : 1,
    liveStream: c.liveStream != null ? Number(c.liveStream) : 1,
    // Sentido do D-pad. O padrao vem do modelo; da para corrigir camera a camera
    // (montagem de cabeca para baixo, imagem espelhada, firmware trocado...).
    invertPan: c.invertPan != null ? !!c.invertPan : ptzInvertOf(c).pan,
    invertTilt: c.invertTilt != null ? !!c.invertTilt : ptzInvertOf(c).tilt
  };
}

// Sentido padrao do modelo (MODELS fica abaixo; so e lido em tempo de execucao).
function ptzInvertOf(c) {
  const m = MODELS[c && c.model] || MODELS.xiongmai;
  return m.ptzInvert || { pan: false, tilt: false };
}

// Sem isto o ffmpeg fica pendurado para sempre quando a conexao RTSP morre sem
// FIN (PC suspenso, Wi-Fi da camera caindo): o socket nunca da erro e nada e
// gravado. Com o timeout ele sai com erro e o supervisor sobe outro.
const RTSP_TIMEOUT = ['-timeout', '20000000']; // 20 s de I/O parado

// Expressao do bsf setts: se o timestamp veio vazio, herda o do pacote seguinte (-1).
const fillTs = (ts, prevOut) =>
  `if(eq(${ts}\\,NOPTS)\\,if(eq(NEXT_PTS\\,NOPTS)\\,${prevOut}+1\\,NEXT_PTS-1)\\,${ts})`;

// Cada modelo sabe montar sua URL RTSP e quais opcoes extras o ffmpeg precisa.
// stream: 0 = HD (principal), 1 = SD (sub).
const MODELS = {
  // Xiongmai/XMeye/iCSee
  xiongmai: {
    input: ['-rtsp_transport', 'tcp', ...RTSP_TIMEOUT],
    recordVideo: [],
    // O D-pad destas cameras responde ao contrario (cima desce, esquerda vai para
    // a direita): o painel manda o comando oposto.
    ptzInvert: { pan: true, tilt: true },
    url: (cam, s, u, p) => `rtsp://${u}:${p}@${cam.ip}:554/user=${cam.user}` +
      `_password=${cam.pass}_channel=1_stream=${s}.sdp?real_stream`
  },
  // Yoosee: usuario admin + senha do "NVR" definida no app. So aceita RTSP via UDP.
  yoosee: {
    input: ['-rtsp_transport', 'udp', '-buffer_size', '4194304', ...RTSP_TIMEOUT],
    ptzInvert: { pan: false, tilt: false },
    // Em UDP o pacote do quadro-chave chega sem timestamp e o muxer MKV aborta
    // ("Can't write packet with unknown timestamp"). Descartar perderia o
    // quadro-chave, entao o timestamp e preenchido a partir do pacote seguinte.
    recordVideo: ['-bsf:v',
      `setts=pts=${fillTs('PTS', 'PREV_OUTPTS')}:dts=if(eq(DTS\\,NOPTS)\\,${fillTs('PTS', 'PREV_OUTDTS')}\\,DTS)`],
    url: (cam, s, u, p) => `rtsp://${u}:${p}@${cam.ip}:554/onvif${s === 0 ? 1 : 2}`
  }
};
const modelOf = cam => MODELS[cam.model] || MODELS.xiongmai;

function rtspUrl(cam, stream) {
  const s = Number(stream != null ? stream : cam.recordStream);
  return modelOf(cam).url(cam, s, encodeURIComponent(cam.user), encodeURIComponent(cam.pass));
}

// Opcoes de entrada (antes do -i) e de copia do video na gravacao.
function rtspInputArgs(cam) { return modelOf(cam).input.slice(); }
function recordVideoArgs(cam) { return modelOf(cam).recordVideo.slice(); }

// Versao sem senhas, segura para enviar ao navegador.
function sanitize(cfg) {
  const out = JSON.parse(JSON.stringify(cfg));
  out.password = cfg.password ? true : false;
  out.cameras = out.cameras.map(c => ({
    id: c.id, name: c.name, ip: c.ip, model: c.model, user: c.user,
    hasPass: !!c.pass, recordStream: c.recordStream, liveStream: c.liveStream,
    invertPan: c.invertPan, invertTilt: c.invertTilt
  }));
  return out;
}

module.exports = { load, save, slug, normalizeCamera, rtspUrl, rtspInputArgs, recordVideoArgs, sanitize, CONFIG_PATH, DEFAULTS };
