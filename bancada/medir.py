#!/usr/bin/env python3
"""Roda os detectores sobre a amostra de quadros da casa e registra tempos e detecções.

O que faz: para cada modelo, passa todos os quadros de dados/amostra.csv e mede, com
time.perf_counter, o pré-processamento, a inferência, o pós-processamento e o total (e2e),
além do tempo de CPU do processo e da memória residente. Os modelos são:
  producao   o YOLO11n em ONNX que o gravador usa hoje (entrada 640 com borda preta, NMS 0,45),
             reproduzindo em Python as contas de web/lib/yolo.js. É a referência da comparação.
  pesquisa   os .tflite do repositório deteccao-pessoas-borda (<modelo>_<precisão>_<res>.tflite),
             com o Detector de src/bench/deteccao.py, sem nenhuma alteração. Cada um é medido
             de duas formas: quadro esticado até o quadrado (como no artigo) e completado com
             borda preta (sufixo _borda), que é como a produção faz.
  extras     com --onnx-extras, o mesmo YOLO11n exportado em outros tamanhos de entrada
             (yolo11n_onnx_<res>.onnx), medido com as mesmas contas do de produção.
O quadro chega como a câmera entrega (640 de largura, RGB); reduzir para a entrada do modelo
conta como pré-processamento. Não fala com as câmeras nem com o NVR.

O que gera, em <saida>/<modelo>/: quadros.csv (tempos por quadro), deteccoes.json (caixas
x1,y1,x2,y2 em 0..1 + pontuação, a partir de 0,05) e manifesto.json (data, máquina, versões,
sha256 do modelo e da amostra). Um modelo com manifesto pronto é pulado (use --refazer).

Uso: python medir.py [--amostra dados] [--modelos ~/deteccao-pessoas-borda/models]
                     [--pesquisa ~/deteccao-pessoas-borda] [--onnx .../yolo11n.onnx]
                     [--saida resultados/<data>] [--threads 4] [--proporcao ambas] [--so <nome>] [--refazer]
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import platform
import re
import resource
import subprocess
import sys
import time
from datetime import datetime, timezone
from importlib.metadata import version
from pathlib import Path

import numpy as np
import psutil
from PIL import Image

AQUECIMENTO = 20           # primeiros quadros: medidos, mas marcados e fora do resumo
PONT_MIN_SALVA = 0.05      # guarda caixas a partir daqui, para poder variar o limiar depois
PADRAO_TFLITE = re.compile(r"^(yolov8n|ssd_mobilenet_v1|efficientdet_lite0)_(fp32|int8)_(\d+)\.tflite$")


def sha256(caminho: Path) -> str:
    h = hashlib.sha256()
    with open(caminho, "rb") as f:
        for bloco in iter(lambda: f.read(1 << 20), b""):
            h.update(bloco)
    return h.hexdigest()


def maquina() -> dict:
    cpu = ""
    try:
        saida = subprocess.run(["lscpu"], capture_output=True, text=True, timeout=10).stdout
        cpu = next((l.split(":", 1)[1].strip() for l in saida.splitlines() if l.startswith("Model name")), "")
    except OSError:
        pass
    return {
        "cpu": cpu, "arquitetura": platform.machine(), "nucleos_visiveis": psutil.cpu_count(),
        "memoria_gb": round(psutil.virtual_memory().total / 2**30, 1),
        "kernel": platform.release(), "python": platform.python_version(),
    }


class Producao:
    """YOLO11n ONNX como em web/lib/yolo.js: borda preta até o tamanho de entrada do modelo
    (640 no de produção), pessoa tem de ser a melhor classe."""

    IOU_NMS, MAX = 0.45, 32

    def __init__(self, caminho: Path, threads: int):
        import onnxruntime as ort

        op = ort.SessionOptions()
        op.intra_op_num_threads = threads
        self.sessao = ort.InferenceSession(str(caminho), op, providers=["CPUExecutionProvider"])
        self.entrada = self.sessao.get_inputs()[0].name
        # o tamanho vem do próprio arquivo ([1, 3, N, N]); exportação dinâmica cai em 640
        lado = self.sessao.get_inputs()[0].shape[2]
        self.TAMANHO = lado if isinstance(lado, int) and lado > 0 else 640

    def preprocessar(self, quadro: np.ndarray) -> np.ndarray:
        h, w = quadro.shape[:2]
        self.escala = min(self.TAMANHO / w, self.TAMANHO / h)
        nw, nh = round(w * self.escala), round(h * self.escala)
        self.pad = ((self.TAMANHO - nw) // 2, (self.TAMANHO - nh) // 2)
        self.dim = (w, h)
        tela = np.zeros((self.TAMANHO, self.TAMANHO, 3), np.uint8)
        tela[self.pad[1]:self.pad[1] + nh, self.pad[0]:self.pad[0] + nw] = np.asarray(
            Image.fromarray(quadro).resize((nw, nh), Image.BICUBIC))
        return np.ascontiguousarray(tela.astype(np.float32).transpose(2, 0, 1)[None] / 255.0)

    def inferir(self, x: np.ndarray):
        return self.sessao.run(None, {self.entrada: x})

    def posprocessar(self, saidas) -> np.ndarray:
        v = saidas[0][0]                                   # (4 + classes) x N, em pixels da entrada
        pont = v[4]
        sel = np.nonzero((pont >= PONT_MIN_SALVA) & (v[4:].argmax(0) == 0))[0]
        if not len(sel):
            return np.zeros((0, 5), np.float32)
        sel = sel[np.argsort(-pont[sel], kind="stable")]
        cx, cy, bw, bh = v[0, sel], v[1, sel], v[2, sel], v[3, sel]
        cx_, cy_ = (cx - self.pad[0]) / self.escala, (cy - self.pad[1]) / self.escala
        bw_, bh_ = bw / self.escala, bh / self.escala
        w, h = self.dim
        caixas = np.clip(np.stack([(cx_ - bw_ / 2) / w, (cy_ - bh_ / 2) / h,
                                   (cx_ + bw_ / 2) / w, (cy_ + bh_ / 2) / h], 1), 0, 1)
        area = (caixas[:, 2] - caixas[:, 0]) * (caixas[:, 3] - caixas[:, 1])
        ficam: list[int] = []
        for i in range(len(sel)):
            if len(ficam) >= self.MAX:
                break
            if ficam:
                k = np.array(ficam)
                iw = np.clip(np.minimum(caixas[i, 2], caixas[k, 2]) - np.maximum(caixas[i, 0], caixas[k, 0]), 0, None)
                ih = np.clip(np.minimum(caixas[i, 3], caixas[k, 3]) - np.maximum(caixas[i, 1], caixas[k, 1]), 0, None)
                if np.any(iw * ih / np.maximum(area[i] + area[k] - iw * ih, 1e-12) > self.IOU_NMS):
                    continue
            ficam.append(i)
        return np.concatenate([caixas[ficam], pont[sel][ficam, None]], 1).astype(np.float32)


class ComBorda:
    """Envolve um Detector da pesquisa: em vez de esticar o quadro, completa com borda preta."""

    def __init__(self, det):
        self.det = det

    def preprocessar(self, quadro: np.ndarray) -> np.ndarray:
        h, w = quadro.shape[:2]
        lado = max(h, w)
        self.geo = (lado, (lado - w) // 2, (lado - h) // 2, w, h)
        tela = np.zeros((lado, lado, 3), np.uint8)
        tela[self.geo[2]:self.geo[2] + h, self.geo[1]:self.geo[1] + w] = quadro
        return self.det.preprocessar(tela)

    def inferir(self, x: np.ndarray):
        return self.det.inferir(x)

    def posprocessar(self, saidas) -> np.ndarray:
        c = self.det.posprocessar(saidas)
        lado, px, py, w, h = self.geo
        c[:, [0, 2]] = np.clip((c[:, [0, 2]] * lado - px) / w, 0, 1)
        c[:, [1, 3]] = np.clip((c[:, [1, 3]] * lado - py) / h, 0, 1)
        return c


def medir(nome: str, det, quadros: list[tuple[str, np.ndarray]], pasta: Path, manifesto: dict) -> None:
    pasta.mkdir(parents=True, exist_ok=True)
    proc = psutil.Process()
    linhas, deteccoes = [], {}
    for i, (arquivo, quadro) in enumerate(quadros):
        cpu0 = resource.getrusage(resource.RUSAGE_SELF)
        t0 = time.perf_counter()
        x = det.preprocessar(quadro)
        t1 = time.perf_counter()
        y = det.inferir(x)
        t2 = time.perf_counter()
        caixas = det.posprocessar(y)
        t3 = time.perf_counter()
        cpu1 = resource.getrusage(resource.RUSAGE_SELF)
        caixas = caixas[caixas[:, 4] >= PONT_MIN_SALVA]
        deteccoes[arquivo] = [[round(float(v), 4) for v in c] for c in caixas]
        linhas.append({
            "arquivo": arquivo, "aquecimento": int(i < AQUECIMENTO),
            "t_pre_ms": round((t1 - t0) * 1e3, 3), "t_infer_ms": round((t2 - t1) * 1e3, 3),
            "t_post_ms": round((t3 - t2) * 1e3, 3), "t_e2e_ms": round((t3 - t0) * 1e3, 3),
            "cpu_ms": round((cpu1.ru_utime + cpu1.ru_stime - cpu0.ru_utime - cpu0.ru_stime) * 1e3, 3),
            "rss_mb": round(proc.memory_info().rss / 2**20, 1),
        })
    with open(pasta / "quadros.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(linhas[0]))
        w.writeheader()
        w.writerows(linhas)
    (pasta / "deteccoes.json").write_text(json.dumps(deteccoes), encoding="utf-8")
    (pasta / "manifesto.json").write_text(json.dumps(manifesto, indent=2, ensure_ascii=False), encoding="utf-8")
    validos = [l["t_e2e_ms"] for l in linhas if not l["aquecimento"]]
    print(f"{nome:32s} e2e médio {np.mean(validos):7.1f} ms  p95 {np.percentile(validos, 95):7.1f} ms")


def main() -> None:
    casa = Path.home()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--amostra", type=Path, default=Path(__file__).parent / "dados")
    ap.add_argument("--pesquisa", type=Path, default=casa / "deteccao-pessoas-borda",
                    help="clone do repositório da pesquisa (usa src/bench/deteccao.py)")
    ap.add_argument("--modelos", type=Path, default=None, help="pasta dos .tflite (padrão: <pesquisa>/models)")
    ap.add_argument("--onnx", type=Path, default=Path("/mnt/c/CameraGravacoes/bin/yolo11n.onnx"),
                    help="modelo em uso no gravador")
    ap.add_argument("--onnx-extras", type=Path, default=None,
                    help="pasta com outros ONNX do mesmo modelo de produção em outros tamanhos de "
                         "entrada (arquivos yolo11n_onnx_<res>.onnx); o nome do arquivo vira o do modelo")
    ap.add_argument("--saida", type=Path, default=None, help="padrão: resultados/<data de hoje>")
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--proporcao", choices=["esticar", "borda", "ambas"], default="ambas",
                    help="modelos da pesquisa: esticar o quadro até o quadrado (como no artigo), "
                         "completar com borda preta (como a produção) ou medir das duas formas")
    ap.add_argument("--so", default=None, help="mede só o modelo com este nome (ex.: yolov8n_int8_320)")
    ap.add_argument("--refazer", action="store_true")
    a = ap.parse_args()

    modelos_dir = a.modelos or a.pesquisa / "models"
    saida = a.saida or Path(__file__).parent / "resultados" / datetime.now().strftime("%Y-%m-%d")
    sys.path[:0] = [str(a.pesquisa / "src"), str(a.pesquisa / "src" / "bench")]

    with open(a.amostra / "amostra.csv", encoding="utf-8") as f:
        nomes = [l["arquivo"] for l in csv.DictReader(f)]
    # os quadros ficam na memória: ler o JPEG do disco não faz parte do que se mede
    quadros = [(n, np.asarray(Image.open(a.amostra / "quadros" / n).convert("RGB"))) for n in nomes]

    combos: list[tuple[str, Path, str | None, bool]] = []
    if a.onnx.exists():
        combos.append(("producao_yolo11n_onnx_640", a.onnx, None, False))
    else:
        print(f"aviso: {a.onnx} não existe; sem a referência de produção")
    if a.onnx_extras:
        for arq in sorted(a.onnx_extras.glob("yolo11n_onnx_*.onnx")):
            combos.append((arq.stem, arq, None, False))
    for arq in sorted(modelos_dir.glob("*.tflite")):
        m = PADRAO_TFLITE.match(arq.name)
        if m and a.proporcao in ("esticar", "ambas"):
            combos.append((arq.stem, arq, m.group(1), False))
        if m and a.proporcao in ("borda", "ambas"):
            combos.append((arq.stem + "_borda", arq, m.group(1), True))

    base = {
        "maquina": maquina(), "threads": a.threads, "aquecimento": AQUECIMENTO,
        "quadros": len(quadros), "amostra_sha256": sha256(a.amostra / "amostra.csv"),
        "versoes": {p: version(p) for p in ("numpy", "pillow", "ai-edge-litert", "onnxruntime")},
    }
    for nome, caminho, familia, borda in combos:
        if a.so and a.so != nome:
            continue
        pasta = saida / nome
        if (pasta / "manifesto.json").exists() and not a.refazer:
            print(f"{nome:32s} já medido, pulando")
            continue
        if familia is None:
            det = Producao(caminho, a.threads)
        else:
            from deteccao import Detector
            det = Detector(caminho, familia, num_threads=a.threads)
            if borda:
                det = ComBorda(det)
        manifesto = dict(base, modelo=nome, proporcao="borda" if borda or familia is None else "esticar", arquivo=caminho.name, modelo_sha256=sha256(caminho),
                         data_utc=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
        medir(nome, det, quadros, pasta, manifesto)


if __name__ == "__main__":
    main()
