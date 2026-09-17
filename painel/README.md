# camera-nvr · painel remoto (Vercel)

Site estático (HTML, CSS e um módulo JS — sem build, sem framework) que fala com o
servidor do PC de casa pelo Cloudflare Tunnel. É o painel de **ver**: ao vivo,
controles da câmera e gravações. Quem **configura** o NVR é o painel local
(`web/public`, na porta 8080).

```
vercel deploy --prod      # dentro de painel/
```

O endereço da API vem de `?api=https://...` (guardado no `localStorage`) e, sem isso,
cai no padrão `https://nvr.joaoleao.fun`. O `nvr.config.json` do PC precisa ter a
origem da Vercel em `allowedOrigins` — senão o CORS e os WebSockets são recusados.

## A tela

O vídeo ocupa a tela toda e todo o resto flutua por cima, em vidro cinza. No ao vivo
o HUD **se apaga sozinho** depois de 6 s sem ninguém mexer (volta a qualquer toque);
um toque no vídeo esconde/mostra na hora, dois toques entram em tela cheia de verdade.
O botão de enquadramento alterna entre caber inteiro e preencher — o padrão é caber,
porque preencher corta as bordas da imagem, que numa câmera é justamente onde
aparecem as coisas.

## A linha do tempo das gravações

A barra de baixo é uma **tira de quadros**: cada célula é uma miniatura de verdade
daquele instante da gravação, vinda de
`GET /api/recordings/:id/thumb/:arquivo/:segundos` (o servidor extrai com ffmpeg e
guarda em disco; ver [web/README.md](../web/README.md)).

O eixo é **hora do dia**, não o arquivo: cada célula é um instante da grade (1 h,
30, 10, 5, 1 min ou 15 s, pelo zoom) e o servidor diz onde cada arquivo começa
(`startMs`) e quanto dura (`durationMs`). Onde não há gravação, a célula aparece
riscada — assim um buraco de câmera fora do ar fica visível em vez de a régua
"encolher" o tempo. Por isso o cursor nunca sai do lugar certo mesmo com arquivos
curtos, que é o que sobra quando a câmera cai no meio do segmento.

Arrastar (ou roda / setas / pinça) move a tira sob o cursor fixo do meio. Enquanto
arrasta, a própria miniatura sob o cursor vira a prévia em tela cheia — é por isso
que dá para "passar o filme" rápido: nada disso pede vídeo ao PC. Só quando a mão
para, 400 ms depois, o painel pede a conversão daquele ponto; se o instante escolhido
já está no vídeo carregado, ele apenas pula (`currentTime`) e não abre outra
conversão. Com o vídeo tocando, o cursor anda junto.

Duas filas evitam derrubar o PC: no navegador, 4 miniaturas por vez, sempre a mais
próxima do cursor primeiro (as células que saem da tela desistem do pedido); no
servidor, 4 `ffmpeg` por vez (uma miniatura leva ~120 ms) e `503` quando a fila enche.

## O que o painel evita pedir

Cada foto do trilho de câmeras acorda o RTSP da câmera no PC e gasta dados do
celular, e o `/api/state` faz o servidor olhar o disco. Então: as fotos param
enquanto o HUD está escondido (ninguém olhando) ou a aba em segundo plano, e voltam
no mesmo instante em que você mexe; o `/api/state` também para com a aba oculta.

## Detalhes que vão ao ar junto

- `vercel.json` traz o **CSP**: o `img-src`/`media-src`/`connect-src` precisa citar o
  domínio do túnel, senão as miniaturas e o vídeo não carregam.
- O `<video>` ao vivo usa MSE por WebSocket; iPhone antigo (sem MSE) cai no HLS. A
  mídia (HLS, foto, miniatura) vai por um token curto no caminho da URL, porque o
  player nativo do iPhone não manda o cookie da sessão.
- Falar pela câmera exige HTTPS e permissão de microfone — daí o
  `Permissions-Policy: microphone=(self)`.
