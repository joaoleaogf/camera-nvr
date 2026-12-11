#!/usr/bin/env python3
"""Monta a amostra de quadros reais da casa a partir das gravações do NVR.

O que faz: tira quadros dos segmentos .mkv de cada câmera em dois grupos:
  evento     instantes em que o NVR registrou "pessoa" (events/*.jsonl) -- quadros que
             provavelmente têm gente. O quadro vem da GRAVAÇÃO, não do snapshot do alerta,
             porque o snapshot tem a caixa desenhada por cima.
  aleatorio  instantes sorteados ao longo das gravações -- quase sempre sem ninguém, servem
             para contar falso alarme.
Cada quadro é reduzido para a largura pedida (padrão 640, a mesma que o gravador entrega ao
detector) mantendo a proporção. Só lê as gravações; não fala com as câmeras nem com o NVR.

O que gera: <saida>/quadros/*.jpg e <saida>/amostra.csv (arquivo, câmera, instante, período
dia/noite, grupo, segmento de origem e posição dentro dele).

Uso: python montar_amostra.py [--gravacoes /mnt/c/CameraGravacoes] [--saida dados]
                              [--eventos 150] [--aleatorios 150] [--semente 1]
"""
from __future__ import annotations

import argparse
import csv
import json
import random
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import cv2

FUSO = ZoneInfo("America/Sao_Paulo")   # os nomes dos segmentos estão na hora local do PC
# "dia" vai das 6h às 19h: em dezembro ainda há luz natural às 18h nestas câmeras (conferido num quadro)
SEGMENTO_MAX_S = 3600                  # o gravador corta os segmentos em 1 h
FOLGA_FIM_S = 20                       # não pega o finalzinho (pode nem ter sido gravado)
INTERVALO_MIN_S = 30                   # dois quadros da mesma câmera não ficam mais perto que isso


def segmentos(pasta_cam: Path) -> list[tuple[float, Path]]:
    """Segmentos (início em epoch, caminho) em ordem; o último fica de fora: ainda está sendo escrito."""
    lista = []
    for arq in sorted(pasta_cam.glob("*.mkv")):
        try:
            ini = datetime.strptime(arq.stem, "%Y-%m-%d_%H-%M-%S").replace(tzinfo=FUSO)
        except ValueError:
            continue
        lista.append((ini.timestamp(), arq))
    return lista[:-1]


def achar(segs: list[tuple[float, Path]], t: float):
    """Segmento que cobre o instante t e a posição (s) dentro dele, ou None."""
    for i, (ini, arq) in enumerate(segs):
        fim = min(ini + SEGMENTO_MAX_S, segs[i + 1][0] if i + 1 < len(segs) else ini + SEGMENTO_MAX_S)
        if ini <= t < fim - FOLGA_FIM_S:
            return arq, t - ini
    return None


def tirar_quadro(arq: Path, pos_s: float, largura: int):
    cap = cv2.VideoCapture(str(arq))
    try:
        cap.set(cv2.CAP_PROP_POS_MSEC, pos_s * 1000)
        ok, quadro = cap.read()
    finally:
        cap.release()
    if not ok or quadro is None:
        return None
    h, w = quadro.shape[:2]
    alt = int(round(h * largura / w / 2)) * 2
    return cv2.resize(quadro, (largura, alt), interpolation=cv2.INTER_AREA)


def eventos_pessoa(pasta: Path) -> dict[str, list[float]]:
    """Instantes (epoch s) dos eventos de pessoa por câmera, um por evento."""
    vistos, por_cam = set(), {}
    for arq in sorted(pasta.glob("*.jsonl")):
        for linha in arq.read_text(encoding="utf-8").splitlines():
            try:
                e = json.loads(linha)
            except json.JSONDecodeError:
                continue
            if e.get("type") != "person" or e.get("id") in vistos or not e.get("camId"):
                continue
            vistos.add(e["id"])
            por_cam.setdefault(e["camId"], []).append(e["t"] / 1000)
    return por_cam


def espacar(instantes: list[float], rng: random.Random) -> list[float]:
    """Embaralha e descarta instantes colados em outro já escolhido."""
    rng.shuffle(instantes)
    ficam: list[float] = []
    for t in instantes:
        if all(abs(t - k) >= INTERVALO_MIN_S for k in ficam):
            ficam.append(t)
    return ficam


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--gravacoes", type=Path, default=Path("/mnt/c/CameraGravacoes"),
                    help="pasta do NVR (com cam*/ e events/)")
    ap.add_argument("--saida", type=Path, default=Path(__file__).parent / "dados")
    ap.add_argument("--eventos", type=int, default=150, help="quadros em instantes de evento de pessoa")
    ap.add_argument("--aleatorios", type=int, default=150, help="quadros em instantes sorteados")
    ap.add_argument("--largura", type=int, default=640)
    ap.add_argument("--semente", type=int, default=1)
    a = ap.parse_args()

    rng = random.Random(a.semente)
    cams = {p.name: segmentos(p) for p in sorted(a.gravacoes.glob("cam*")) if p.is_dir()}
    cams = {c: s for c, s in cams.items() if s}
    if not cams:
        raise SystemExit(f"nenhum segmento .mkv em {a.gravacoes}/cam*")

    # candidatos (grupo, câmera, instante), intercalando as câmeras para a amostra não pender para uma
    ev = eventos_pessoa(a.gravacoes / "events")
    cand_ev = {c: [t for t in espacar(ev.get(c, []), rng) if achar(cams[c], t)] for c in cams}
    cand_al = {}
    for c, segs in cams.items():
        ts = []
        for _ in range(a.aleatorios * 3):
            ini, _arq = rng.choice(segs)
            ts.append(ini + rng.uniform(0, SEGMENTO_MAX_S))
        cand_al[c] = [t for t in espacar(ts, rng) if achar(segs, t)]

    (a.saida / "quadros").mkdir(parents=True, exist_ok=True)
    linhas = []
    for grupo, cand, alvo in (("evento", cand_ev, a.eventos), ("aleatorio", cand_al, a.aleatorios)):
        feitos = 0
        while feitos < alvo and any(cand.values()):
            for c in list(cand):
                if feitos >= alvo or not cand[c]:
                    continue
                t = cand[c].pop()
                arq, pos = achar(cams[c], t)
                quadro = tirar_quadro(arq, pos, a.largura)
                if quadro is None:
                    continue
                nome = f"{c}_{int(t)}.jpg"
                cv2.imwrite(str(a.saida / "quadros" / nome), quadro, [cv2.IMWRITE_JPEG_QUALITY, 92])
                local = datetime.fromtimestamp(t, FUSO)
                linhas.append({
                    "arquivo": nome, "camera": c, "t_ms": int(t * 1000),
                    "hora_local": local.strftime("%Y-%m-%d %H:%M:%S"),
                    "periodo": "dia" if 6 <= local.hour < 19 else "noite",
                    "grupo": grupo, "segmento": arq.name, "posicao_s": round(pos, 1),
                    "largura": quadro.shape[1], "altura": quadro.shape[0],
                })
                feitos += 1
        print(f"{grupo}: {feitos} quadros")

    linhas.sort(key=lambda r: r["arquivo"])
    with open(a.saida / "amostra.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(linhas[0]))
        w.writeheader()
        w.writerows(linhas)
    print(f"amostra: {len(linhas)} quadros em {a.saida}")


if __name__ == "__main__":
    main()
