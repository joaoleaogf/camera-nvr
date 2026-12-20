'use strict';
// Quem frequenta a casa: reconhecimento de rosto LOCAL, para dar nome ao
// alerta ("Maria chegou" no lugar de "Pessoa · Portao 1") e para achar sozinho
// as pessoas que aparecem sempre e ainda nao tem nome.
//
// Por que agora da e o README dizia que nao: a sub-stream (800x448) poe um
// rosto a 4 m em ~20 px, sem com o que trabalhar. O stream HD das Xiongmai e
// 2304x1296: o mesmo rosto tem ~100 px. O detector continua olhando a
// sub-stream (barato); so quando ha alguem NO QUINTAL, perto, este modulo pede
// um quadro HD ao go2rtc e recorta a cabeca de cada pessoa.
//
//   YuNet (OpenCV Zoo, 230 KB)   acha o rosto e 5 pontos (olhos, nariz, boca)
//   alinhamento                  semelhanca pelos 5 pontos -> 112x112, o
//                                gabarito do ArcFace (o mesmo do OpenCV)
//   SFace (OpenCV Zoo, 37 MB)    112x112 -> vetor de 128 numeros
//
// Dois rostos sao da mesma pessoa quando o cosseno entre os vetores passa de
// ~0,36 (limiar do proprio OpenCV para o SFace). Aqui o limiar para DAR NOME e
// mais alto que o de agrupar: errar o nome de alguem e pior que deixar um
// rosto sem nome.
//
// Nada disto sai do PC: vetores e fotos ficam em <pasta destino>\rostos, a IA
// da nuvem (lib/ia.js) continua proibida de identificar quem quer que seja, e
// um grupo sem nome que nao volta e esquecido.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { tamanhoJpeg } = require('./yolo');

const YUNET = 'face_detection_yunet_2023mar.onnx';
const SFACE = 'face_recognition_sface_2021dec.onnx';
const LADO_YUNET = 640;          // a exportacao do Zoo tem entrada fixa 640x640
const ROSTO_MIN_PX = 40;         // menor que isso, o vetor do SFace nao e confiavel
const NOTA_ROSTO = 0.8;          // YuNet: confianca minima do rosto
const LIMIAR_NOME = 0.45;        // cosseno para dizer "e a Maria"
const LIMIAR_GRUPO = 0.38;       // cosseno para "e a mesma pessoa que aquele grupo sem nome"
const AMOSTRAS_MAX = 12;         // vetores guardados por pessoa/grupo
const VISITA_MS = 15 * 60e3;     // aparicoes mais proximas que isto sao a mesma visita
const ESQUECE_GRUPO_MS = 45 * 86400e3;   // grupo sem nome que nao volta em 45 dias some
const ESQUECE_UMA_VEZ_MS = 7 * 86400e3;  // ... e o que so apareceu uma vez, em 7
const POR_CAMERA_MS = 1200;      // no maximo um quadro HD por camera neste intervalo
const POR_EVENTO = 6;            // tentativas por evento: pegar o rosto quando a pessoa vira para a camera
const FFMPEG_MS = 10000;

// Gabarito do ArcFace (112x112): olho direito, olho esquerdo, nariz, canto
// direito e esquerdo da boca -- "direito" da pessoa, que fica a esquerda na foto
const GABARITO = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];

let ort = null;
function runtime() {
  if (ort) return ort;
  try { ort = require('onnxruntime-node'); } catch (_) { ort = null; }
  return ort;
}

const cosseno = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const paraB64 = (v) => Buffer.from(new Float32Array(v).buffer).toString('base64');
const deB64 = (s) => { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };
const novoId = () => Math.random().toString(36).slice(2, 10);

// --- imagem ------------------------------------------------------------------

