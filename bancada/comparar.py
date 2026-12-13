#!/usr/bin/env python3
"""Compara os modelos medidos por medir.py com o detector em uso no gravador.

O que faz: toma as detecções do modelo de produção (producao_*) como referência e, para cada
outro modelo, conta quantas caixas coincidem (IoU >= 0,5) e em quantos quadros os dois
concordam sobre "tem pessoa". Junta isso com a latência medida.
ATENÇÃO: a referência é outro modelo, não uma anotação feita por gente. Os números são de
CONCORDÂNCIA com a produção, não de acerto: onde a produção erra, quem acerta sai penalizado.
Não é mAP e não se compara com o mAP do artigo.

Colunas da tabela:
  e2e / p95      latência total por quadro (média e percentil 95), sem os quadros de aquecimento
  P, R, F1       caixas do modelo contra as da referência, no limiar pedido
  limiar*, F1*   o limiar que dá o maior F1 para aquele modelo (as pontuações de cada modelo
                 têm escalas diferentes; comparar todos no mesmo limiar é injusto)
  a mais         quadros em que o modelo vê pessoa e a referência não (candidatos a falso alarme)
  perdidos       quadros em que a referência vê pessoa e o modelo não

Se existir <amostra>/anotacoes.csv (feito com anotar.py), acrescenta uma segunda tabela: em
limiares fixos, em quantos quadros cada modelo (inclusive o de produção) não viu a pessoa e
quantos alarmes falsos deu, contra a marcação humana.

O que gera: <resultados>/RESUMO.md e <resultados>/comparacao.csv.
Uso: python comparar.py <pasta de resultados> [--amostra dados] [--limiar 0.45] [--limiar-ref 0.45]
"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

import numpy as np

IOU_MIN = 0.5
LIMIARES_HUMANO = (0.25, 0.35, 0.45, 0.55)


def iou(a, b) -> float:
    iw = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    ih = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = iw * ih
    uniao = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / uniao if uniao > 0 else 0.0


def casar(det: list, ref: list) -> tuple[int, int, int]:
    """Casamento guloso por pontuação: devolve (coincidem, só no modelo, só na referência)."""
    livres = list(range(len(ref)))
    tp = 0
    for d in sorted(det, key=lambda c: -c[4]):
        melhor, melhor_iou = None, IOU_MIN
        for j in livres:
            v = iou(d, ref[j])
            if v >= melhor_iou:
                melhor, melhor_iou = j, v
        if melhor is not None:
            livres.remove(melhor)
            tp += 1
    return tp, len(det) - tp, len(livres)


def avaliar(det: dict, ref: dict, limiar: float, limiar_ref: float, arquivos: list[str]) -> dict:
    tp = fp = fn = a_mais = perdidos = 0
    for arq in arquivos:
        d = [c for c in det.get(arq, []) if c[4] >= limiar]
        r = [c for c in ref.get(arq, []) if c[4] >= limiar_ref]
        t, p, n = casar(d, r)
        tp, fp, fn = tp + t, fp + p, fn + n
        a_mais += bool(d) and not r
        perdidos += bool(r) and not d
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    return {"P": p, "R": r, "F1": 2 * p * r / (p + r) if p + r else 0.0, "a_mais": a_mais, "perdidos": perdidos}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("resultados", type=Path)
    ap.add_argument("--amostra", type=Path, default=Path(__file__).parent / "dados")
    ap.add_argument("--anotacoes", type=Path, default=None,
                    help="respostas do anotar.py (padrão: <amostra>/anotacoes.csv, se existir)")
    ap.add_argument("--limiar", type=float, default=0.45, help="pontuação mínima dos modelos comparados")
    ap.add_argument("--limiar-ref", type=float, default=0.45, help="pontuação mínima da referência (detectMinScore)")
    a = ap.parse_args()

    with open(a.amostra / "amostra.csv", encoding="utf-8") as f:
        amostra = list(csv.DictReader(f))
    arquivos = [l["arquivo"] for l in amostra]
    periodos = {p: [l["arquivo"] for l in amostra if l["periodo"] == p] for p in ("dia", "noite")}

    pastas = sorted(p for p in a.resultados.iterdir() if (p / "manifesto.json").exists())
    ref_pasta = next((p for p in pastas if p.name.startswith("producao_")), None)
    if ref_pasta is None:
        raise SystemExit("falta a medição do modelo de produção (producao_*) nesta pasta")
    ref = json.loads((ref_pasta / "deteccoes.json").read_text())
    com_pessoa = {p: sum(any(c[4] >= a.limiar_ref for c in ref.get(q, [])) for q in qs) for p, qs in periodos.items()}

    arq_anot = a.anotacoes or a.amostra / "anotacoes.csv"
    humano = {}
    if arq_anot.exists():
        with open(arq_anot, encoding="utf-8") as f:
            humano = {l["arquivo"]: l["pessoa"] == "sim" for l in csv.DictReader(f) if l["pessoa"] in ("sim", "nao")}

    sem_marca_vazios = [q for q in arquivos if q not in humano
                        and not any(c[4] >= a.limiar_ref for c in ref.get(q, []))] if humano else []

    linhas = []
    for pasta in pastas:
        det = json.loads((pasta / "deteccoes.json").read_text())
        with open(pasta / "quadros.csv", encoding="utf-8") as f:
            tempos = [l for l in csv.DictReader(f) if l["aquecimento"] == "0"]
        e2e = np.array([float(l["t_e2e_ms"]) for l in tempos])
        fixo = avaliar(det, ref, a.limiar, a.limiar_ref, arquivos)
        varredura = [(avaliar(det, ref, l / 100, a.limiar_ref, arquivos), l / 100) for l in range(10, 91, 5)]
        melhor, melhor_l = max(varredura, key=lambda x: x[0]["F1"])
        linha = {
            "modelo": pasta.name, "e2e_ms": round(float(e2e.mean()), 1), "p95_ms": round(float(np.percentile(e2e, 95)), 1),
            "infer_ms": round(float(np.mean([float(l["t_infer_ms"]) for l in tempos])), 1),
            "rss_mb": round(max(float(l["rss_mb"]) for l in tempos)),
            "P": round(fixo["P"], 3), "R": round(fixo["R"], 3), "F1": round(fixo["F1"], 3),
            "limiar_melhor": melhor_l, "F1_melhor": round(melhor["F1"], 3),
            "a_mais_melhor": melhor["a_mais"], "perdidos_melhor": melhor["perdidos"],
        }
        for p, qs in periodos.items():
            r = avaliar(det, ref, melhor_l, a.limiar_ref, qs)
            linha[f"a_mais_{p}"], linha[f"perdidos_{p}"] = r["a_mais"], r["perdidos"]
        # contra a marcação humana, em limiares fixos (o limiar* foi ajustado à produção, não serve aqui)
        for lim in LIMIARES_HUMANO:
            ve = {q: any(c[4] >= lim for c in det.get(q, [])) for q in arquivos}
            linha[f"nao_viu_{lim}"] = sum(humano[q] and not ve[q] for q in humano)
            linha[f"falso_{lim}"] = sum(ve[q] and not humano[q] for q in humano) + sum(ve[q] for q in sem_marca_vazios)
        linhas.append(linha)
    linhas.sort(key=lambda l: (not l["modelo"].startswith("producao_"), l["e2e_ms"]))

    with open(a.resultados / "comparacao.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(linhas[0]))
        w.writeheader()
        w.writerows(linhas)

    m = json.loads((ref_pasta / "manifesto.json").read_text())
    mq = m["maquina"]
    txt = [
        "# Detectores no vídeo da casa: concordância com a produção e latência", "",
        f"Medição de {m['data_utc'][:10]}. Máquina: {mq['cpu']} ({mq['arquitetura']}), {mq['nucleos_visiveis']} núcleos "
        f"visíveis e {mq['memoria_gb']} GB no WSL2 (kernel {mq['kernel']}), {m['threads']} threads por modelo.",
        f"Amostra: {len(arquivos)} quadros das gravações ({len(periodos['dia'])} de dia, {len(periodos['noite'])} de noite); "
        f"a referência vê pessoa em {com_pessoa['dia']} de dia e {com_pessoa['noite']} de noite.", "",
        "**A referência é o modelo de produção (YOLO11n ONNX 640), não uma anotação humana.** P, R e F1 medem "
        "concordância com ele, não acerto; não são mAP e não se comparam com o artigo. Os tempos são deste PC "
        "(x86 no WSL) e também não se comparam com os do artigo (ARM64).", "",
        f"P, R e F1 no limiar {a.limiar}; limiar\\* é o de maior F1 de cada modelo, e as colunas à direita dele usam esse limiar. "
        "\"A mais\" = quadros em que o modelo vê pessoa e a referência não; \"perdidos\" = o contrário.", "",
        "Sufixo `_borda` = quadro completado com borda preta em vez de esticado até o quadrado.", "",
        "| Modelo | e2e ms | p95 ms | P | R | F1 | limiar\\* | F1\\* | a mais (dia · noite) | perdidos (dia · noite) |",
        "|---|---|---|---|---|---|---|---|---|---|",
    ]
    for l in linhas:
        txt.append(f"| {l['modelo']} | {l['e2e_ms']} | {l['p95_ms']} | {l['P']:.3f} | {l['R']:.3f} | {l['F1']:.3f} | "
                   f"{l['limiar_melhor']:.2f} | {l['F1_melhor']:.3f} | {l['a_mais_dia']} · {l['a_mais_noite']} | "
                   f"{l['perdidos_dia']} · {l['perdidos_noite']} |")
    if humano:
        com = sum(humano.values())
        txt += ["", "## Contra a marcação feita por gente", "",
                f"{len(humano)} quadros marcados à mão ({com} com pessoa, {len(humano) - com} sem; os em dúvida ficam de fora). "
                "São os quadros em que algum modelo discordou da produção: os casos difíceis, não a amostra inteira.", "",
                "Cada célula é **não viu · alarme falso** naquele limiar de pontuação. \"Não viu\" = quadros marcados com pessoa "
                f"em que o modelo não achou ninguém (de {com}). \"Alarme falso\" = quadros marcados sem pessoa em que o modelo "
                f"achou alguém, mais os {len(sem_marca_vazios)} quadros não marcados em que a produção não vê ninguém "
                "(esses não foram conferidos por gente: é uma estimativa).", "",
                "| Modelo | e2e ms | " + " | ".join(f"limiar {l}" for l in LIMIARES_HUMANO) + " |",
                "|---|---|" + "---|" * len(LIMIARES_HUMANO)]
        for l in linhas:
            txt.append(f"| {l['modelo']} | {l['e2e_ms']} | " +
                       " | ".join(f"{l[f'nao_viu_{x}']} · {l[f'falso_{x}']}" for x in LIMIARES_HUMANO) + " |")
    txt += ["", "Modelos e amostra identificados por sha256 em cada `manifesto.json`.", ""]
    (a.resultados / "RESUMO.md").write_text("\n".join(txt), encoding="utf-8")
    print("\n".join(txt[11:]))


if __name__ == "__main__":
    main()
