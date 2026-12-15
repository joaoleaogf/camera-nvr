#!/usr/bin/env python3
"""Página local para marcar, quadro a quadro, se tem pessoa ou não.

O que faz: separa os quadros da amostra em que algum modelo discorda do de produção sobre
"tem pessoa" (cada modelo no limiar de maior F1 do comparacao.csv) e abre uma página em
http://localhost:8765 para você responder com o teclado. É essa resposta, e não a do modelo de
produção, que diz quem errou. Com --todos, entra a amostra inteira.
Só escuta em 127.0.0.1: as imagens da casa não saem do computador.

Teclas: S tem pessoa · N não tem · D em dúvida · C mostra/esconde as caixas dos modelos
(verde = produção, laranja = os outros) · setas voltam e avançam.

O que gera: <amostra>/anotacoes.csv (arquivo, pessoa = sim | nao | duvida), regravado a cada
resposta. Rode comparar.py de novo depois para ver o resultado contra a sua marcação.

Uso: python anotar.py <pasta de resultados> [--amostra dados] [--todos] [--porta 8765]
"""
from __future__ import annotations

import argparse
import csv
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PAGINA = """<!doctype html><html lang="pt-br"><meta charset="utf-8"><title>Tem pessoa?</title>
<style>
body{margin:0;background:#111;color:#eee;font:16px system-ui,sans-serif;display:flex;flex-direction:column;align-items:center}
#topo{padding:10px;display:flex;gap:18px;align-items:center}
#palco{position:relative;width:min(96vw,1280px)}
#palco img,#palco canvas{width:100%;display:block}
#palco canvas{position:absolute;inset:0;height:100%}
button{font:inherit;padding:10px 20px;border:0;border-radius:6px;color:#fff;cursor:pointer}
#s{background:#1f7a3d}#n{background:#a33}#d{background:#666}
#resp{font-weight:600;min-width:9em}
#botoes{padding:12px;display:flex;gap:12px}
small{color:#aaa}
</style>
<div id="topo"><span id="pos"></span><span id="resp"></span><span id="info"></span></div>
<div id="palco"><img id="img"><canvas id="cv"></canvas></div>
<div id="botoes"><button id="s">S · tem pessoa</button><button id="n">N · não tem</button>
<button id="d">D · em dúvida</button></div>
<small>C mostra as caixas dos modelos (verde = produção, laranja = outros) · ← → navegam</small>
<script>
let itens=[],i=0,caixas=false;
const $=id=>document.getElementById(id),img=$('img'),cv=$('cv');
const NOME={sim:'tem pessoa',nao:'não tem',duvida:'em dúvida'};
function desenhar(){
  cv.width=img.naturalWidth;cv.height=img.naturalHeight;
  const c=cv.getContext('2d');c.clearRect(0,0,cv.width,cv.height);
  if(!caixas)return;
  c.lineWidth=2;
  for(const [cor,lista] of [['#ff9a2e',itens[i].outros],['#35d06a',itens[i].producao]]){
    c.strokeStyle=cor;
    for(const b of lista)c.strokeRect(b[0]*cv.width,b[1]*cv.height,(b[2]-b[0])*cv.width,(b[3]-b[1])*cv.height);
  }
}
function mostrar(){
  const it=itens[i];img.src='/quadro/'+it.arquivo;
  const feitos=itens.filter(x=>x.pessoa).length;
  $('pos').textContent=(i+1)+' de '+itens.length+' ('+feitos+' respondidos)';
  $('resp').textContent=it.pessoa?'→ '+NOME[it.pessoa]:'';
  $('info').textContent=it.camera+' · '+it.hora_local;
}
async function responder(v){
  itens[i].pessoa=v;
  await fetch('/anotar',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({arquivo:itens[i].arquivo,pessoa:v})});
  if(i<itens.length-1)i++;caixas=false;mostrar();
}
img.onload=desenhar;
$('s').onclick=()=>responder('sim');$('n').onclick=()=>responder('nao');$('d').onclick=()=>responder('duvida');
addEventListener('keydown',e=>{
  const k=e.key.toLowerCase();
  if(k==='s')responder('sim');else if(k==='n')responder('nao');else if(k==='d')responder('duvida');
  else if(k==='c'){caixas=!caixas;desenhar();}
  else if(k==='arrowleft'&&i>0){i--;caixas=false;mostrar();}
  else if(k==='arrowright'&&i<itens.length-1){i++;caixas=false;mostrar();}
});
fetch('/itens').then(r=>r.json()).then(j=>{itens=j;const p=itens.findIndex(x=>!x.pessoa);i=p<0?0:p;mostrar();});
</script></html>"""


