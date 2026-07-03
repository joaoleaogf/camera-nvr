'use strict';
// ============================================================================
//  camera-nvr / painel web  -  servidor HTTP nativo (Node, zero dependencias).
//  Controla gravacao 24/7, retencao, pasta destino, ao vivo e start/stop sync.
//  RODA NO WINDOWS (o WSL nao alcança a LAN das cameras).
// ============================================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const url = require('url');

const configLib = require('./lib/config');
const Recorder = require('./lib/recorder');
const LiveManager = require('./lib/live');
const storage = require('./lib/storage');

const PUBLIC = path.join(__dirname, 'public');
const LOG_MAX = 300;
const logs = [];
function log(tag, msg) {
  const line = { t: Date.now(), tag, msg };
  logs.push(line); if (logs.length > LOG_MAX) logs.shift();
  console.log(`[${tag}] ${msg}`);
}

let cfg = configLib.load();
const getConfig = () => cfg;
const recorder = new Recorder(getConfig, log);
const live = new LiveManager(getConfig, log);

if (cfg.recordOnStart) recorder.start();

// retencao: roda no boot e depois a cada 6h
storage.cleanup(cfg, log);
setInterval(() => storage.cleanup(getConfig(), log), 6 * 3600 * 1000).unref();

// ---- auth (opcional) --------------------------------------------------------
const sessions = new Set();
function newToken() { return crypto.randomBytes(24).toString('hex'); }
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  });
  return out;
}
function isAuthed(req) {
  if (!cfg.password) return true;
  const c = parseCookies(req);
  return c.nvr_session && sessions.has(c.nvr_session);
}

