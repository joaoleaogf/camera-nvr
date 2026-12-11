# Detectores no vídeo da casa: concordância com a produção e latência

Medição de 2026-12-11. Máquina: AMD Ryzen 5 4600G with Radeon Graphics (x86_64), 12 núcleos visíveis e 7.4 GB no WSL2 (kernel 6.18.58.1-microsoft-standard-WSL2), 4 threads por modelo.
Amostra: 300 quadros das gravações (218 de dia, 82 de noite); a referência vê pessoa em 56 de dia e 18 de noite.

**A referência é o modelo de produção (YOLO11n ONNX 640), não uma anotação humana.** P, R e F1 medem concordância com ele, não acerto; não são mAP e não se comparam com o artigo. Os tempos são deste PC (x86 no WSL) e também não se comparam com os do artigo (ARM64).

P, R e F1 no limiar 0.45; limiar\* é o de maior F1 de cada modelo, e as colunas à direita dele usam esse limiar. "A mais" = quadros em que o modelo vê pessoa e a referência não; "perdidos" = o contrário.

Sufixo `_borda` = quadro completado com borda preta em vez de esticado até o quadrado.

| Modelo | e2e ms | p95 ms | P | R | F1 | limiar\* | F1\* | a mais (dia · noite) | perdidos (dia · noite) |
|---|---|---|---|---|---|---|---|---|---|
| producao_yolo11n_onnx_640 | 67.3 | 95.8 | 1.000 | 1.000 | 1.000 | 0.45 | 1.000 | 0 · 0 | 0 · 0 |
| yolov8n_int8_320 | 11.8 | 14.6 | 0.742 | 0.557 | 0.636 | 0.25 | 0.639 | 22 · 0 | 18 · 3 |
| yolov8n_int8_320_borda | 13.0 | 15.8 | 0.901 | 0.727 | 0.805 | 0.35 | 0.826 | 6 · 1 | 6 · 3 |
| yolov8n_fp32_320 | 14.2 | 19.0 | 0.722 | 0.591 | 0.650 | 0.25 | 0.674 | 22 · 1 | 15 · 2 |
| yolov8n_fp32_320_borda | 16.0 | 20.8 | 0.893 | 0.761 | 0.822 | 0.35 | 0.826 | 7 · 1 | 6 · 3 |
| ssd_mobilenet_v1_int8_300 | 16.1 | 22.4 | 0.863 | 0.716 | 0.783 | 0.40 | 0.783 | 7 · 0 | 9 · 3 |
| ssd_mobilenet_v1_fp32_300 | 17.6 | 21.9 | 0.884 | 0.693 | 0.777 | 0.45 | 0.777 | 4 · 0 | 12 · 4 |
| ssd_mobilenet_v1_int8_300_borda | 17.6 | 23.2 | 0.925 | 0.705 | 0.800 | 0.35 | 0.815 | 6 · 0 | 8 · 4 |
| ssd_mobilenet_v1_fp32_300_borda | 19.2 | 24.5 | 0.938 | 0.693 | 0.797 | 0.40 | 0.828 | 4 · 0 | 8 · 5 |
| efficientdet_lite0_int8_320 | 21.1 | 26.7 | 0.824 | 0.477 | 0.604 | 0.40 | 0.629 | 2 · 0 | 15 · 9 |
| efficientdet_lite0_int8_320_borda | 22.9 | 30.6 | 0.827 | 0.761 | 0.793 | 0.35 | 0.811 | 11 · 1 | 5 · 3 |
| efficientdet_lite0_fp32_320 | 24.2 | 31.0 | 0.852 | 0.523 | 0.648 | 0.40 | 0.671 | 3 · 1 | 13 · 7 |
| yolov8n_int8_480_borda | 24.7 | 32.8 | 0.924 | 0.830 | 0.874 | 0.55 | 0.894 | 1 · 0 | 9 · 0 |
| efficientdet_lite0_fp32_320_borda | 24.8 | 31.7 | 0.807 | 0.761 | 0.784 | 0.40 | 0.787 | 10 · 1 | 5 · 2 |
| yolov8n_int8_480 | 24.9 | 32.3 | 0.960 | 0.545 | 0.696 | 0.15 | 0.746 | 10 · 2 | 13 · 2 |
| yolov8n_fp32_480_borda | 31.5 | 44.5 | 0.917 | 0.875 | 0.895 | 0.45 | 0.895 | 6 · 0 | 5 · 0 |
| yolov8n_fp32_480 | 33.2 | 46.9 | 0.949 | 0.636 | 0.762 | 0.30 | 0.790 | 2 · 2 | 14 · 1 |
| yolov8n_int8_640_borda | 35.0 | 46.1 | 0.891 | 0.932 | 0.911 | 0.55 | 0.936 | 3 · 0 | 2 · 1 |
| yolov8n_int8_640 | 38.3 | 48.9 | 0.978 | 0.500 | 0.662 | 0.30 | 0.694 | 4 · 0 | 18 · 8 |
| yolov8n_fp32_640_borda | 50.5 | 72.7 | 0.875 | 0.955 | 0.913 | 0.55 | 0.936 | 4 · 0 | 2 · 1 |
| yolov8n_fp32_640 | 52.0 | 69.5 | 0.941 | 0.545 | 0.691 | 0.25 | 0.730 | 9 · 0 | 15 · 5 |

Modelos e amostra identificados por sha256 em cada `manifesto.json`.
