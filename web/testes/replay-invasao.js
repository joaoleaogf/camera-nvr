'use strict';
// Roda o "pulou a grade" sobre gravacoes de verdade, no mesmo ritmo do modo
// seguir (2 quadros/s), com o mesmo modelo e as mesmas contas do gravador.
// Serve para duas coisas: contar falso positivo em horas de rua normal (o
// esperado e zero) e, quando alguem simular um pulo, conferir que ele aparece.
//
//   node testes/replay-invasao.js --cam cam1_239 [--zonas zonas.json] [--fotos pasta] arquivo.mkv ...
//
// --zonas: JSON { "<camId>": [zonas] } para testar zonas antes de salvar;
// sem ele, valem as zonas da camera no nvr.config.json.
// Nao mexe no gravador nem no config: so le.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const Yolo = require('../lib/yolo');
const { Rastreador, ativo, faixa } = require('../lib/invasao');

const args = process.argv.slice(2);
const opt = (nome) => { const i = args.indexOf(nome); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
const camId = opt('--cam');
const arqZonas = opt('--zonas');
const pastaFotos = opt('--fotos');
const FPS = Number(opt('--fps') || 2);
const arquivos = args;
if (!camId || !arquivos.length) { console.error('uso: node testes/replay-invasao.js --cam <id> [--zonas z.json] [--fotos pasta] arquivo.mkv ...'); process.exit(2); }

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'nvr.config.json'), 'utf8'));
const cam = cfg.cameras.find(c => c.id === camId);
const zonas = arqZonas ? JSON.parse(fs.readFileSync(arqZonas, 'utf8'))[camId] : (cam && cam.zones);
if (!ativo(zonas)) { console.error(`${camId}: sem zonas rua + quintal`); process.exit(2); }
const yolo = new Yolo(() => cfg, () => {});
if (pastaFotos) fs.mkdirSync(pastaFotos, { recursive: true });

const SOI = Buffer.from([0xff, 0xd8]), EOI = Buffer.from([0xff, 0xd9]);
// Os JPEGs do ffmpeg, um a um, sem acumular o arquivo inteiro na memoria.
async function* quadros(arquivo) {
  const proc = spawn(cfg.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', arquivo, '-an',
    '-vf', `fps=${FPS},scale=640:-2`, '-q:v', '5', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'],
  { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let buf = Buffer.alloc(0);
  for await (const d of proc.stdout) {
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    for (;;) {
      const ini = buf.indexOf(SOI); if (ini < 0) { buf = Buffer.alloc(0); break; }
      const fim = buf.indexOf(EOI, ini + 2); if (fim < 0) { buf = buf.subarray(ini); break; }
      yield Buffer.from(buf.subarray(ini, fim + 2));
      buf = buf.subarray(fim + 2);
    }
  }
}

// AAAA-MM-DD_HH-MM-SS.mkv -> instante do primeiro quadro
function inicioDo(arquivo) {
  const m = /(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)-(\d\d)/.exec(path.basename(arquivo));
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0;
}
const hora = (t) => new Date(t).toLocaleTimeString('pt-BR');

(async () => {
  const total = { quadros: 0, comGente: 0, fora: 0, trilhas: 0, pulos: 0, ms: 0 };
  for (const arquivo of arquivos) {
    const r = new Rastreador();
    const t0 = inicioDo(arquivo);
    const recentes = [];
    let i = 0, comGente = 0, fora = 0, ms = 0, pulos = 0;
    const ids = new Set();
    for await (const jpeg of quadros(arquivo)) {
      const t = t0 + Math.round(i * 1000 / FPS); i++;
      const a = Date.now();
      const pessoas = (await yolo.detectar(jpeg, ['pessoa'])).map(o => ({ score: o.score, box: o.box }));
      ms += Date.now() - a;
      if (pessoas.length) comGente++;
      if (pessoas.some(p => ['rua', 'passagem'].includes(faixa(p.box.x + p.box.w / 2, p.box.y + p.box.h, zonas).tipo))) fora++;
      recentes.push({ t, jpeg }); if (recentes.length > 16) recentes.shift();
      for (const pulo of r.atualizar(pessoas, t, zonas)) {
        pulos++;
        console.log(`  PULO[${pulo.tipo}${pulo.subida ? " " + pulo.subida : ""}] ${hora(pulo.deRua.t)} -> ${hora(pulo.noQuintal.t)} (${pulo.segundos} s) ` +
          `de (${pulo.deRua.x.toFixed(2)},${pulo.deRua.y.toFixed(2)}) a (${pulo.noQuintal.x.toFixed(2)},${pulo.noQuintal.y.toFixed(2)}), ` +
          `${pulo.noMuro.length} quadro(s) na mureta`);
        if (pastaFotos) for (const p of [pulo.deRua, ...pulo.noMuro, pulo.noQuintal]) {
          const q = recentes.find(x => x.t === p.t);
          if (q) fs.writeFileSync(path.join(pastaFotos, `${camId}_${new Date(p.t).toISOString().replace(/[:.]/g, '-')}_${p.faixa || 'mureta'}.jpg`), q.jpeg);
        }
      }
      for (const tr of r.trilhas) ids.add(tr.id);
    }
    const linha = { arquivo: path.basename(arquivo), quadros: i, comGente, fora, trilhas: ids.size, pulos, msPorQuadro: i ? Math.round(ms / i) : 0 };
    console.log(JSON.stringify(linha));
    total.quadros += i; total.comGente += comGente; total.fora += fora; total.trilhas += ids.size; total.pulos += pulos; total.ms += ms;
  }
  console.log('TOTAL ' + JSON.stringify({ ...total, ms: undefined, msPorQuadro: total.quadros ? Math.round(total.ms / total.quadros) : 0,
    horas: +(total.quadros / FPS / 3600).toFixed(2) }));
})().catch(e => { console.error(e); process.exit(1); });