// JPEG -> { rgb (rgb24 intercalado), w, h }. Quem decodifica e o ffmpeg, como
// no yolo.js: ja esta aqui e nao traz dependencia nativa nova.
function decodificar(ffmpeg, jpeg) {
  const dim = tamanhoJpeg(jpeg);
  if (!dim) return Promise.reject(new Error('JPEG ilegivel'));
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'image2pipe', '-i', 'pipe:0',
      '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const partes = [];
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) {} }, FFMPEG_MS);
    proc.stdout.on('data', d => partes.push(d));
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
    proc.on('close', () => {
      clearTimeout(timer);
      const rgb = Buffer.concat(partes);
      if (rgb.length < dim.w * dim.h * 3) return reject(new Error('ffmpeg nao decodificou o quadro'));
      resolve({ rgb, w: dim.w, h: dim.h });
    });
    proc.stdin.on('error', () => {});
    proc.stdin.end(jpeg);
  });
}

// rgb24 cru -> JPEG (a foto 112x112 do rosto, para o painel mostrar)
function codificar(ffmpeg, rgb, w, h) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
      '-s', `${w}x${h}`, '-i', 'pipe:0', '-frames:v', '1', '-q:v', '3', '-f', 'mjpeg', 'pipe:1'],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const partes = [];
    proc.stdout.on('data', d => partes.push(d));
    proc.on('error', reject);
    proc.on('close', () => { const out = Buffer.concat(partes); out.length ? resolve(out) : reject(new Error('ffmpeg nao codificou')); });
    proc.stdin.on('error', () => {});
    proc.stdin.end(rgb);
  });
}

// Pixel bilinear (canal c) em coordenadas reais; fora da imagem = preto.
function amostra(img, x, y, c) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= img.w - 1 || y0 >= img.h - 1) return 0;
  const fx = x - x0, fy = y - y0, W = img.w, d = img.rgb;
  const i = (y0 * W + x0) * 3 + c;
  return (d[i] * (1 - fx) + d[i + 3] * fx) * (1 - fy) + (d[i + W * 3] * (1 - fx) + d[i + W * 3 + 3] * fx) * fy;
}

// Semelhanca (escala + rotacao + translacao) que leva `de` em `para`, por
// minimos quadrados. Devolve [a, b, tx, ty]: x' = a x - b y + tx, y' = b x + a y + ty.
function semelhanca(de, para) {
  const n = de.length;
  let mx = 0, my = 0, nx = 0, ny = 0;
  for (let i = 0; i < n; i++) { mx += de[i][0]; my += de[i][1]; nx += para[i][0]; ny += para[i][1]; }
  mx /= n; my /= n; nx /= n; ny /= n;
  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const sx = de[i][0] - mx, sy = de[i][1] - my, dx = para[i][0] - nx, dy = para[i][1] - ny;
    num1 += sx * dx + sy * dy; num2 += sx * dy - sy * dx; den += sx * sx + sy * sy;
  }
  const a = num1 / den, b = num2 / den;
  return [a, b, nx - (a * mx - b * my), ny - (b * mx + a * my)];
}

// Recorta o rosto alinhado: 112x112 rgb24.
function alinhar(img, pontos) {
  const [a, b, tx, ty] = semelhanca(pontos, GABARITO);
  const det = a * a + b * b;
  const out = Buffer.alloc(112 * 112 * 3);
  for (let v = 0; v < 112; v++) {
    for (let u = 0; u < 112; u++) {
      const du = u - tx, dv = v - ty;
      const sx = (a * du + b * dv) / det, sy = (-b * du + a * dv) / det;
      const o = (v * 112 + u) * 3;
      out[o] = amostra(img, sx, sy, 0); out[o + 1] = amostra(img, sx, sy, 1); out[o + 2] = amostra(img, sx, sy, 2);
    }
  }
  return out;
}

// O quanto o rosto esta de frente, 0..1: o nariz no meio dos olhos e a boca
// embaixo do nariz. De perfil, o SFace erra muito mais.
function frontal(k) {
  const olhos = Math.hypot(k[1][0] - k[0][0], k[1][1] - k[0][1]) || 1;
  const meioX = (k[0][0] + k[1][0]) / 2;
  const desvio = Math.abs(k[2][0] - meioX) / olhos;
  return Math.max(0, 1 - desvio * 2);
}

