'use strict';
// Retencao (apaga gravacoes antigas), uso de disco e listagem de arquivos.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

// Apaga .mkv mais antigos que retentionDays em cada pasta de camera.
function cleanup(cfg, log) {
  const days = Number(cfg.retentionDays) || 7;
  const cutoff = Date.now() - days * 86400000;
  let removed = 0, freed = 0;
  for (const cam of cfg.cameras) {
    const dir = path.join(cfg.outBase, cam.id);
    let files = [];
    try { files = fs.readdirSync(dir); } catch (_) { continue; }
    for (const f of files) {
      if (!f.toLowerCase().endsWith('.mkv')) continue;
      const fp = path.join(dir, f);
      try {
        const st = fs.statSync(fp);
        if (st.mtimeMs < cutoff) { freed += st.size; fs.unlinkSync(fp); removed++; }
      } catch (_) {}
    }
  }
  if (removed && log) log('cleanup', `removidos ${removed} arquivos, liberados ${(freed/1e9).toFixed(1)} GB`);
  return { removed, freed };
}

// Uso de disco do volume que contem outBase (via PowerShell/WMIC no Windows).
function diskUsage(cfg) {
  return new Promise((resolve) => {
    const drive = (path.parse(cfg.outBase).root || 'C:\\').replace(/\\$/, '');
    const ps = `$d=Get-PSDrive -Name '${drive[0]}'; ` +
      `[pscustomobject]@{free=$d.Free;used=$d.Used} | ConvertTo-Json -Compress`;
    execFile('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null);
        try {
          const o = JSON.parse(stdout);
          const free = Number(o.free), used = Number(o.used);
          resolve({ drive, free, used, total: free + used });
        } catch (_) { resolve(null); }
      });
  });
}

// Resumo por camera: nro de arquivos, tamanho total, arquivo mais recente.
function recordingsSummary(cfg) {
  const out = {};
  for (const cam of cfg.cameras) {
    const dir = path.join(cfg.outBase, cam.id);
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.mkv')); } catch (_) {}
    let size = 0, latest = 0;
    for (const f of files) {
      try { const st = fs.statSync(path.join(dir, f)); size += st.size; if (st.mtimeMs > latest) latest = st.mtimeMs; }
      catch (_) {}
    }
    out[cam.id] = { count: files.length, bytes: size, latest };
  }
  return out;
}

// Lista arquivos de uma camera (mais recentes primeiro).
function listRecordings(cfg, camId, limit) {
  const cam = cfg.cameras.find(c => c.id === camId);
  if (!cam) return null;
  const dir = path.join(cfg.outBase, cam.id);
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.mkv')); } catch (_) { return []; }
  const items = files.map(f => {
    let st; try { st = fs.statSync(path.join(dir, f)); } catch (_) { return null; }
    return { name: f, bytes: st.size, mtime: st.mtimeMs };
  }).filter(Boolean).sort((a, b) => b.mtime - a.mtime);
  return limit ? items.slice(0, limit) : items;
}

module.exports = { cleanup, diskUsage, recordingsSummary, listRecordings };
