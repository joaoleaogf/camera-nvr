'use strict';
// Carrega/salva a configuracao do NVR (nvr.config.json).
// Contem SENHAS das cameras -> nao versionar (esta no .gitignore).
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = process.env.NVR_CONFIG ||
  path.join(__dirname, '..', 'nvr.config.json');

const DEFAULTS = {
  outBase: 'C:\\CameraGravacoes',
  ffmpeg: 'C:\\CameraGravacoes\\bin\\ffmpeg.exe',
  ffprobe: 'C:\\CameraGravacoes\\bin\\ffprobe.exe',
  retentionDays: 7,
  segmentSeconds: 3600,
  port: 8080,
  password: '',          // vazio = sem login
  recordOnStart: true,   // comecar a gravar assim que o servidor sobe
  cameras: []            // { id, name, ip, user, pass, recordStream, liveStream }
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
    user: c.user || '',
    pass: c.pass || '',
    recordStream: c.recordStream != null ? Number(c.recordStream) : 1,
    liveStream: c.liveStream != null ? Number(c.liveStream) : 1
  };
}

// Monta a URL RTSP no formato das cameras Xiongmai/XMeye.
function rtspUrl(cam, stream) {
  const u = encodeURIComponent(cam.user);
  const p = encodeURIComponent(cam.pass);
  const s = stream != null ? stream : cam.recordStream;
  return `rtsp://${u}:${p}@${cam.ip}:554/user=${cam.user}` +
    `_password=${cam.pass}_channel=1_stream=${s}.sdp?real_stream`;
}

// Versao sem senhas, segura para enviar ao navegador.
function sanitize(cfg) {
  const out = JSON.parse(JSON.stringify(cfg));
  out.password = cfg.password ? true : false;
  out.cameras = out.cameras.map(c => ({
    id: c.id, name: c.name, ip: c.ip, user: c.user,
    hasPass: !!c.pass, recordStream: c.recordStream, liveStream: c.liveStream
  }));
  return out;
}

module.exports = { load, save, slug, normalizeCamera, rtspUrl, sanitize, CONFIG_PATH, DEFAULTS };
