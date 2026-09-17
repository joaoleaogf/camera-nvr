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
const { Go2rtc, streamName, proxyHttp, proxyUpgrade } = require('./lib/go2rtc');
const Controls = require('./lib/controls');
const Playback = require('./lib/playback');
const Thumbs = require('./lib/thumbs');
const Tunnel = require('./lib/tunnel');
const wsLib = require('./lib/ws');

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
const go2rtc = new Go2rtc(getConfig, log);
const controls = new Controls(getConfig, log);
const playback = new Playback(getConfig, log);
const thumbs = new Thumbs(getConfig, log);
const tunnel = new Tunnel(getConfig, log);

if (cfg.recordOnStart) recorder.start();
go2rtc.start();
tunnel.start();

// retencao: roda no boot e depois a cada 6h. As miniaturas vao depois, para
// encontrarem as gravacoes ja apagadas e sairem junto.
const sweep = () => storage.cleanup(getConfig(), log)
  .then(() => thumbs.prune(getConfig()))
  .catch(e => log('err', `retencao: ${e.message}`));
sweep();
setInterval(sweep, 6 * 3600 * 1000).unref();

// Suspender/hibernar o PC congela tudo: ao voltar, os sockets RTSP ja morreram
// mas o ffmpeg e o go2rtc nao percebem e ficam sem gravar. O salto do relogio
// entre dois tiques denuncia a suspensao; ai e so subir a captura de novo.
const TICK_MS = 15000;
const SUSPEND_MS = 90000;
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const gap = now - lastTick;
  lastTick = now;
  if (gap < SUSPEND_MS) return;
  log('sys', `o PC ficou ${Math.round(gap / 1000)}s parado (suspensao?); religando captura`);
  recorder.restartAll('volta da suspensao');
  go2rtc.restart();
}, TICK_MS).unref();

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
// Requisicao que chegou pelo Cloudflare Tunnel (o cloudflared conecta de localhost
// e sempre manda CF-Connecting-IP).
function viaTunnel(req) {
  return /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress || '') && !!req.headers['cf-connecting-ip'];
}
// Token curto para midia (HLS, foto): o player nativo do iPhone nem sempre manda o
// cookie. Vai no caminho (/api/t/<token>/...) para as URLs relativas dos playlists
// herdarem o token. Vale 1h e deixa de valer quando o servidor reinicia.
const MEDIA_SECRET = crypto.randomBytes(32);
const MEDIA_TTL_MS = 3600 * 1000;
function mediaToken() {
  const exp = String(Date.now() + MEDIA_TTL_MS);
  return `${exp}.${crypto.createHmac('sha256', MEDIA_SECRET).update(exp).digest('base64url')}`;
}
function mediaTokenValid(token) {
  const [exp, sig] = String(token || '').split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const want = crypto.createHmac('sha256', MEDIA_SECRET).update(exp).digest('base64url');
  return sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}
// So estas rotas GET aceitam o token de midia.
function isMediaRoute(parts) {
  return (parts[1] === 'recordings' && parts[2] && (parts[3] === 'play' || parts[3] === 'download' || parts[3] === 'thumb')) ||
    (parts[1] === 'cameras' && parts[2] && (parts[3] === 'snapshot' || parts[3] === 'hls'));
}

