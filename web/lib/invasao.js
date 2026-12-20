'use strict';
// "Pulou a grade": segue cada pessoa entre quadros e avisa quando alguem sai da
// RUA e aparece no QUINTAL sem ter passado pela PASSAGEM (o portao).
//
// As cameras desta casa ficam do lado de dentro, olhando para a grade, entao o
// quadro ja vem dividido em tres faixas: a rua (atras da grade), a mureta e o
// piso do quintal. O dono desenha essas faixas como zonas com um tipo:
//
//   rua        lado de fora. Pessoa aqui nunca vira alerta sozinha
//   quintal    lado de dentro
//   passagem   o portao: atravessar por aqui e entrar, nao pular
//
// Conta o PE da pessoa (base da caixa), como as zonas de alerta. Quem esta na
// rua atras da mureta tem as pernas escondidas, e a base da caixa fica no topo
// da mureta: por isso a zona "rua" vai do topo da mureta para cima, e a face da
// mureta nao e de ninguem. Quem escala tem o pe ali, no meio do caminho.
//
// Um quadro a cada 3 s nao segue ninguem: pular leva 2-4 s. Por isso, enquanto
// houver gente perto da grade, o detector olha 2 quadros/s so para este
// rastreador (ver detect.js, "modo seguir"). Mesmo assim um quadro pode cair
// bem no meio do portao; entao, alem de olhar a zona de cada ponto, o segmento
// entre o ultimo ponto na rua e o primeiro no quintal precisa nao cruzar a
// passagem. Quem entrou pelo portao em passo rapido continua sendo "entrou".
//
// Modulo puro (sem ffmpeg, sem modelo): da para testar com trajetorias
// sintéticas, e com a gravacao de verdade (testes/testar-invasao.js).

const ESQUECE_MS = 8000;       // trilha sem nenhum ponto novo por isso: a pessoa saiu (ou o modelo a perdeu de vez)
const PONTOS_MAX = 60;         // ~30 s de historia a 2 quadros/s
const QUINTAL_CONFIRMA = 2;    // pontos no quintal antes de avisar: um quadro so pode ser engano do modelo
const VELOCIDADE = 1.6;        // alturas de corpo por segundo que um pe pode andar entre quadros (correndo ~1,2)
const FOLGA = 0.05;            // em fracao do quadro, para o erro da caixa
const SALTO_MAX = 0.45;        // nenhuma associacao maior que isto, por mais tempo que tenha passado
const SUBIDA = 0.45;           // "escalou": o pe subiu ao menos isto, em alturas de corpo (portao de ~1,8 m da ~0,7)
const SUBIDA_MS = 4000;        // ... em no maximo este tempo

const TIPOS_ZONA = ['alerta', 'rua', 'quintal', 'passagem'];

function dentro(px, py, pontos) {
  let sim = false;
  for (let i = 0, j = pontos.length - 1; i < pontos.length; j = i++) {
    const [xi, yi] = pontos[i], [xj, yj] = pontos[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) sim = !sim;
  }
  return sim;
}

// Segmentos AB e CD se cruzam?
function cruza(a, b, c, d) {
  const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
  return o1 !== o2 && o3 !== o4;
}

// O segmento AB encosta no poligono? (atravessa uma borda ou comeca/termina dentro)
function segmentoTocaPoligono(a, b, pontos) {
  if (dentro(a[0], a[1], pontos) || dentro(b[0], b[1], pontos)) return true;
  for (let i = 0, j = pontos.length - 1; i < pontos.length; j = i++) {
    if (cruza(a, b, pontos[j], pontos[i])) return true;
  }
  return false;
}

const tipoDa = (z) => (TIPOS_ZONA.includes(z && z.tipo) ? z.tipo : 'alerta');

// Em que faixa esta este ponto. A passagem ganha de todas: ela costuma ser
// desenhada por cima da borda entre a rua e o quintal.
function faixa(x, y, zonas) {
  let achou = null;
  for (const z of zonas || []) {
    if (!z.points || z.points.length < 3) continue;
    const t = tipoDa(z);
    if (t === 'alerta' || !dentro(x, y, z.points)) continue;
    if (t === 'passagem') return { tipo: t, zona: z };
    if (!achou || t === 'quintal') achou = { tipo: t, zona: z };
  }
  return achou || { tipo: null, zona: null };
}

// A camera tem o que o rastreador precisa? Sem rua e quintal nao ha "pular".
function ativo(zonas) {
  const tipos = new Set((zonas || []).map(tipoDa));
  return tipos.has('rua') && tipos.has('quintal');
}

class Rastreador {
  constructor(opcoes = {}) {
    this.trilhas = [];
    this.proximoId = 1;
    this.esqueceMs = opcoes.esqueceMs || ESQUECE_MS;
  }

