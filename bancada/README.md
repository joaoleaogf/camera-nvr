# Bancada de detectores

Mede, no vídeo real da casa, os detectores de pessoa da pesquisa
[deteccao-pessoas-borda](https://github.com/joaoleaogf/deteccao-pessoas-borda) contra o
YOLO11n que o gravador usa hoje (`web/lib/yolo.js`).

Fica **fora da produção**: só lê as gravações e os eventos já salvos. Não abre conexão nas
câmeras, não fala com o NVR e não muda nada no gravador, que continua só com Node.

## O que tem aqui

| Script | O que faz | O que gera |
|---|---|---|
| `montar_amostra.py` | Tira quadros das gravações: metade em instantes de evento de pessoa, metade sorteada | `dados/quadros/*.jpg`, `dados/amostra.csv` |
| `medir.py` | Passa a amostra por cada modelo e mede pré, inferência, pós e total por quadro | `resultados/<data>/<modelo>/{quadros.csv, deteccoes.json, manifesto.json}` |
| `anotar.py` | Abre uma página local para você marcar "tem pessoa / não tem" nos quadros em que os modelos discordam | `dados/anotacoes.csv` |
| `comparar.py` | Compara cada modelo com o de produção e junta com a latência | `resultados/<data>/RESUMO.md`, `comparacao.csv` |

Todo script tem `--help`. `dados/` não vai para o git: são imagens da casa.

## Como rodar (WSL ou Linux)

```sh
# 1. modelos da pesquisa (uma vez; precisa de Docker)
git clone https://github.com/joaoleaogf/deteccao-pessoas-borda ~/deteccao-pessoas-borda
cd ~/deteccao-pessoas-borda
docker build --platform linux/amd64 -t borda-prep -f docker/Dockerfile.host docker
docker run --rm --user $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/repo -w /repo borda-prep \
  bash src/prepare/preparar.sh

# 2. ambiente da bancada
cd <este repositório>/bancada
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -r requirements.txt

# 3. amostra, medição e comparação
.venv/bin/python montar_amostra.py --gravacoes /mnt/c/CameraGravacoes
.venv/bin/python medir.py
.venv/bin/python comparar.py resultados/<data>

# 4. marcar à mão os quadros em que os modelos discordam e comparar de novo
.venv/bin/python anotar.py resultados/<data>      # abre em http://localhost:8765
.venv/bin/python comparar.py resultados/<data>
```

Rode `medir.py` com a máquina parada: qualquer outra carga entra no tempo medido.

### O mesmo modelo de produção em outros tamanhos de entrada

O gravador descobre o tamanho de entrada pelo próprio `.onnx` (`web/lib/yolo.js`), então dá
para trocar o YOLO11n de 640 por uma exportação menor. Para medir antes de trocar:

```sh
# ambiente só para exportar (Ultralytics é AGPL-3.0, como este projeto); torch só de CPU
uv venv --python 3.12 ~/venv-export
uv pip install --python ~/venv-export/bin/python --torch-backend cpu \
  ultralytics==8.4.215 torch==2.14.1 onnx onnxslim onnxruntime==1.32.0
mkdir modelos && cd modelos
for T in 640 480 320; do
  ~/venv-export/bin/yolo export model=yolo11n.pt format=onnx imgsz=$T opset=17 simplify=True
  mv yolo11n.onnx yolo11n_onnx_$T.onnx
done

cd <este repositório>/bancada
.venv/bin/python medir.py --modelos <pasta vazia> --onnx-extras <pasta modelos> --saida resultados/<data>
.venv/bin/python comparar.py resultados/<data>
```

O de 640 exportado serve de conferência: tem de dar o mesmo resultado do de produção.
Medição de 2026-12-14 em `resultados/2026-12-14/RESUMO.md`.

## Como ler o resultado

- A referência da comparação é o **modelo de produção**, não uma anotação feita por gente.
  P, R e F1 dizem o quanto cada modelo concorda com ele. Não são mAP.
- Os tempos valem para a máquina do `manifesto.json`. Não substituem os do artigo (ARM64)
  nem dizem quanto leva no Windows com `onnxruntime-node`.
- O quadro sai da gravação (stream principal) reduzido para 640 de largura; o gravador
  entrega ao detector a sub-stream da câmera reduzida para a mesma largura. É parecido, não
  idêntico.
- Cada modelo da pesquisa é medido de duas formas: com o quadro esticado até o quadrado de
  entrada, sem manter a proporção (como no artigo), e completado com borda preta (sufixo
  `_borda`), que é como a produção faz. `medir.py --proporcao` escolhe uma só.