// ---- helpers HTTP -----------------------------------------------------------
function json(res, code, obj) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': b.length });
  res.end(b);
}
function readBody(req) {
  return new Promise((resolve) => {
    let d = ''; let tooBig = false;
    req.on('data', c => { d += c; if (d.length > 1e6) { tooBig = true; req.destroy(); } });
    req.on('end', () => { if (tooBig) return resolve({}); try { resolve(d ? JSON.parse(d) : {}); } catch (_) { resolve({}); } });
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.map': 'application/json' };
function serveStatic(res, file) {
  const ext = path.extname(file).toLowerCase();
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

// ---- API --------------------------------------------------------------------
async function handleApi(req, res, parts, query) {
  const method = req.method;

  // login/logout sao acessiveis sem sessao
  if (parts[1] === 'login' && method === 'POST') {
    const body = await readBody(req);
    if (cfg.password && body.password === cfg.password) {
      const tok = newToken(); sessions.add(tok);
      res.setHeader('Set-Cookie', `nvr_session=${tok}; HttpOnly; Path=/; Max-Age=2592000; SameSite=Lax`);
      return json(res, 200, { ok: true });
    }
    return json(res, 401, { ok: false, error: 'senha incorreta' });
  }
  if (parts[1] === 'logout' && method === 'POST') {
    const c = parseCookies(req); if (c.nvr_session) sessions.delete(c.nvr_session);
    res.setHeader('Set-Cookie', 'nvr_session=; HttpOnly; Path=/; Max-Age=0');
    return json(res, 200, { ok: true });
  }
  if (parts[1] === 'needs-auth') return json(res, 200, { needsAuth: !!cfg.password, authed: isAuthed(req) });

  // ---- HLS ao vivo: liberado se autenticado (video tags nao mandam header) --
  if (parts[1] === 'live' && parts[2]) {
    if (!isAuthed(req)) { res.writeHead(403); return res.end('forbidden'); }
    const camId = parts[2];
    const file = parts[3] || 'stream.m3u8';
    if (file === 'stream.m3u8') live.ensure(camId); else live.touch(camId);
    const fp = live.filePath(camId, file);
    if (!fp) { res.writeHead(404); return res.end('no session'); }
    // .m3u8 pode ainda nao existir nos primeiros ~1s; faz um retry curto
    const tryServe = (attempt) => fs.readFile(fp, (err, data) => {
      if (err) {
        if (file.endsWith('.m3u8') && attempt < 25) return setTimeout(() => tryServe(attempt + 1), 200);
        res.writeHead(404); return res.end('not ready');
      }
      const type = file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      res.end(data);
    });
    return tryServe(0);
  }

  // dai pra frente exige auth
  if (!isAuthed(req)) return json(res, 401, { error: 'nao autenticado' });

  if (parts[1] === 'state' && method === 'GET') {
    const disk = await storage.diskUsage(cfg);
    return json(res, 200, {
      config: configLib.sanitize(cfg),
      recording: recorder.isRunning(),
      cameras: recorder.status(),
      recordings: storage.recordingsSummary(cfg),
      disk,
      logs: logs.slice(-60)
    });
  }

  if (parts[1] === 'settings' && method === 'POST') {
    const b = await readBody(req);
    if (b.outBase != null) cfg.outBase = String(b.outBase);
    if (b.ffmpeg != null) cfg.ffmpeg = String(b.ffmpeg);
    if (b.retentionDays != null) cfg.retentionDays = Math.max(1, Number(b.retentionDays) || 7);
    if (b.segmentSeconds != null) cfg.segmentSeconds = Math.max(60, Number(b.segmentSeconds) || 3600);
    if (b.port != null) cfg.port = Number(b.port) || 8080;
    if (b.password != null) { cfg.password = String(b.password); if (!cfg.password) sessions.clear(); }
    cfg = configLib.save(cfg);
    recorder.sync();
    return json(res, 200, { ok: true, config: configLib.sanitize(cfg) });
  }

  if (parts[1] === 'cameras' && method === 'POST') {
    const b = await readBody(req);
    const cam = configLib.normalizeCamera(b);
    if (!cam) return json(res, 400, { error: 'ip obrigatorio' });
    const idx = cfg.cameras.findIndex(c => c.id === cam.id);
    // se editando e senha veio vazia, mantem a antiga
    if (idx >= 0) { if (!cam.pass) cam.pass = cfg.cameras[idx].pass; cfg.cameras[idx] = cam; }
    else cfg.cameras.push(cam);
    cfg = configLib.save(cfg);
    recorder.sync();
    return json(res, 200, { ok: true, id: cam.id });
  }
  if (parts[1] === 'cameras' && parts[2] && method === 'DELETE') {
    cfg.cameras = cfg.cameras.filter(c => c.id !== parts[2]);
    cfg = configLib.save(cfg);
    recorder.sync();
    return json(res, 200, { ok: true });
  }

  if (parts[1] === 'sync' && parts[2] === 'start' && method === 'POST') {
    cfg.recordOnStart = true; cfg = configLib.save(cfg); recorder.start(); return json(res, 200, { ok: true, recording: true });
  }
  if (parts[1] === 'sync' && parts[2] === 'stop' && method === 'POST') {
    cfg.recordOnStart = false; cfg = configLib.save(cfg); recorder.stop(); return json(res, 200, { ok: true, recording: false });
  }

  if (parts[1] === 'cleanup' && method === 'POST') {
    const r = storage.cleanup(cfg, log); return json(res, 200, { ok: true, ...r });
  }

  if (parts[1] === 'recordings' && parts[2] && method === 'GET') {
    if (parts[3] === 'download') {
      const file = path.basename(query.file || '');
      const cam = cfg.cameras.find(c => c.id === parts[2]);
      if (!cam || !file) { res.writeHead(404); return res.end('nope'); }
      const fp = path.join(cfg.outBase, cam.id, file);
      return fs.stat(fp, (err, st) => {
        if (err) { res.writeHead(404); return res.end('nope'); }
        res.writeHead(200, { 'Content-Type': 'video/x-matroska', 'Content-Length': st.size,
          'Content-Disposition': `attachment; filename="${file}"` });
        fs.createReadStream(fp).pipe(res);
      });
    }
    return json(res, 200, { items: storage.listRecordings(cfg, parts[2], 200) || [] });
  }

  return json(res, 404, { error: 'rota inexistente' });
}

// ---- servidor ---------------------------------------------------------------
const server = http.createServer((req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = decodeURIComponent(parsed.pathname);
  if (pathname.startsWith('/api/')) {
    const parts = pathname.slice(1).split('/'); // ['api', ...]
    handleApi(req, res, parts, parsed.query).catch(e => { log('err', e.message); json(res, 500, { error: e.message }); });
    return;
  }
  // estaticos
  let file = pathname === '/' ? '/index.html' : pathname;
  const safe = path.normalize(file).replace(/^(\.\.[\/\\])+/, '');
  const full = path.join(PUBLIC, safe);
  if (!full.startsWith(PUBLIC)) { res.writeHead(403); return res.end('forbidden'); }
  serveStatic(res, full);
});

server.listen(cfg.port, () => {
  log('http', `painel em http://localhost:${cfg.port}  (grava em ${cfg.outBase})`);
});

function shutdown() { log('http', 'encerrando...'); recorder.stop(); live.stopAll(); process.exit(0); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