// --- o reconhecedor ----------------------------------------------------------

class Rostos {
  constructor(getConfig, log) {
    this.getConfig = getConfig;
    this.log = log || (() => {});
    this.yunet = null; this.sface = null; this.carregando = null; this.erro = null;
    this.base = { pessoas: [], grupos: [] };
    this.carregou = false;
    this.salvarTimer = null;
    this.porCamera = new Map();   // camId -> instante do ultimo quadro HD pedido
    this.porEvento = new Map();   // evId -> tentativas
    this.esperando = new Map();   // evId -> [resolve] de quem aguarda o resultado
    this.resultados = new Map();  // evId -> [{ nome?, pessoa?, grupo?, sim }]
    this.ocupado = false;
  }

  dirModelos() { return path.dirname(this.getConfig().yoloModel || path.join(this.getConfig().outBase || '.', 'bin', 'x')); }
  dir() { return path.join(this.getConfig().outBase, 'rostos'); }
  fotoPath(nome) {
    if (!/^[\w-]+\.jpg$/.test(nome)) return null;
    const p = path.join(this.dir(), 'fotos', nome);
    return fs.existsSync(p) ? p : null;
  }

  ligado() { const r = this.getConfig().rostos || {}; return r.ligado !== false; }

  // Em quais cameras: as que tem um quintal desenhado (o lado de dentro, onde
  // quem aparece esta perto e de frente), ou a lista explicita do config.
  // Camera interna sem zona (a cozinha) fica de fora por padrao.
  naCamera(cam) {
    const r = this.getConfig().rostos || {};
    if (Array.isArray(r.cameras)) return r.cameras.includes(cam.id);
    return (cam.zones || []).some(z => z.tipo === 'quintal');
  }

  status() {
    if (!runtime()) return { ok: false, motivo: 'onnxruntime-node não instalado' };
    for (const m of [YUNET, SFACE]) {
      if (!fs.existsSync(path.join(this.dirModelos(), m))) return { ok: false, motivo: `modelo ${m} não encontrado em ${this.dirModelos()}` };
    }
    if (this.erro) return { ok: false, motivo: this.erro };
    return { ok: true, ligado: this.ligado(), carregado: !!this.sface };
  }

  // --- base em disco ---------------------------------------------------------
  carregar() {
    if (this.carregou) return;
    this.carregou = true;
    try {
      const b = JSON.parse(fs.readFileSync(path.join(this.dir(), 'base.json'), 'utf8'));
      this.base = { pessoas: Array.isArray(b.pessoas) ? b.pessoas : [], grupos: Array.isArray(b.grupos) ? b.grupos : [] };
    } catch (_) { /* primeira vez */ }
    for (const x of [...this.base.pessoas, ...this.base.grupos]) {
      for (const a of x.amostras || []) a.v = deB64(a.vec);
    }
    this._limpar();
  }

  _salvar() {
    if (this.salvarTimer) return;
    this.salvarTimer = setTimeout(() => {
      this.salvarTimer = null;
      const limpa = (x) => Object.assign({}, x, { amostras: (x.amostras || []).map(a => ({ vec: a.vec, foto: a.foto, t: a.t, q: a.q, cam: a.cam })) });
      const dados = { pessoas: this.base.pessoas.map(limpa), grupos: this.base.grupos.map(limpa) };
      try {
        fs.mkdirSync(this.dir(), { recursive: true });
        const tmp = path.join(this.dir(), 'base.json.tmp');
        fs.writeFileSync(tmp, JSON.stringify(dados));
        fs.renameSync(tmp, path.join(this.dir(), 'base.json'));
      } catch (e) { this.log('rostos', `nao salvou a base: ${e.message}`); }
    }, 2000);
    if (this.salvarTimer.unref) this.salvarTimer.unref();
  }