// CORS: o painel na Vercel (outra origem do mesmo site) chama esta API com cookie.
function applyCors(req, res) {
  const origin = req.headers.origin;
  if (!origin || !(cfg.allowedOrigins || []).includes(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Vary', 'Origin');
  return true;
}

function isAuthed(req) {
  if (req.mediaAuthed) return true;
  if (!cfg.password) return !viaTunnel(req); // sem senha: so na rede de casa
  const c = parseCookies(req);
  return c.nvr_session && sessions.has(c.nvr_session);
}

// Limite de tentativas de login por IP. Atras do Cloudflare Tunnel o IP real vem
// no header CF-Connecting-IP, que so e confiavel quando a conexao sai do proprio PC.
const LOGIN_MAX = 5, LOGIN_WINDOW_MS = 15 * 60 * 1000;
const loginFails = new Map(); // ip -> { n, until }
function clientIp(req) {
  const peer = req.socket.remoteAddress || '';
  const local = /^(::1|127\.|::ffff:127\.)/.test(peer);
  return (local && req.headers['cf-connecting-ip']) || peer;
}
function loginBlocked(ip) {
  const f = loginFails.get(ip);
  if (f && f.until < Date.now()) { loginFails.delete(ip); return false; }
  return !!f && f.n >= LOGIN_MAX;
}
function loginFailed(ip) {
  const now = Date.now(), f = loginFails.get(ip);
  if (!f || f.until < now) loginFails.set(ip, { n: 1, until: now + LOGIN_WINDOW_MS });
  else f.n++;
}
function safeEqual(a, b) {
  const h = s => crypto.createHash('sha256').update(String(s == null ? '' : s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

// Um WebSocket aberto por outro site levaria o cookie do painel junto (CSWSH):
// so aceita a mesma origem ou as liberadas em allowedOrigins (ex.: o painel na Vercel).
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const o = new URL(origin);
    return o.host === req.headers.host || (cfg.allowedOrigins || []).includes(o.origin);
  } catch (_) { return false; }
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
    // sem cache: senao o navegador continua com o painel antigo depois de atualizar
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

// ---- API --------------------------------------------------------------------
async function handleApi(req, res, parts, query) {
  const method = req.method;

  // login/logout sao acessiveis sem sessao
  if (parts[1] === 'login' && method === 'POST') {
    const ip = clientIp(req);
    if (loginBlocked(ip)) return json(res, 429, { ok: false, error: 'muitas tentativas; tente de novo em 15 min' });
    const body = await readBody(req);
    if (cfg.password && safeEqual(body.password, cfg.password)) {
      loginFails.delete(ip);
      const tok = newToken(); sessions.add(tok);
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.setHeader('Set-Cookie', `nvr_session=${tok}; HttpOnly; Path=/; Max-Age=2592000; SameSite=Lax${secure}`);
      return json(res, 200, { ok: true });
    }
    loginFailed(ip);
    log('auth', `login recusado de ${ip}`);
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
    // /api/live/:cam/:stream/arquivo  (0=HD, 1=SD). A qualidade vai no caminho
    // para que os .ts do playlist caiam na mesma sessao que o .m3u8.
    const camId = parts[2];
    const hasStream = parts[3] === '0' || parts[3] === '1';
    const stream = hasStream ? Number(parts[3]) : undefined;
    const file = (hasStream ? parts[4] : parts[3]) || 'stream.m3u8';
    if (file === 'stream.m3u8') live.ensure(camId, stream); else live.touch(camId, stream);
    const fp = live.filePath(camId, stream, file);
    if (!fp) { res.writeHead(404); return res.end('no session'); }
    // O primeiro .m3u8 so aparece depois que o ffmpeg fecha 2 segmentos: em HD
    // isso passa dos 5s. Segura a resposta ate ~20s antes de desistir.
    const tryServe = (attempt) => fs.readFile(fp, (err, data) => {
      if (err) {
        if (file.endsWith('.m3u8') && attempt < 100) return setTimeout(() => tryServe(attempt + 1), 200);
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

  if (parts[1] === 'media-token' && method === 'GET' && !req.mediaAuthed) {
    return json(res, 200, { token: mediaToken(), ttlMs: MEDIA_TTL_MS });
  }

  if (parts[1] === 'state' && method === 'GET') {
    const disk = await storage.diskUsage(cfg);
    return json(res, 200, {
      config: configLib.sanitize(cfg),
      recording: recorder.isRunning(),
      cameras: recorder.status(),
      recordings: storage.recordingsSummary(cfg),
      live: live.status(),
      go2rtc: go2rtc.status(),
      tunnel: tunnel.status(),
      disk,
      logs: logs.slice(-60)
    });
  }

  if (parts[1] === 'settings' && method === 'POST') {
    const b = await readBody(req);
    if (b.outBase != null) cfg.outBase = String(b.outBase);
    if (b.ffmpeg != null) cfg.ffmpeg = String(b.ffmpeg);
    if (b.retentionDays != null) cfg.retentionDays = Math.max(1, Number(b.retentionDays) || 7);
    if (b.minFreeGB != null) cfg.minFreeGB = Math.max(0, Number(b.minFreeGB) || 0);
    if (b.thumbCacheMB != null) cfg.thumbCacheMB = Math.max(0, Number(b.thumbCacheMB) || 0);
    if (b.segmentSeconds != null) cfg.segmentSeconds = Math.max(60, Number(b.segmentSeconds) || 3600);
    if (b.port != null) cfg.port = Number(b.port) || 8080;
    if (b.password != null) { cfg.password = String(b.password); if (!cfg.password) sessions.clear(); }
    cfg = configLib.save(cfg);
    recorder.sync();
    go2rtc.sync();
    tunnel.sync();
    return json(res, 200, { ok: true, config: configLib.sanitize(cfg) });
  }

  if (parts[1] === 'cameras' && !parts[2] && method === 'POST') {
    const b = await readBody(req);
    const cam = configLib.normalizeCamera(b);
    if (!cam) return json(res, 400, { error: 'ip obrigatorio' });
    const idx = cfg.cameras.findIndex(c => c.id === cam.id);
    // se editando e senha veio vazia, mantem a antiga
    if (idx >= 0) { if (!cam.pass) cam.pass = cfg.cameras[idx].pass; cfg.cameras[idx] = cam; }
    else cfg.cameras.push(cam);
    cfg = configLib.save(cfg);
    recorder.sync();
    go2rtc.sync();
    controls.forget(cam.id); // IP/senha/modelo podem ter mudado
    return json(res, 200, { ok: true, id: cam.id });
  }
  if (parts[1] === 'cameras' && parts[2] && method === 'DELETE') {
    cfg.cameras = cfg.cameras.filter(c => c.id !== parts[2]);
    cfg = configLib.save(cfg);
    recorder.sync();
    go2rtc.sync();
    controls.forget(parts[2]);
    return json(res, 200, { ok: true });
  }

  // controles e snapshot: /api/cameras/:id/(snapshot|controls|ptz|light|volume|reboot)
  if (parts[1] === 'cameras' && parts[2] && parts[3]) {
    const id = parts[2];
    try {
      if (parts[3] === 'snapshot' && method === 'GET') {
        if (!cfg.cameras.some(c => c.id === id)) return json(res, 404, { error: 'camera inexistente' });
        return proxyHttp(req, res, `/api/frame.jpeg?src=${encodeURIComponent(streamName(id, query.stream === '1' ? 1 : 0))}`);
      }
      // HLS ao vivo (iPhone sem MSE): /api/cameras/:id/hls/stream.m3u8?stream=0|1 e os
      // playlists/segmentos relativos que o go2rtc devolve (hls/playlist.m3u8?id=..., segment.m4s?id=...&n=...)
      if (parts[3] === 'hls' && method === 'GET') {
        if (!cfg.cameras.some(c => c.id === id)) return json(res, 404, { error: 'camera inexistente' });
        const file = parts[parts.length - 1];
        if (file === 'stream.m3u8') {
          return proxyHttp(req, res, `/api/stream.m3u8?src=${encodeURIComponent(streamName(id, query.stream === '1' ? 1 : 0))}&mp4`);
        }
        const okId = /^[A-Za-z0-9]{1,32}$/.test(String(query.id || ''));
        const okN = query.n == null || /^\d{1,9}$/.test(String(query.n));
        if (!/^(playlist\.m3u8|segment\.(ts|m4s)|init\.mp4)$/.test(file) || !okId || !okN) return json(res, 400, { error: 'pedido HLS invalido' });
        return proxyHttp(req, res, `/api/hls/${file}?id=${query.id}` + (query.n != null ? `&n=${query.n}` : ''));
      }
      if (parts[3] === 'controls' && method === 'GET') return json(res, 200, await controls.info(id));
      if (parts[3] === 'ptz' && method === 'POST') { await controls.ptz(id, await readBody(req)); return json(res, 200, { ok: true }); }
      if (parts[3] === 'light' && method === 'POST') return json(res, 200, { ok: true, light: await controls.setLight(id, await readBody(req)) });
      if (parts[3] === 'volume' && method === 'POST') return json(res, 200, { ok: true, volume: await controls.setVolume(id, (await readBody(req)).volume) });
      if (parts[3] === 'reboot' && method === 'POST') { await controls.reboot(id); return json(res, 200, { ok: true }); }
    } catch (e) {
      return json(res, e.status || 502, { error: e.message });
    }
  }

  if (parts[1] === 'sync' && parts[2] === 'start' && method === 'POST') {
    cfg.recordOnStart = true; cfg = configLib.save(cfg); recorder.start(); return json(res, 200, { ok: true, recording: true });
  }
  if (parts[1] === 'sync' && parts[2] === 'stop' && method === 'POST') {
    cfg.recordOnStart = false; cfg = configLib.save(cfg); recorder.stop(); return json(res, 200, { ok: true, recording: false });
  }

  if (parts[1] === 'cleanup' && method === 'POST') {
    const r = await storage.cleanup(cfg, log);
    await thumbs.prune(cfg);
    return json(res, 200, { ok: true, ...r });
  }

  if (parts[1] === 'recordings' && parts[2] && method === 'GET') {
    // /api/recordings/:id/thumb/:arquivo/:segundos -> um quadro JPEG para a barra
    // de tempo. Guardado em disco e imutavel: o navegador pode cachear de vez.
    if (parts[3] === 'thumb' && parts[4] && parts[5]) {
      let fp;
      try { fp = await thumbs.get(parts[2], parts[4], parts[5]); }
      catch (e) { res.writeHead(e.status || 500, { 'Retry-After': '2' }); return res.end(); }
      if (!fp) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end('sem quadro'); }
      return fs.readFile(fp, (err, data) => {
        if (err) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end('sem quadro'); }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': data.length,
          'Cache-Control': 'private, max-age=31536000, immutable' });
        res.end(data);
      });
    }
    // /api/recordings/:id/play/:arquivo/:inicio/(index.m3u8|segN.ts) -> HLS H.264.
    // O inicio vai no caminho para os .ts do playlist caírem na mesma sessao.
    if (parts[3] === 'play' && parts[4] && parts[5] && parts[6]) {
      const s = playback.ensure(parts[2], parts[4], parts[5]);
      if (!s) return json(res, 404, { error: 'gravacao inexistente' });
      const fp = playback.filePath(s, parts[6]);
      const isList = parts[6] === 'index.m3u8';
      // o primeiro playlist/segmento so aparece depois de ~4s de conversao
      const tryServe = (attempt) => fs.readFile(fp, (err, data) => {
        if (err) {
          if (attempt < 100) return setTimeout(() => tryServe(attempt + 1), 200);
          res.writeHead(404); return res.end('not ready');
        }
        res.writeHead(200, { 'Content-Type': isList ? 'application/vnd.apple.mpegurl' : 'video/mp2t', 'Cache-Control': 'no-cache' });
        res.end(data);
      });
      return tryServe(0);
    }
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
    let parts = pathname.slice(1).split('/'); // ['api', ...]
    const cors = applyCors(req, res);
    if (req.method === 'OPTIONS') {
      if (!cors) { res.writeHead(403); return res.end(); }
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, DELETE', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' });
      return res.end();
    }
    // /api/t/<token>/<rota de midia> -> autentica pelo token e segue como /api/<rota>
    if (parts[1] === 't') {
      const rest = ['api', ...parts.slice(3)];
      if (req.method !== 'GET' || !mediaTokenValid(parts[2]) || !isMediaRoute(rest)) { res.writeHead(403); return res.end('forbidden'); }
      req.mediaAuthed = true;
      parts = rest;
    }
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

// WebSocket: /api/cameras/:id/live?stream=0|1 (MSE/WebRTC do go2rtc) e
// /api/cameras/:id/talk (microfone: PCM 16 bits 8 kHz mono do navegador -> camera).
server.on('upgrade', (req, socket, head) => {
  // resposta HTTP completa: sem Content-Length o cloudflared troca a recusa por 502
  const reject = (status) => socket.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
  if (!isAuthed(req) || !originAllowed(req)) return reject('403 Forbidden');
  const parsed = url.parse(req.url, true);
  const parts = decodeURIComponent(parsed.pathname).slice(1).split('/');
  const cam = parts[0] === 'api' && parts[1] === 'cameras' && cfg.cameras.find(c => c.id === parts[2]);
  if (!cam) return reject('404 Not Found');

  if (parts[3] === 'live') {
    const stream = parsed.query.stream === '1' ? 1 : 0;
    return proxyUpgrade(req, socket, head, `/api/ws?src=${encodeURIComponent(streamName(cam.id, stream))}`);
  }
  if (parts[3] === 'talk') {
    const ws = wsLib.accept(req, socket);
    if (!ws) return;
    let talk = null, closed = false;
    controls.openTalk(cam.id).then((t) => {
      if (closed) return t.close();
      talk = t;
      log('talk', `conversa aberta ${cam.id}`);
      ws.send(JSON.stringify({ type: 'ready' }));
    }).catch((e) => {
      ws.send(JSON.stringify({ type: 'error', error: e.message }));
      ws.close();
    });
    ws.on('message', (data, binary) => { if (binary && talk) talk.send(data); });
    ws.on('close', () => {
      closed = true;
      if (talk) { talk.close(); log('talk', `conversa encerrada ${cam.id}`); }
    });
    return;
  }
  reject('404 Not Found');
});

server.listen(cfg.port, () => {
  log('http', `painel em http://localhost:${cfg.port}  (grava em ${cfg.outBase})`);
});

function shutdown() {
  log('http', 'encerrando...');
  recorder.stop(); live.stopAll(); go2rtc.stop(); controls.closeAll(); playback.stopAll(); thumbs.stopAll(); tunnel.stop();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
