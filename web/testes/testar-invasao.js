'use strict';
// Testa o rastreador de "pulou a grade" com trajetorias sinteticas -- sem
// camera e sem modelo. A geometria imita a camera do Portao 1: rua em cima
// (atras da grade), mureta no meio, quintal embaixo e o portao a direita.
//
//   node testes/testar-invasao.js
const assert = require('assert');
const { Rastreador, ativo, faixa } = require('../lib/invasao');

let n = 0;
const confere = (nome, fn) => { fn(); n++; console.log('ok  ' + nome); };

const ZONAS = [
  { name: 'Rua', tipo: 'rua', points: [[0, 0], [1, 0], [1, 0.45], [0, 0.45]] },
  { name: 'Quintal', tipo: 'quintal', points: [[0, 0.6], [1, 0.6], [1, 1], [0, 1]] },
  // portao: faixa a direita que vai da rua ao quintal, por cima da mureta
  { name: 'Portão', tipo: 'passagem', points: [[0.7, 0.35], [1, 0.35], [1, 0.75], [0.7, 0.75]] }
];
// pessoa com o pe em (x, y) e altura h
const p = (x, y, h = 0.3) => ({ score: 0.9, box: { x: x - h / 4, y: y - h, w: h / 2, h } });
// roda uma sequencia de quadros, a 2 por segundo
function rodar(quadros, zonas = ZONAS, passo = 500) {
  const r = new Rastreador();
  const pulos = [];
  quadros.forEach((pessoas, i) => pulos.push(...r.atualizar(pessoas, 1e6 + i * passo, zonas)));
  return { pulos, r };
}

confere('faixa: passagem ganha da rua e do quintal; mureta e de ninguem', () => {
  assert.strictEqual(faixa(0.8, 0.4, ZONAS).tipo, 'passagem');
  assert.strictEqual(faixa(0.2, 0.3, ZONAS).tipo, 'rua');
  assert.strictEqual(faixa(0.2, 0.52, ZONAS).tipo, null);
  assert.strictEqual(faixa(0.2, 0.8, ZONAS).tipo, 'quintal');
});

confere('so liga com rua E quintal desenhados', () => {
  assert.strictEqual(ativo(ZONAS), true);
  assert.strictEqual(ativo([ZONAS[0]]), false);
  assert.strictEqual(ativo([{ name: 'Portão 1', points: [[0, 0], [1, 0], [1, 1]] }]), false);
});

confere('pulou a mureta: rua -> mureta -> quintal avisa uma vez', () => {
  const { pulos } = rodar([
    [p(0.30, 0.40)], [p(0.31, 0.42)],         // na calcada, encostado na grade
    [p(0.32, 0.50, 0.35)], [p(0.33, 0.55)],    // em cima da mureta
    [p(0.34, 0.68)], [p(0.35, 0.72)], [p(0.36, 0.75)], [p(0.37, 0.78)]
  ]);
  assert.strictEqual(pulos.length, 1);
  assert.strictEqual(pulos[0].zona, 'Quintal');
  assert.strictEqual(pulos[0].noMuro.length, 2);
  assert.ok(pulos[0].segundos >= 1 && pulos[0].segundos <= 2);
});

confere('entrou pelo portao: rua -> passagem -> quintal nao avisa', () => {
  const { pulos } = rodar([
    [p(0.60, 0.40)], [p(0.70, 0.42)], [p(0.78, 0.50)], [p(0.80, 0.62)], [p(0.75, 0.70)], [p(0.70, 0.80)], [p(0.65, 0.85)]
  ]);
  assert.strictEqual(pulos.length, 0);
});

confere('entrou pelo portao correndo, sem nenhum quadro na passagem: o segmento cruza o portao', () => {
  // de (0.66, 0.42) direto para (0.92, 0.80): o ponto do meio cai no portao
  const { pulos } = rodar([[p(0.60, 0.40)], [p(0.66, 0.42)], [p(0.92, 0.80)], [p(0.93, 0.85)], [p(0.94, 0.88)]]);
  assert.strictEqual(pulos.length, 0);
});

confere('morador andando no quintal e gente passando na rua: nada', () => {
  const quadros = [];
  for (let i = 0; i < 20; i++) quadros.push([p(0.05 + i * 0.04, 0.30, 0.15), p(0.5, 0.8 - i * 0.005)]);
  assert.strictEqual(rodar(quadros).pulos.length, 0);
});