  // Grupo sem nome que nao volta e esquecido, com as fotos dele.
  _limpar(agora = Date.now()) {
    const ficam = [];
    for (const g of this.base.grupos) {
      const prazo = (g.visitas || 1) > 1 ? ESQUECE_GRUPO_MS : ESQUECE_UMA_VEZ_MS;
      if (agora - (g.ultima || 0) > prazo) this._apagarFotos(g); else ficam.push(g);
    }
    this.base.grupos = ficam;
  }

  _apagarFotos(x) {
    for (const a of x.amostras || []) { const p = a.foto && this.fotoPath(a.foto); if (p) try { fs.unlinkSync(p); } catch (_) {} }
  }

  // --- modelos -----------------------------------------------------------------
  async _carregarModelos() {
    if (this.sface) return;
    if (this.carregando) return this.carregando;
    const st = this.status();
    if (!st.ok) throw new Error(st.motivo);
    const ORT = runtime();
    this.carregando = (async () => {
      const op = { executionProviders: ['cpu'], graphOptimizationLevel: 'all', logSeverityLevel: 3 };
      this.yunet = await ORT.InferenceSession.create(path.join(this.dirModelos(), YUNET), op);
      this.sface = await ORT.InferenceSession.create(path.join(this.dirModelos(), SFACE), op);
      this.log('rostos', 'modelos de rosto carregados (YuNet + SFace)');
    })();
    try { await this.carregando; } catch (e) { this.erro = e.message; throw e; } finally { this.carregando = null; }
  }

  // Rostos dentro de uma regiao (px) da imagem. A regiao e encolhida para
  // caber em 640 se precisar, e completada com preto.
  async acharRostos(img, regiao, notaMin = NOTA_ROSTO) {
    await this._carregarModelos();
    const ORT = runtime();
    const rx = Math.max(0, Math.floor(regiao.x)), ry = Math.max(0, Math.floor(regiao.y));
    const rw = Math.min(img.w - rx, Math.ceil(regiao.w)), rh = Math.min(img.h - ry, Math.ceil(regiao.h));
    if (rw < 16 || rh < 16) return [];
    const s = Math.min(1, LADO_YUNET / Math.max(rw, rh));
    const N = LADO_YUNET, plano = N * N;
    const dados = new Float32Array(3 * plano);
    const ow = Math.floor(rw * s), oh = Math.floor(rh * s);
    // YuNet quer BGR em 0..255, sem normalizar
    for (let y = 0; y < oh; y++) {
      for (let x = 0; x < ow; x++) {
        const sx = rx + x / s, sy = ry + y / s, i = y * N + x;
        dados[i] = amostra(img, sx, sy, 2); dados[plano + i] = amostra(img, sx, sy, 1); dados[2 * plano + i] = amostra(img, sx, sy, 0);
      }
    }
    const r = await this.yunet.run({ input: new ORT.Tensor('float32', dados, [1, 3, N, N]) });
    const achados = [];
    for (const passo of [8, 16, 32]) {
      const cls = r[`cls_${passo}`].data, obj = r[`obj_${passo}`].data, bb = r[`bbox_${passo}`].data, kp = r[`kps_${passo}`].data;
      const cols = N / passo, linhas = N / passo;
      for (let lin = 0; lin < linhas; lin++) {
        for (let col = 0; col < cols; col++) {
          const k = lin * cols + col;
          const nota = Math.sqrt(Math.min(1, Math.max(0, cls[k])) * Math.min(1, Math.max(0, obj[k])));
          if (nota < notaMin) continue;
          const cx = (col + bb[k * 4]) * passo, cy = (lin + bb[k * 4 + 1]) * passo;
          const w = Math.exp(bb[k * 4 + 2]) * passo, h = Math.exp(bb[k * 4 + 3]) * passo;
          const volta = (px, py) => [rx + px / s, ry + py / s];
          const pts = [];
          for (let n = 0; n < 5; n++) pts.push(volta((kp[k * 10 + 2 * n] + col) * passo, (kp[k * 10 + 2 * n + 1] + lin) * passo));
          const [x1, y1] = volta(cx - w / 2, cy - h / 2);
          achados.push({ nota, box: { x: x1, y: y1, w: w / s, h: h / s }, pontos: pts });
        }
      }
    }
    // supressao de sobrepostos
    achados.sort((a, b) => b.nota - a.nota);
    const ficam = [];
    for (const f of achados) {
      if (ficam.some(g => {
        const x1 = Math.max(f.box.x, g.box.x), y1 = Math.max(f.box.y, g.box.y);
        const x2 = Math.min(f.box.x + f.box.w, g.box.x + g.box.w), y2 = Math.min(f.box.y + f.box.h, g.box.y + g.box.h);
        const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
        return inter / (f.box.w * f.box.h + g.box.w * g.box.h - inter) > 0.3;
      })) continue;
      ficam.push(f);
    }
    return ficam;
  }