  // pessoas: [{ box: {x,y,w,h} em 0..1, score }]. Devolve os pulos que
  // aconteceram AGORA (cada trilha avisa uma vez so).
  atualizar(pessoas, t, zonas) {
    this.trilhas = this.trilhas.filter(tr => t - tr.ultimoT <= this.esqueceMs);
    const pontos = (pessoas || []).map(p => {
      const x = p.box.x + p.box.w / 2, y = p.box.y + p.box.h;
      const f = faixa(x, y, zonas);
      return { t, x, y, h: p.box.h, box: p.box, score: p.score, faixa: f.tipo, zona: f.zona ? f.zona.name : null };
    });

    // Associacao gulosa pelo par mais proximo: com 1-3 pessoas no quadro nao
    // vale um hungaro. Cada trilha e cada ponto entram em no maximo um par.
    const pares = [];
    this.trilhas.forEach((tr, i) => {
      const u = tr.pontos[tr.pontos.length - 1];
      const dt = Math.max(0.2, (t - u.t) / 1000);
      const alcance = Math.min(SALTO_MAX, FOLGA + VELOCIDADE * Math.max(u.h, 0.1) * dt);
      pontos.forEach((p, j) => {
        const d = Math.hypot(p.x - u.x, p.y - u.y);
        if (d <= alcance) pares.push([d, i, j]);
      });
    });
    pares.sort((a, b) => a[0] - b[0]);
    const usadaT = new Set(), usadoP = new Set();
    for (const [, i, j] of pares) {
      if (usadaT.has(i) || usadoP.has(j)) continue;
      usadaT.add(i); usadoP.add(j);
      const tr = this.trilhas[i];
      tr.pontos.push(pontos[j]);
      if (tr.pontos.length > PONTOS_MAX) tr.pontos.shift();
      tr.ultimoT = t;
    }
    pontos.forEach((p, j) => {
      if (!usadoP.has(j)) this.trilhas.push({ id: this.proximoId++, pontos: [p], ultimoT: t, avisou: false });
    });

    const pulos = [];
    for (const tr of this.trilhas) {
      if (tr.avisou || tr.ultimoT !== t) continue;
      const pulo = this._pulou(tr, zonas);
      if (pulo) { tr.avisou = true; pulos.push(pulo); }
    }
    return pulos;
  }

  // Dois jeitos de entrar sem ser pelo portao aberto:
  //   pulou     rua -> quintal sem passar pela passagem (por cima da mureta)
  //   escalou   veio de fora e o PE SUBIU uns meio corpo antes de cair no
  //             quintal (por cima do proprio portao). No Portao 1 o portao de
  //             carro ocupa meio quadro e a calcada atras dele cai dentro da
  //             passagem, entao quem escala o portao nunca esteve "na rua".
  _pulou(tr, zonas) {
    const ps = tr.pontos;
    const noQuintal = ps.filter(p => p.faixa === 'quintal');
    if (noQuintal.length < QUINTAL_CONFIRMA) return null;
    const primeiroQ = ps.findIndex(p => p.faixa === 'quintal');
    // morador que saiu pelo portao e voltou: a trilha comecou no quintal
    if (primeiroQ === 0) return null;
    return this._pelaMureta(tr, ps, primeiroQ, zonas) || this._escalou(tr, ps, primeiroQ);
  }

  // O pe subiu SUBIDA alturas de corpo em ate SUBIDA_MS, antes de chegar ao
  // quintal. Andar nao faz isso perto da camera: o pe so sobe no quadro quando
  // a pessoa se afasta, e quem se afasta do portao nao entra no quintal em
  // seguida dentro da mesma trilha de 8 s.
  _escalou(tr, ps, primeiroQ) {
    let melhor = null;
    for (let j = 1; j < primeiroQ; j++) {
      for (let i = 0; i < j; i++) {
        if (ps[j].t - ps[i].t > SUBIDA_MS) continue;
        const h = Math.max(ps[i].h, ps[j].h, 0.05);
        const sobe = (ps[i].y - ps[j].y) / h;
        if (sobe >= SUBIDA && (!melhor || sobe > melhor.sobe)) melhor = { i, j, sobe };
      }
    }
    if (!melhor) return null;
    const ini = ps[melhor.i];
    return {
      tipo: 'escalou', trilha: tr.id,
      deRua: ini, noQuintal: ps[primeiroQ], atual: ps[ps.length - 1],
      noMuro: ps.slice(melhor.i + 1, primeiroQ),
      segundos: Math.round((ps[primeiroQ].t - ini.t) / 100) / 10,
      subida: Math.round(melhor.sobe * 100) / 100,
      zona: ps[primeiroQ].zona
    };
  }

  _pelaMureta(tr, ps, primeiroQ, zonas) {
    // o ultimo ponto na rua ANTES de chegar no quintal
    let ultimoR = -1;
    for (let i = primeiroQ - 1; i >= 0; i--) if (ps[i].faixa === 'rua') { ultimoR = i; break; }
    if (ultimoR < 0) return null;
    // passou pela passagem em algum quadro entre os dois? entao entrou pelo portao
    for (let i = ultimoR; i <= primeiroQ; i++) if (ps[i].faixa === 'passagem') return null;
    const a = [ps[ultimoR].x, ps[ultimoR].y], b = [ps[primeiroQ].x, ps[primeiroQ].y];
    for (const z of zonas || []) {
      if (tipoDa(z) === 'passagem' && z.points && z.points.length >= 3 && segmentoTocaPoligono(a, b, z.points)) return null;
    }
    // os quadros no meio do caminho (pe na mureta, nem rua nem quintal) sao o
    // proprio pulo: guardados para a foto em sequencia
    return {
      tipo: 'pulou', trilha: tr.id,
      deRua: ps[ultimoR], noQuintal: ps[primeiroQ], atual: ps[ps.length - 1],
      noMuro: ps.slice(ultimoR + 1, primeiroQ),
      segundos: Math.round((ps[primeiroQ].t - ps[ultimoR].t) / 100) / 10,
      zona: ps[primeiroQ].zona
    };
  }

  // Alguem do lado de fora (ou no portao) agora? E o que liga o modo de 2
  // quadros/s. Quem ja esta no quintal nao precisa: so uma trilha que passou
  // pela rua pode virar pulo, e morador sentado no quintal a tarde toda nao
  // pode custar meio nucleo.
  temGenteFora(t) {
    return this.trilhas.some(tr => {
      const u = tr.pontos[tr.pontos.length - 1];
      return u.t === t && (u.faixa === 'rua' || u.faixa === 'passagem');
    });
  }
}

module.exports = { Rastreador, faixa, ativo, dentro, segmentoTocaPoligono, tipoDa, TIPOS_ZONA };