confere('um unico quadro no quintal (engano do modelo) nao basta', () => {
  const { pulos } = rodar([[p(0.30, 0.40)], [p(0.31, 0.42)], [p(0.32, 0.50)], [p(0.33, 0.66)], [], [], []]);
  assert.strictEqual(pulos.length, 0);
});

confere('duas pessoas longe uma da outra nao trocam de trilha', () => {
  // A anda na calcada; B ja estava no quintal e anda devagar. Nenhuma trilha
  // pode ir da rua (A) para o quintal (B).
  const quadros = [];
  for (let i = 0; i < 10; i++) quadros.push([p(0.10 + i * 0.03, 0.40, 0.25), p(0.20 + i * 0.01, 0.85, 0.4)]);
  assert.strictEqual(rodar(quadros).pulos.length, 0);
});

confere('o modelo perde a pessoa por 2 s em cima da mureta e reacha no quintal', () => {
  const { pulos } = rodar([[p(0.30, 0.40)], [p(0.31, 0.42)], [], [], [], [], [p(0.33, 0.70)], [p(0.34, 0.74)]]);
  assert.strictEqual(pulos.length, 1);
});

confere('trilha esquecida (sumiu mais de 8 s) nao vira pulo depois', () => {
  const r = new Rastreador();
  r.atualizar([p(0.30, 0.40)], 0, ZONAS);
  r.atualizar([p(0.31, 0.42)], 500, ZONAS);
  assert.deepStrictEqual(r.atualizar([p(0.32, 0.70)], 10000, ZONAS), []);
  assert.deepStrictEqual(r.atualizar([p(0.32, 0.72)], 10500, ZONAS), []);
});

confere('escalou o portao: veio pela passagem, o pe subiu e caiu no quintal', () => {
  // calcada atras do portao cai na passagem (como no Portao 1); sobe na grade
  const { pulos } = rodar([
    [p(0.80, 0.55)], [p(0.80, 0.58)],                 // parado atras do portao
    [p(0.80, 0.45, 0.3)], [p(0.80, 0.38, 0.28)],     // pe subindo pela grade (~0,6 corpo)
    [p(0.79, 0.62)], [p(0.78, 0.80)], [p(0.77, 0.85)]
  ]);
  assert.strictEqual(pulos.length, 1);
  assert.strictEqual(pulos[0].tipo, 'escalou');
  assert.ok(pulos[0].subida >= 0.45);
});

confere('visitante esperando no portao, deu um passo para tras e entrou: nao avisa', () => {
  const { pulos } = rodar([
    [p(0.80, 0.55)], [p(0.80, 0.58)], [p(0.80, 0.54)], [p(0.80, 0.57)], [p(0.79, 0.66)], [p(0.78, 0.80)], [p(0.77, 0.85)]
  ]);
  assert.strictEqual(pulos.length, 0);
});

confere('morador saiu pelo portao e voltou: trilha comecou no quintal', () => {
  const { pulos } = rodar([
    [p(0.70, 0.85)], [p(0.75, 0.70)], [p(0.80, 0.55)], [p(0.80, 0.40, 0.25)], [p(0.80, 0.55)], [p(0.75, 0.75)], [p(0.70, 0.85)]
  ]);
  assert.strictEqual(pulos.length, 0);
});

confere('o pulo pela mureta continua saindo como "pulou"', () => {
  const { pulos } = rodar([[p(0.30, 0.40)], [p(0.31, 0.42)], [p(0.32, 0.50)], [p(0.34, 0.68)], [p(0.35, 0.72)]]);
  assert.strictEqual(pulos[0].tipo, 'pulou');
});

confere('temGenteFora: so quem esta na rua ou no portao AGORA', () => {
  const r = new Rastreador();
  r.atualizar([p(0.3, 0.8)], 0, ZONAS);
  assert.strictEqual(r.temGenteFora(0), false);
  r.atualizar([p(0.3, 0.8), p(0.2, 0.3, 0.15)], 500, ZONAS);
  assert.strictEqual(r.temGenteFora(500), true);
  r.atualizar([p(0.3, 0.8)], 1000, ZONAS);
  assert.strictEqual(r.temGenteFora(1000), false);
});

console.log(`\n${n} conferencias passaram`);