  // Rosto alinhado -> vetor de 128 com norma 1.
  async vetor(alinhado) {
    await this._carregarModelos();
    const ORT = runtime();
    const plano = 112 * 112, dados = new Float32Array(3 * plano);
    // SFace: RGB em 0..255 (o blobFromImage do OpenCV com swapRB)
    for (let i = 0; i < plano; i++) {
      dados[i] = alinhado[i * 3]; dados[plano + i] = alinhado[i * 3 + 1]; dados[2 * plano + i] = alinhado[i * 3 + 2];
    }
    const r = await this.sface.run({ data: new ORT.Tensor('float32', dados, [1, 3, 112, 112]) });
    const v = Float32Array.from(r[Object.keys(r)[0]].data);
    let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
    for (let i = 0; i < v.length; i++) v[i] /= n;
    return v;
  }

  // Imagem inteira (ou regioes dela) -> rostos com vetor e foto alinhada.
  // `regioes` em px; sem elas, a imagem toda.
  async rostosDe(img, regioes) {
    const out = [];
    for (const reg of regioes && regioes.length ? regioes : [{ x: 0, y: 0, w: img.w, h: img.h }]) {
      for (const f of await this.acharRostos(img, reg)) {
        if (f.box.w < ROSTO_MIN_PX) continue;
        if (out.some(o => Math.abs(o.box.x - f.box.x) < f.box.w / 2 && Math.abs(o.box.y - f.box.y) < f.box.h / 2)) continue;
        const alinhado = alinhar(img, f.pontos);
        const v = await this.vetor(alinhado);
        // qualidade: tamanho (satura em 120 px), nota do YuNet e o quanto esta de frente
        const q = Math.min(1, f.box.w / 120) * f.nota * (0.5 + 0.5 * frontal(f.pontos));
        out.push({ box: f.box, nota: f.nota, q: Math.round(q * 1000) / 1000, v, alinhado });
      }
    }
    return out;
  }

  // --- quem e ----------------------------------------------------------------
  // Melhor semelhanca de um vetor com as amostras de uma pessoa/grupo.
  _sim(v, x) { let m = -1; for (const a of x.amostras || []) { const s = cosseno(v, a.v); if (s > m) m = s; } return m; }

  _melhor(v, lista) {
    let melhor = null;
    for (const x of lista) { const s = this._sim(v, x); if (!melhor || s > melhor.sim) melhor = { x, sim: s }; }
    return melhor;
  }

  // Guarda a amostra se ela acrescenta: ate AMOSTRAS_MAX; cheia, troca a de pior
  // qualidade por uma melhor. Devolve true se guardou (a foto entao fica).
  async _guardar(x, rosto, t, camId) {
    const amostras = x.amostras || (x.amostras = []);
    // quase identica a uma que ja existe (mesma visita, mesmo angulo): nao acrescenta
    if (amostras.some(a => cosseno(a.v, rosto.v) > 0.92)) return false;
    let sai = null;
    if (amostras.length >= AMOSTRAS_MAX) {
      const pior = amostras.reduce((a, b) => ((a.q || 0) <= (b.q || 0) ? a : b));
      if ((pior.q || 0) >= rosto.q) return false;
      sai = pior;
    }
    const foto = `${Date.now().toString(36)}-${novoId().slice(0, 4)}.jpg`;
    try {
      fs.mkdirSync(path.join(this.dir(), 'fotos'), { recursive: true });
      fs.writeFileSync(path.join(this.dir(), 'fotos', foto), await codificar(this.getConfig().ffmpeg, rosto.alinhado, 112, 112));
    } catch (e) { this.log('rostos', `nao guardou a foto: ${e.message}`); return false; }
    if (sai) { amostras.splice(amostras.indexOf(sai), 1); this._apagarFotos({ amostras: [sai] }); }
    amostras.push({ vec: paraB64(rosto.v), v: rosto.v, foto, t, q: rosto.q, cam: camId || null });
    return true;
  }

