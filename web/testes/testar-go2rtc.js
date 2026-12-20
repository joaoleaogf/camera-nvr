'use strict';
// Testa o go2rtc como porta unica das cameras: quem le de onde, e quando o vigia
// reinicia -- sem go2rtc, sem camera e sem rede.
//
//   node testes/testar-go2rtc.js
const assert = require('assert');
const { Go2rtc, localUrl } = require('../lib/go2rtc');

let n = 0;
const confere = async (nome, fn) => { await fn(); n++; console.log('ok  ' + nome); };

const xm = { id: 'cam1', ip: '10.0.0.1', model: 'xiongmai', recordStream: 1 };
const ys = { id: 'cam3', ip: '10.0.0.3', model: 'yoosee', recordStream: 1 };

// go2rtc "de pe" sem processo de verdade; restart so conta
function novo({ streams = {}, atende = true, esperados = [[xm, 1]] } = {}) {
  const g = new Go2rtc(() => ({ cameras: [xm, ys] }), () => {});
  g.proc = { pid: 1 };
  g.running = true;
  g.subiuEm = Date.now() - 10 * 60000;
  g.reinicios = 0;
  g.restart = () => { g.reinicios++; };
  g._streams = async () => (typeof streams === 'function' ? streams() : streams);
  g._atende = async () => atende;
  g.esperados = () => esperados;
  return g;
}
const comBytes = (b) => ({ cam1_sd: { producers: [{ bytes_recv: b }] } });
// faz o vigia achar que viu esses bytes ha `ms`
const envelhece = (g, ms) => { for (const v of g.vistos.values()) v.desde -= ms; };

(async () => {
  await confere('xiongmai le pelo go2rtc local; yoosee vai direto', () => {
    const g = novo();
    assert.strictEqual(g.fonte(xm, 1), 'rtsp://127.0.0.1:8554/cam1_sd');
    assert.strictEqual(g.fonte(xm, 0), 'rtsp://127.0.0.1:8554/cam1');
    assert.strictEqual(g.fonte(ys, 1), null);
    assert.strictEqual(localUrl(xm, '1'), 'rtsp://127.0.0.1:8554/cam1_sd');
  });

  await confere('go2rtc fora do ar: todo mundo vai direto na camera', () => {
    const g = novo();
    g.proc = null;
    assert.strictEqual(g.fonte(xm, 1), null);
  });

  await confere('stream recebendo: nao reinicia', async () => {
    let b = 100;
    const g = novo({ streams: () => comBytes(b += 1000) });
    await g._vigiar(); envelhece(g, 60000);
    await g._vigiar(); envelhece(g, 60000);
    await g._vigiar();
    assert.strictEqual(g.reinicios, 0);
  });

  await confere('stream parado ha mais de 30 s com a camera atendendo: reinicia uma vez', async () => {
    const g = novo({ streams: comBytes(500) });
    await g._vigiar();
    assert.strictEqual(g.reinicios, 0, 'primeira leitura so anota');
    envelhece(g, 31000);
    await g._vigiar();
    assert.strictEqual(g.reinicios, 1);
  });

  await confere('produtor que nunca conectou (sem bytes) tambem conta como parado', async () => {
    const g = novo({ streams: { cam1_sd: { producers: [{}] } } });
    await g._vigiar(); envelhece(g, 31000);
    await g._vigiar();
    assert.strictEqual(g.reinicios, 1);
  });

  await confere('camera sem responder na rede: nao reinicia (o problema e ela)', async () => {
    const g = novo({ streams: comBytes(500), atende: false });
    await g._vigiar(); envelhece(g, 31000);
    await g._vigiar();
    assert.strictEqual(g.reinicios, 0);
  });

  await confere('no maximo um reinicio a cada 5 min', async () => {
    const g = novo({ streams: comBytes(500) });
    await g._vigiar(); envelhece(g, 31000);
    await g._vigiar();
    await g._vigiar(); envelhece(g, 31000);
    await g._vigiar();
    assert.strictEqual(g.reinicios, 1);
    g.reiniciouEm -= 5 * 60000 + 1;
    await g._vigiar(); envelhece(g, 31000);
    await g._vigiar();
    assert.strictEqual(g.reinicios, 2);
  });

  await confere('logo depois de subir (carencia) nao julga ninguem', async () => {
    const g = novo({ streams: comBytes(500) });
    g.subiuEm = Date.now();
    await g._vigiar(); await g._vigiar();
    assert.strictEqual(g.vistos.size, 0);
    assert.strictEqual(g.reinicios, 0);
  });

  await confere('yoosee nao entra no vigia', async () => {
    const g = novo({ streams: {}, esperados: [[ys, 1]] });
    await g._vigiar(); envelhece(g, 31000);
    await g._vigiar();
    assert.strictEqual(g.vistos.size, 0);
    assert.strictEqual(g.reinicios, 0);
  });

  console.log(`\n${n} testes passaram`);
})().catch((e) => { console.error(e); process.exit(1); });
