'use strict';
// Grava zonas prontas no nvr.config.json, com o NVR PARADO. Serve para zonas
// desenhadas fora do painel (calibradas numa foto, testadas com
// testes/replay-invasao.js) sem redesenhar ponto por ponto no editor.
//
//   node ferramentas/aplicar-zonas.js ferramentas/zonas-portao.json            junta as novas as que ja existem
//   node ferramentas/aplicar-zonas.js ferramentas/zonas-portao.json --substituir   so as do arquivo
//
// Com o servidor rodando, ele guarda o config dele na memoria e regravaria por
// cima na proxima mudanca (a presenca aprendendo um MAC, por exemplo): por isso
// o script se recusa a rodar se a porta do painel responder. Antes de gravar,
// copia o config para nvr.config.json.bak-zonas.
const fs = require('fs');
const net = require('net');
const configLib = require('../lib/config');

const [arquivo, ...resto] = process.argv.slice(2);
if (!arquivo) { console.error('uso: node ferramentas/aplicar-zonas.js zonas.json [--substituir]'); process.exit(2); }
const substituir = resto.includes('--substituir');

const cfg = configLib.load();
const porta = Number(cfg.port) || 8080;
const sock = net.connect({ host: '127.0.0.1', port: porta });
sock.setTimeout(1500);
sock.on('connect', () => {
  console.error(`O NVR esta rodando (porta ${porta}). Pare antes:  Stop-ScheduledTask -TaskName CameraNVR  (PowerShell como Administrador)`);
  sock.destroy(); process.exit(1);
});
const aplicar = () => {
  sock.destroy();
  const novas = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  fs.copyFileSync(configLib.CONFIG_PATH, configLib.CONFIG_PATH + '.bak-zonas');
  for (const cam of cfg.cameras) {
    if (!novas[cam.id]) continue;
    const ficam = substituir ? [] : (cam.zones || []).filter(z => !novas[cam.id].some(n => n.id === z.id));
    cam.zones = configLib.normalizeZones([...ficam, ...novas[cam.id]]);
    console.log(`${cam.id} (${cam.name}): ${cam.zones.map(z => `${z.name} [${z.tipo}]`).join(', ')}`);
  }
  configLib.save(cfg);
  console.log(`gravado em ${configLib.CONFIG_PATH} (copia do anterior em .bak-zonas)`);
};
sock.on('error', aplicar);
sock.on('timeout', aplicar);