  // Um rosto visto agora: diz quem e (pessoa com nome ou grupo sem nome) e
  // atualiza a memoria.
  async registrar(rosto, t = Date.now(), camId = null) {
    this.carregar();
    const p = this._melhor(rosto.v, this.base.pessoas);
    if (p && p.sim >= LIMIAR_NOME) {
      p.x.vezes = (p.x.vezes || 0) + 1;
      if (t - (p.x.ultima || 0) > VISITA_MS) p.x.visitas = (p.x.visitas || 0) + 1;
      p.x.ultima = t;
      // aprende com o que ja reconheceu com folga: um angulo novo da mesma pessoa
      if (p.sim >= LIMIAR_NOME + 0.08) await this._guardar(p.x, rosto, t, camId);
      this._salvar();
      return { pessoa: p.x.id, nome: p.x.nome, sim: +p.sim.toFixed(3) };
    }
    const g = this._melhor(rosto.v, this.base.grupos);
    let grupo;
    if (g && g.sim >= LIMIAR_GRUPO) grupo = g.x;
    else {
      grupo = { id: novoId(), primeira: t, ultima: 0, vezes: 0, visitas: 0, dias: [], cameras: [], amostras: [] };
      this.base.grupos.push(grupo);
    }
    grupo.vezes++;
    if (t - (grupo.ultima || 0) > VISITA_MS) {
      grupo.visitas++;
      // inicio de cada visita: e o que se cruza com a chegada pelo Wi-Fi
      grupo.visitasT = [...(grupo.visitasT || []), t].slice(-60);
    }
    grupo.ultima = t;
    const dia = new Date(t).toLocaleDateString('sv');
    if (!grupo.dias.includes(dia)) grupo.dias = [...grupo.dias, dia].slice(-60);
    if (camId && !grupo.cameras.includes(camId)) grupo.cameras.push(camId);
    await this._guardar(grupo, rosto, t, camId);
    this._salvar();
    return { grupo: grupo.id, sim: g ? +g.sim.toFixed(3) : null };
  }

  // --- ligado ao detector ------------------------------------------------------
  // Chamado pelo detector com as pessoas que estao numa zona de alerta (quintal).
  // Pede um quadro HD, procura rosto na cabeca de cada uma e anota o evento.
  // Nao bloqueia o detector: roda solto, um por vez.
  observar(cam, pessoas, ev, obterHd) {
    if (!this.ligado() || !this.naCamera(cam) || !this.status().ok || this.ocupado) return;
    const agora = Date.now();
    if (agora - (this.porCamera.get(cam.id) || 0) < POR_CAMERA_MS) return;
    const tentativas = this.porEvento.get(ev.id) || 0;
    if (tentativas >= POR_EVENTO) return;
    // so quem esta perto: rosto de quem ocupa menos de 1/4 da altura do quadro
    // nao chega aos 40 px nem no HD
    const perto = pessoas.filter(p => p.box.h >= 0.22);
    if (!perto.length) return;
    this.porCamera.set(cam.id, agora);
    this.porEvento.set(ev.id, tentativas + 1);
    if (this.porEvento.size > 200) this.porEvento.delete(this.porEvento.keys().next().value);
    this.ocupado = true;
    (async () => {
      const jpeg = await obterHd();
      const img = await decodificar(this.getConfig().ffmpeg, jpeg);
      // a cabeca esta no terco de cima da caixa; folga para os lados porque a
      // pessoa andou entre o quadro da sub-stream e este
      const regioes = perto.slice(0, 3).map(p => ({
        x: (p.box.x - p.box.w * 0.35) * img.w, y: (p.box.y - p.box.h * 0.08) * img.h,
        w: p.box.w * 1.7 * img.w, h: p.box.h * 0.45 * img.h
      }));
      const rostos = await this.rostosDe(img, regioes);
      if (!rostos.length) return;
      const ja = this.resultados.get(ev.id) || [];
      for (const r of rostos) {
        const quem = await this.registrar(r, Date.now(), cam.id);
        const igual = ja.find(x => (quem.pessoa && x.pessoa === quem.pessoa) || (quem.grupo && x.grupo === quem.grupo));
        if (igual) { if (quem.sim > (igual.sim || 0)) igual.sim = quem.sim; } else ja.push(quem);
      }
      this.resultados.set(ev.id, ja);
      if (this.resultados.size > 200) this.resultados.delete(this.resultados.keys().next().value);
      this._avisar(ev.id);
      if (this.aoReconhecer) this.aoReconhecer(ev, ja);
    })().catch(e => this.log('rostos', `${cam.id}: ${e.message}`)).finally(() => { this.ocupado = false; });
  }

