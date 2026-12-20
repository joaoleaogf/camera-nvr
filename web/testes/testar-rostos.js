'use strict';
// Testa a memoria de rostos (agrupar, dar nome, reconhecer, esquecer) com
// vetores sinteticos, e o alinhamento -- sem camera. Se os modelos estiverem
// em bin\, roda tambem o YuNet numa foto de alerta de verdade.
//
//   node testes/testar-rostos.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Rostos = require('../lib/rostos');
const { semelhanca, cosseno } = Rostos;

let n = 0;
const confere = async (nome, fn) => { await fn(); n++; console.log('ok  ' + nome); };
const cfgReal = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'nvr.config.json'), 'utf8'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-rostos-'));
const cfg = { outBase: dir, ffmpeg: cfgReal.ffmpeg, yoloModel: cfgReal.yoloModel };

// vetor unitario aleatorio, e um "parente" dele com cosseno ~c
let semente = 7;
const aleat = () => { semente = (semente * 16807) % 2147483647; return semente / 2147483647 - 0.5; };
const unit = (v) => { const s = Math.sqrt(v.reduce((a, x) => a + x * x, 0)); return Float32Array.from(v, x => x / s); };
const novo = () => unit(Array.from({ length: 128 }, aleat));
const perto = (v, c) => { const r = novo(); return unit(Array.from(v, (x, i) => c * x + Math.sqrt(1 - c * c) * r[i])); };
const rosto = (v, q = 0.6) => ({ v, q, box: { w: 90 }, alinhado: Buffer.alloc(112 * 112 * 3, 128) });

(async () => {
  await confere('semelhanca recupera escala, rotacao e translacao', () => {
    const [A, B, TX, TY] = [1.7 * Math.cos(0.3), 1.7 * Math.sin(0.3), 12, -5];
    const de = [[10, 20], [40, 22], [25, 40], [12, 60], [38, 61]];
    const para = de.map(([x, y]) => [A * x - B * y + TX, B * x + A * y + TY]);
    const [a, b, tx, ty] = semelhanca(de, para);
    for (const [x, y] of [[a, A], [b, B], [tx, TX], [ty, TY]]) assert.ok(Math.abs(x - y) < 1e-6);
  });

  const r = new Rostos(() => cfg, () => {});
  const maria = novo(), joao = novo();
  const d0 = new Date(Date.now() - 5 * 86400e3); d0.setHours(9, 0, 0, 0);
  const t0 = d0.getTime();   // relativo a hoje: a limpeza usa o relogio de verdade

  await confere('mesmo rosto de novo cai no mesmo grupo; outro rosto abre outro', async () => {
    const a = await r.registrar(rosto(maria), t0, 'cam1');
    const b = await r.registrar(rosto(perto(maria, 0.75)), t0 + 60e3, 'cam1');
    const c = await r.registrar(rosto(joao), t0 + 120e3, 'cam2');
    assert.ok(a.grupo && a.grupo === b.grupo);
    assert.notStrictEqual(c.grupo, a.grupo);
    assert.strictEqual(cosseno(maria, joao) < 0.3, true);
  });

  await confere('visitas: mais de 15 min de intervalo e outra visita; dia novo conta', async () => {
    await r.registrar(rosto(perto(maria, 0.8)), t0 + 3 * 3600e3, 'cam1');
    await r.registrar(rosto(perto(maria, 0.8)), t0 + 86400e3, 'cam2');
    const g = r.resumo().grupos.find(x => x.visitas === 3);
    assert.ok(g, JSON.stringify(r.resumo().grupos.map(x => [x.visitas, x.vezes])));
    assert.strictEqual(g.dias, 2);
    assert.strictEqual(g.frequente, true);
    assert.deepStrictEqual(g.cameras.sort(), ['cam1', 'cam2']);
    assert.ok(g.fotos.length >= 1 && fs.existsSync(r.fotoPath(g.fotos[0])));
  });

  await confere('dar nome: o grupo vira pessoa e a proxima aparicao sai com o nome', async () => {
    const g = r.resumo().grupos.find(x => x.visitas === 3);
    const p = r.nomear(g.id, { nome: 'Maria' });
    assert.strictEqual(r.resumo().grupos.some(x => x.id === g.id), false);
    const quem = await r.registrar(rosto(perto(maria, 0.8)), t0 + 2 * 86400e3, 'cam1');
    assert.strictEqual(quem.nome, 'Maria');
    assert.strictEqual(quem.pessoa, p.id);
  });

  await confere('parecido mas abaixo do limiar de nome: nao chama de Maria', async () => {
    const quem = await r.registrar(rosto(perto(maria, 0.3)), t0 + 3 * 86400e3, 'cam1');
    assert.strictEqual(quem.nome, undefined);
  });

  await confere('grupo que apareceu uma vez so e esquecido em 7 dias, com as fotos', async () => {
    const antes = r.resumo().grupos.length;
    const fotos = r.base.grupos.flatMap(g => (g.visitas === 1 ? g.amostras.map(a => a.foto) : []));
    r._limpar(t0 + 20 * 86400e3);
    assert.ok(r.base.grupos.length < antes);
    assert.ok(fotos.every(f => !fs.existsSync(path.join(dir, 'rostos', 'fotos', f))));
  });

  await confere('a base sobrevive ao reinicio (vetores voltam do disco)', async () => {
    r._salvar(); clearTimeout(r.salvarTimer); r.salvarTimer = null;
    // forca a escrita agora
    await new Promise(res => { r.salvarTimer = null; r._salvar(); setTimeout(res, 2300); });
    const r2 = new Rostos(() => cfg, () => {});
    const quem = await r2.registrar(rosto(perto(maria, 0.8)), t0 + 4 * 86400e3, 'cam1');
    assert.strictEqual(quem.nome, 'Maria');
  });

  await confere('aguardar: devolve o que ja saiu, ou vazio no prazo', async () => {
    r.resultados.set('ev1', [{ nome: 'Maria' }]);
    assert.deepStrictEqual(await r.aguardar('ev1', 50), [{ nome: 'Maria' }]);
    assert.deepStrictEqual(await r.aguardar('ev2', 50), []);
  });

  const snap = path.join(cfgReal.outBase, 'events', 'snaps', 'mxp1mp5k-7fs.jpg');
  if (r.status().ok && fs.existsSync(snap)) {
    await confere('YuNet acha o rosto numa foto de alerta de verdade (sub-stream)', async () => {
      const img = await Rostos.decodificar(cfg.ffmpeg, fs.readFileSync(snap));
      const achou = await r.acharRostos(img, { x: 0, y: 0, w: img.w, h: img.h }, 0.7);
      assert.ok(achou.length >= 1);
      assert.ok(achou[0].pontos.length === 5);
    });
  } else console.log('--  sem os modelos de rosto em bin\\: pulei o teste com foto de verdade');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${n} conferencias passaram`);
})().catch(e => { console.error(e); process.exit(1); });
