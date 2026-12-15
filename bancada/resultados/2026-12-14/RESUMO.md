# Detectores no vídeo da casa: concordância com a produção e latência

Medição de 2026-12-15. Máquina: AMD Ryzen 5 4600G with Radeon Graphics (x86_64), 12 núcleos visíveis e 7.4 GB no WSL2 (kernel 6.18.58.1-microsoft-standard-WSL2), 4 threads por modelo.
Amostra: 300 quadros das gravações (218 de dia, 82 de noite); a referência vê pessoa em 56 de dia e 18 de noite.

**A referência é o modelo de produção (YOLO11n ONNX 640), não uma anotação humana.** P, R e F1 medem concordância com ele, não acerto; não são mAP e não se comparam com o artigo. Os tempos são deste PC (x86 no WSL) e também não se comparam com os do artigo (ARM64).

P, R e F1 no limiar 0.45; limiar\* é o de maior F1 de cada modelo, e as colunas à direita dele usam esse limiar. "A mais" = quadros em que o modelo vê pessoa e a referência não; "perdidos" = o contrário.

Sufixo `_borda` = quadro completado com borda preta em vez de esticado até o quadrado.

| Modelo | e2e ms | p95 ms | P | R | F1 | limiar\* | F1\* | a mais (dia · noite) | perdidos (dia · noite) |
|---|---|---|---|---|---|---|---|---|---|
| producao_yolo11n_onnx_640 | 49.8 | 59.1 | 1.000 | 1.000 | 1.000 | 0.45 | 1.000 | 0 · 0 | 0 · 0 |
| yolo11n_onnx_320 | 14.8 | 17.5 | 0.887 | 0.807 | 0.845 | 0.30 | 0.879 | 8 · 0 | 3 · 0 |
| yolo11n_onnx_480 | 30.2 | 35.1 | 0.920 | 0.920 | 0.920 | 0.40 | 0.927 | 5 · 0 | 3 · 0 |
| yolo11n_onnx_640 | 48.4 | 57.9 | 1.000 | 1.000 | 1.000 | 0.45 | 1.000 | 0 · 0 | 0 · 0 |

## Contra a marcação feita por gente

90 quadros marcados à mão (57 com pessoa, 33 sem; os em dúvida ficam de fora). São os quadros em que algum modelo discordou da produção: os casos difíceis, não a amostra inteira.

Cada célula é **não viu · alarme falso** naquele limiar de pontuação. "Não viu" = quadros marcados com pessoa em que o modelo não achou ninguém (de 57). "Alarme falso" = quadros marcados sem pessoa em que o modelo achou alguém, mais os 174 quadros não marcados em que a produção não vê ninguém (esses não foram conferidos por gente: é uma estimativa).

| Modelo | e2e ms | limiar 0.25 | limiar 0.35 | limiar 0.45 | limiar 0.55 |
|---|---|---|---|---|---|
| producao_yolo11n_onnx_640 | 49.8 | 14 · 3 | 14 · 1 | 19 · 0 | 24 · 0 |
| yolo11n_onnx_320 | 14.8 | 16 · 3 | 19 · 3 | 25 · 2 | 28 · 2 |
| yolo11n_onnx_480 | 30.2 | 16 · 4 | 18 · 2 | 20 · 2 | 23 · 1 |
| yolo11n_onnx_640 | 48.4 | 14 · 3 | 14 · 1 | 19 · 0 | 24 · 0 |

Modelos e amostra identificados por sha256 em cada `manifesto.json`.