  _avisar(evId) {
    const fila = this.esperando.get(evId);
    if (!fila) return;
    this.esperando.delete(evId);
    for (const f of fila) f(this.resultados.get(evId) || []);
  }

  // Quem foi reconhecido num evento, esperando no maximo `ms` pelo primeiro
  // resultado (o aviso do celular espera um pouco para sair com o nome).
  aguardar(evId, ms) {
    if (this.resultados.has(evId)) return Promise.resolve(this.resultados.get(evId));
    return new Promise((resolve) => {
      const fila = this.esperando.get(evId) || [];
      fila.push(resolve);
      this.esperando.set(evId, fila);
      setTimeout(() => {
        const f = this.esperando.get(evId);
        if (f) { const i = f.indexOf(resolve); if (i >= 0) f.splice(i, 1); if (!f.length) this.esperando.delete(evId); }
        resolve(this.resultados.get(evId) || []);
      }, ms);
    });
  }

  // --- o que o painel mostra e faz -------------------------------------------
  // "Frequente" = voltou: mais de uma visita, ou em mais de um dia.
  resumo(sugestoes = {}) {
    this.carregar();
    this._limpar();
    const fotos = (x) => (x.amostras || []).slice().sort((a, b) => (b.q || 0) - (a.q || 0)).slice(0, 6).map(a => a.foto);
    return {
      status: this.status(),
      pessoas: this.base.pessoas.map(p => ({ id: p.id, nome: p.nome, morador: p.morador || null, avisar: p.avisar !== false,
        amostras: (p.amostras || []).length, fotos: fotos(p), ultima: p.ultima || null, visitas: p.visitas || 0 }))
        .sort((a, b) => a.nome.localeCompare(b.nome)),
      grupos: this.base.grupos.map(g => ({ id: g.id, vezes: g.vezes, visitas: g.visitas, dias: g.dias.length, primeira: g.primeira,
        ultima: g.ultima, cameras: g.cameras, fotos: fotos(g), frequente: g.visitas > 1 || g.dias.length > 1,
        sugestao: sugestoes[g.id] || null }))
        .sort((a, b) => (b.frequente - a.frequente) || (b.visitas - a.visitas) || (b.ultima - a.ultima))
    };
  }

