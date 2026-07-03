'use strict';
// Ao vivo sob demanda: transcodifica o sub-stream (H.265) -> H.264 HLS.
// So gasta CPU enquanto alguem esta assistindo; para sozinho apos IDLE_MS.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { rtspUrl } = require('./config');

const IDLE_MS = 15000; // para o ffmpeg se ninguem pedir segmentos por 15s

class LiveManager {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.sessions = new Map(); // camId -> { proc, dir, lastAccess, ready }
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-live-'));
    this._sweep = setInterval(() => this._reap(), 5000);
    if (this._sweep.unref) this._sweep.unref();
  }

  // Garante uma sessao ativa e devolve o diretorio HLS dela.
  ensure(camId) {
    let s = this.sessions.get(camId);
    if (s) { s.lastAccess = Date.now(); return s; }
    const cfg = this.getConfig();
    const cam = cfg.cameras.find(c => c.id === camId);
    if (!cam) return null;
    const dir = path.join(this.root, camId);
    fs.mkdirSync(dir, { recursive: true });
    const url = rtspUrl(cam, cam.liveStream);
    const args = [
      '-rtsp_transport', 'tcp',
      '-fflags', 'nobuffer', '-flags', 'low_delay',
      '-i', url,
      '-an',
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency',
      '-g', '30', '-sc_threshold', '0', '-pix_fmt', 'yuv420p',
      '-f', 'hls', '-hls_time', '1', '-hls_list_size', '4',
      '-hls_flags', 'delete_segments+omit_endlist+independent_segments',
      '-hls_segment_type', 'mpegts',
      '-hls_segment_filename', path.join(dir, 'seg%d.ts'),
      path.join(dir, 'stream.m3u8')
    ];
    const proc = spawn(cfg.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });
    s = { proc, dir, lastAccess: Date.now() };
    this.sessions.set(camId, s);
    this.log('live', `ao vivo iniciado ${camId} pid=${proc.pid}`);
    proc.on('exit', () => {
      const cur = this.sessions.get(camId);
      if (cur && cur.proc === proc) this.sessions.delete(camId);
    });
    proc.on('error', (e) => this.log('live', `erro ao vivo ${camId}: ${e.message}`));
    return s;
  }

  touch(camId) {
    const s = this.sessions.get(camId);
    if (s) s.lastAccess = Date.now();
  }

  filePath(camId, file) {
    const s = this.sessions.get(camId);
    if (!s) return null;
    // impede path traversal
    const safe = path.basename(file);
    return path.join(s.dir, safe);
  }

  _reap() {
    const now = Date.now();
    for (const [id, s] of this.sessions) {
      if (now - s.lastAccess > IDLE_MS) {
        try { s.proc.kill('SIGKILL'); } catch (_) {}
        this.sessions.delete(id);
        try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch (_) {}
        this.log('live', `ao vivo encerrado (ocioso) ${id}`);
      }
    }
  }

  stopAll() {
    for (const [id, s] of this.sessions) { try { s.proc.kill('SIGKILL'); } catch (_) {} }
    this.sessions.clear();
    try { fs.rmSync(this.root, { recursive: true, force: true }); } catch (_) {}
  }
}

module.exports = LiveManager;
