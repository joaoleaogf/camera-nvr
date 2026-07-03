'use strict';
// Motor de gravacao: mantem 1 ffmpeg por camera, gravando em segmentos MKV.
// Video em copy (sem recodificar, ~0% CPU). Reinicia sozinho se a camera cair.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { rtspUrl } = require('./config');

class Recorder {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.procs = new Map();   // camId -> { proc, since, restarts, lastExit }
    this.running = false;
  }

  isRunning() { return this.running; }

  start() {
    if (this.running) return;
    this.running = true;
    this.log('rec', 'motor de gravacao iniciado');
    this.sync();
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    for (const [id, s] of this.procs) {
      try { s.proc.kill('SIGKILL'); } catch (_) {}
    }
    this.procs.clear();
    this.log('rec', 'motor de gravacao parado');
  }

  // Garante que cada camera configurada tenha (ou nao) um ffmpeg vivo.
  sync() {
    if (!this.running) return;
    const cfg = this.getConfig();
    const wanted = new Set(cfg.cameras.map(c => c.id));
    // encerra gravacoes de cameras removidas
    for (const [id, s] of this.procs) {
      if (!wanted.has(id)) { try { s.proc.kill('SIGKILL'); } catch (_) {} this.procs.delete(id); }
    }
    for (const cam of cfg.cameras) {
      if (!this.procs.has(cam.id)) this._spawn(cfg, cam);
    }
  }

  _spawn(cfg, cam) {
    const outDir = path.join(cfg.outBase, cam.id);
    try { fs.mkdirSync(outDir, { recursive: true }); } catch (_) {}
    const url = rtspUrl(cam, cam.recordStream);
    const template = path.join(outDir, '%Y-%m-%d_%H-%M-%S.mkv');
    const args = [
      '-rtsp_transport', 'tcp',
      '-use_wallclock_as_timestamps', '1',
      '-i', url,
      '-map', '0:v', '-map', '0:a?',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '64k',
      '-f', 'segment', '-segment_time', String(cfg.segmentSeconds || 3600),
      '-reset_timestamps', '1', '-strftime', '1',
      template
    ];
    const proc = spawn(cfg.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });
    const prev = this.procs.get(cam.id);
    const restarts = prev ? prev.restarts : 0;
    this.procs.set(cam.id, { proc, since: Date.now(), restarts, lastExit: null });
    this.log('rec', `gravando ${cam.id} (${cam.ip}) pid=${proc.pid}`);

    proc.on('exit', (code) => {
      const cur = this.procs.get(cam.id);
      if (!cur || cur.proc !== proc) return; // substituido, ignora
      cur.lastExit = { code, at: Date.now() };
      this.procs.delete(cam.id);
      if (this.running) {
        this.log('rec', `${cam.id} caiu (code=${code}); reiniciando em 5s`);
        setTimeout(() => {
          if (!this.running) return;
          const c2 = this.getConfig().cameras.find(x => x.id === cam.id);
          if (c2) { this._spawn(this.getConfig(), c2); const s = this.procs.get(cam.id); if (s) s.restarts = restarts + 1; }
        }, 5000);
      }
    });
    proc.on('error', (err) => this.log('rec', `erro ffmpeg ${cam.id}: ${err.message}`));
  }

  status() {
    const out = {};
    for (const [id, s] of this.procs) {
      out[id] = { recording: true, pid: s.proc.pid, since: s.since, restarts: s.restarts };
    }
    return out;
  }
}

module.exports = Recorder;