  // Da nome a um grupo: vira pessoa nova, ou junta numa pessoa que ja existe.
  nomear(grupoId, { nome, pessoaId, morador } = {}) {
    this.carregar();
    const g = this.base.grupos.find(x => x.id === grupoId);
    if (!g) throw Object.assign(new Error('grupo não existe mais'), { status: 404 });
    let p = pessoaId ? this.base.pessoas.find(x => x.id === pessoaId) : null;
    if (!p) {
      const limpo = String(nome || '').trim().slice(0, 40);
      if (!limpo) throw Object.assign(new Error('dê um nome'), { status: 400 });
      p = { id: novoId(), nome: limpo, morador: morador || null, avisar: true, criado: Date.now(), vezes: 0, visitas: 0, amostras: [] };
      this.base.pessoas.push(p);
    }
    p.amostras = [...(p.amostras || []), ...g.amostras].sort((a, b) => (b.q || 0) - (a.q || 0));
    this._apagarFotos({ amostras: p.amostras.slice(AMOSTRAS_MAX) });
    p.amostras = p.amostras.slice(0, AMOSTRAS_MAX);
    p.vezes = (p.vezes || 0) + g.vezes; p.visitas = (p.visitas || 0) + g.visitas;
    p.ultima = Math.max(p.ultima || 0, g.ultima || 0);
    this.base.grupos = this.base.grupos.filter(x => x !== g);
    this._salvar();
    return p;
  }

  esquecerGrupo(id) {
    this.carregar();
    const g = this.base.grupos.find(x => x.id === id);
    if (g) { this._apagarFotos(g); this.base.grupos = this.base.grupos.filter(x => x !== g); this._salvar(); }
  }

  esquecerPessoa(id) {
    this.carregar();
    const p = this.base.pessoas.find(x => x.id === id);
    if (p) { this._apagarFotos(p); this.base.pessoas = this.base.pessoas.filter(x => x !== p); this._salvar(); }
  }

  ajustarPessoa(id, { nome, avisar, morador } = {}) {
    this.carregar();
    const p = this.base.pessoas.find(x => x.id === id);
    if (!p) throw Object.assign(new Error('pessoa não existe'), { status: 404 });
    if (typeof nome === 'string' && nome.trim()) p.nome = nome.trim().slice(0, 40);
    if (avisar != null) p.avisar = !!avisar;
    if (morador !== undefined) p.morador = morador || null;
    this._salvar();
    return p;
  }

  // Cadastro por foto: acha o MAIOR rosto da imagem e o guarda na pessoa (nova
  // ou existente). Foto com mais de um rosto e aceita, mas vale o maior.
  async cadastrarFoto(jpeg, { nome, pessoaId } = {}) {
    this.carregar();
    const img = await decodificar(this.getConfig().ffmpeg, jpeg);
    const rostos = await this.rostosDe(img);
    if (!rostos.length) throw Object.assign(new Error('não achei rosto nesta foto (precisa estar de frente e com pelo menos 40 px)'), { status: 422 });
    const r = rostos.reduce((a, b) => (b.box.w > a.box.w ? b : a));
    r.q = Math.max(r.q, 0.9);   // foto escolhida a dedo vale mais que um quadro da camera
    let p = pessoaId ? this.base.pessoas.find(x => x.id === pessoaId) : null;
    if (!p) {
      const limpo = String(nome || '').trim().slice(0, 40);
      if (!limpo) throw Object.assign(new Error('dê um nome'), { status: 400 });
      p = this.base.pessoas.find(x => x.nome.toLowerCase() === limpo.toLowerCase());
      if (!p) { p = { id: novoId(), nome: limpo, avisar: true, criado: Date.now(), vezes: 0, visitas: 0, amostras: [] }; this.base.pessoas.push(p); }
    }
    const guardou = await this._guardar(p, r, Date.now(), null);
    // grupos sem nome que eram esta pessoa: junta agora
    let juntou = 0;
    for (const g of this.base.grupos.slice()) {
      if (this._sim(r.v, g) >= LIMIAR_NOME) { this.nomear(g.id, { pessoaId: p.id }); juntou++; }
    }
    this._salvar();
    return { pessoa: p.id, nome: p.nome, guardou, juntou, rostos: rostos.length, larguraPx: Math.round(r.box.w) };
  }
}

module.exports = Rostos;
module.exports.alinhar = alinhar;
module.exports.semelhanca = semelhanca;
module.exports.decodificar = decodificar;
module.exports.cosseno = cosseno;
module.exports.LIMIARES = { LIMIAR_NOME, LIMIAR_GRUPO };