def escolher(resultados: Path, amostra: list[dict], todos: bool) -> list[dict]:
    """Quadros a anotar, com as caixas da produção e dos outros modelos para conferência."""
    with open(resultados / "comparacao.csv", encoding="utf-8") as f:
        limiares = {l["modelo"]: float(l["limiar_melhor"]) for l in csv.DictReader(f)}
    det = {m: json.loads((resultados / m / "deteccoes.json").read_text()) for m in limiares}
    ref = next(m for m in limiares if m.startswith("producao_"))
    itens = []
    for linha in amostra:
        arq = linha["arquivo"]
        por_modelo = {m: [c for c in det[m].get(arq, []) if c[4] >= limiares[m]] for m in limiares}
        discordam = sum(bool(por_modelo[m]) != bool(por_modelo[ref]) for m in limiares)
        if todos or discordam:
            itens.append({
                "arquivo": arq, "camera": linha["camera"], "hora_local": linha["hora_local"],
                "producao": por_modelo[ref],
                "outros": [c for m in limiares if m != ref for c in por_modelo[m]],
            })
    return itens


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("resultados", type=Path)
    ap.add_argument("--amostra", type=Path, default=Path(__file__).parent / "dados")
    ap.add_argument("--todos", action="store_true", help="anotar a amostra inteira, não só as discordâncias")
    ap.add_argument("--porta", type=int, default=8765)
    a = ap.parse_args()

    with open(a.amostra / "amostra.csv", encoding="utf-8") as f:
        amostra = list(csv.DictReader(f))
    itens = escolher(a.resultados, amostra, a.todos)
    validos = {l["arquivo"] for l in amostra}
    destino = a.amostra / "anotacoes.csv"
    anotacoes: dict[str, str] = {}
    if destino.exists():
        with open(destino, encoding="utf-8") as f:
            anotacoes = {l["arquivo"]: l["pessoa"] for l in csv.DictReader(f)}

    def gravar() -> None:
        tmp = destino.with_suffix(".tmp")
        with open(tmp, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["arquivo", "pessoa"])
            w.writerows(sorted(anotacoes.items()))
        tmp.replace(destino)

    class Pedido(BaseHTTPRequestHandler):
        def log_message(self, *_):   # sem uma linha no terminal por quadro
            pass

        def _responder(self, corpo: bytes, tipo: str, status: int = 200) -> None:
            self.send_response(status)
            self.send_header("content-type", tipo)
            self.send_header("content-length", str(len(corpo)))
            self.send_header("cache-control", "no-store")
            self.end_headers()
            self.wfile.write(corpo)

        def do_GET(self) -> None:
            if self.path == "/":
                return self._responder(PAGINA.encode(), "text/html; charset=utf-8")
            if self.path == "/itens":
                corpo = [dict(it, pessoa=anotacoes.get(it["arquivo"])) for it in itens]
                return self._responder(json.dumps(corpo).encode(), "application/json")
            nome = self.path.removeprefix("/quadro/")
            if self.path.startswith("/quadro/") and nome in validos:
                return self._responder((a.amostra / "quadros" / nome).read_bytes(), "image/jpeg")
            self._responder(b"nao encontrado", "text/plain", 404)

        def do_POST(self) -> None:
            try:
                dados = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))))
                assert self.path == "/anotar" and dados["arquivo"] in validos
                assert dados["pessoa"] in ("sim", "nao", "duvida")
            except (ValueError, KeyError, AssertionError):
                return self._responder(b"pedido invalido", "text/plain", 400)
            anotacoes[dados["arquivo"]] = dados["pessoa"]
            gravar()
            self._responder(b"{}", "application/json")

    print(f"{len(itens)} quadros para anotar ({sum(it['arquivo'] in anotacoes for it in itens)} já respondidos)")
    print(f"abra http://localhost:{a.porta}  (Ctrl+C encerra; respostas em {destino})")
    try:
        ThreadingHTTPServer(("127.0.0.1", a.porta), Pedido).serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
