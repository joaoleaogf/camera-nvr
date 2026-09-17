# camera-nvr · painel web

Controlador via navegador para o NVR: **iniciar/parar gravação**, configurar
**retenção** e **pasta destino**, gerenciar câmeras e **ver ao vivo**. É também o
novo *motor* de gravação — substitui os scripts `.cmd` (o próprio servidor Node
grava, reinicia câmeras que caem e aplica a retenção).

**Node.js puro, zero dependências npm** (só precisa do `ffmpeg`). Roda no
**Windows**, porque o WSL normalmente não enxerga a LAN das câmeras.

## Como rodar

```powershell
cd C:\CameraGravacoes\web
copy nvr.config.example.json nvr.config.json   # edite IP/usuário/senha das câmeras
node server.js
```

Abra **http://localhost:8080**.

`nvr.config.json` contém as senhas → está no `.gitignore`, nunca vai para o git.

## Iniciar junto com o Windows

```powershell
# modo usuário (não precisa admin) — roda enquanto você está logado
powershell -ExecutionPolicy Bypass -File .\install-web.ps1

# 24/7 de verdade (antes do login) — PowerShell como Administrador
powershell -ExecutionPolicy Bypass -File .\install-web.ps1 -System
```

O `install-web.ps1` **remove as tarefas antigas** (`CameraRecorder`/`CameraCleanup`)
e registra a tarefa única **`CameraNVR`**, que sobe o servidor (que grava, limpa e
serve o painel).

## O que dá para fazer no painel

| Recurso | Onde |
|---|---|
| Iniciar / parar gravação (sync) | botões no topo |
| Retenção (dias) e pasta destino | Configurações |
| Duração do segmento, caminho do ffmpeg | Configurações |
| Senha do painel (opcional) | Configurações |
| Adicionar / editar / remover câmera | card da câmera / “Adicionar câmera” |
| Ver ao vivo (H.264 sob demanda) | botão “Ao vivo” no card / “Ver todas ao vivo” |
| Uso de disco, nº de arquivos, última gravação | cabeçalho / cards |
| Limpar antigos agora | Configurações |

## Como o “ao vivo” funciona

As câmeras entregam **H.265**, que o navegador não toca direto. Ao abrir “Ao vivo”,
o servidor transcodifica para **H.264 HLS** sob demanda e **encerra o ffmpeg sozinho**
~15 s depois que você fecha. A gravação continua em `copy` (sem recodificar) o tempo
todo. Latência ~2–4 s; o primeiro quadro leva ~3–6 s (mais em HD).

Cada qualidade tem **sua própria sessão** de transcodificação: dois clientes podem
assistir a mesma câmera em HD e SD ao mesmo tempo sem brigar pela mesma sessão.
Custo medido: **~1,5 núcleo por câmera em HD**; em SD (800×448) é bem menor — prefira
SD quando estiver vendo várias ao mesmo tempo.

## O player

Um player só, em dois formatos, com **até 4 câmeras lado a lado**:

- **Teatro** — ocupa a tela toda.
- **Mini** — janelinha flutuante, **arrastável e redimensionável**, que fica por cima
  do painel; dá para mexer nas configurações enquanto assiste. Posição e tamanho
  ficam salvos.

Controles:

| Ação | Como |
|---|---|
| Abrir / fechar uma câmera | botão no card, ou os *chips* na barra do player |
| Abrir todas de uma vez | “Ver todas ao vivo” |
| Alternar teatro ↔ mini | botão **Mini/Teatro** ou tecla **T** |
| Tela cheia | botão **⛶** ou tecla **F** |
| Preencher (corta bordas em vez de deixar barra preta) | botão **Preencher** ou tecla **P** |
| Só uma câmera (solo) | **duplo clique** no vídeo, ou o **⤢** da tile |
| Qualidade por câmera | botões **SD** / **HD** na tile |
| Fechar o player | **✕** ou **Esc** |

Se o stream congelar ou cair, a tile reconecta sozinha (e mostra “sem sinal · clique
para tentar de novo” quando desiste).

### Link direto (monitor de parede)

O player abre pela URL, útil para deixar num segundo monitor:

```
http://IP-DO-PC:8080/#live=cam1_239,cam2_251&mode=theater&fill=1
```

`live` = ids das câmeras separados por vírgula · `mode` = `theater` ou `mini` ·
`fill=1` = preencher a tela.

## Modelos de câmera

No cadastro da câmera, **Modelo** define a URL RTSP e o transporte:

| Modelo | Usuário / senha | URL (HD · SD) | Transporte |
|---|---|---|---|
| Xiongmai / iCSee (padrão) | senha do dispositivo no iCSee | `.../user=U_password=S_channel=1_stream=0.sdp?real_stream` · `stream=1` | TCP |
| Yoosee | `admin` + senha do **NVR** ativado no app | `rtsp://admin:S@IP:554/onvif1` · `/onvif2` | UDP (TCP não funciona) |

### Controles por modelo

| | Mover (PTZ) | Luz branca | Volume | Falar | Reiniciar |
|---|---|---|---|---|---|
| Xiongmai (DVRIP, porta 34567) | ✅ | ✅ | ✅ | ✅ | ✅ |
| Yoosee (ONVIF) | ✅ | — | — | — | ✅ |

A Yoosee não fala DVRIP; o movimento vai por **ONVIF**, o mesmo modo “NVR/ONVIF”
do app que libera o RTSP. A porta do serviço varia por firmware, então o servidor
procura sozinho (5000, 8899, 80, 8080, 2020, 8000) e guarda o que achou. Se a
câmera estiver fora do ar ou com o modo ONVIF desligado, o painel diz qual dos dois é.

### D-pad invertido

Várias câmeras respondem ao contrário do desenho (↑ desce, ← vai para a direita),
seja por firmware ou por estarem montadas de cabeça para baixo. Cada câmera tem
**Inverter esquerda/direita** e **Inverter cima/baixo** no cadastro (`invertPan` e
`invertTilt` no `nvr.config.json`). O padrão vem do modelo — as **Xiongmai já vêm
invertidas**, as Yoosee não —; se a sua se comportar diferente, é só desmarcar.

## API (resumo)

- `GET /api/state` — config, status de gravação, disco, resumo das gravações, logs
- `POST /api/sync/start` · `POST /api/sync/stop`
- `POST /api/settings` — retenção, espaço livre mínimo, pasta, segmento, ffmpeg, senha
- `POST /api/cameras` · `DELETE /api/cameras/:id`
- `GET /api/live/:id/:stream/stream.m3u8` — HLS ao vivo (`:stream` 0=HD, 1=SD;
  omitir usa o `liveStream` da câmera)
- `POST /api/cleanup` — aplica a retenção agora (idade + espaço) e limpa as miniaturas
- `GET /api/recordings/:id` — lista os arquivos com `startMs` (lido do nome) e
  `durationMs` (pelo mtime, limitado ao tamanho do segmento): é o que situa cada
  gravação na linha do tempo do painel
- `GET /api/recordings/:id/download?file=...`
- `GET /api/recordings/:id/play/:arquivo/:inicio/index.m3u8` — assiste a gravação: HLS H.264
  convertido sob demanda (GPU se `liveHardware: "cuda"`) a partir de `:inicio` segundos.
  A conversão é limitada a 4× tempo real (`-readrate`), com os primeiros 15 s sem freio
  para o playlist sair na hora: sem isso o ffmpeg convertia o resto do arquivo inteiro
  na frente do player — 73× tempo real, 463 MB de `.ts` em 25 s para assistir 10 s
- `GET /api/recordings/:id/thumb/:arquivo/:segundos` — um quadro JPEG (342x192) daquele
  instante, para a tira de quadros da linha do tempo. Fica guardado em
  `<pasta destino>\.thumbs\<camera>\<arquivo>\<segundos>.jpg` e a retenção apaga junto
  com a gravação. No máximo 2 `ffmpeg` por vez; com a fila cheia responde `503` e o
  painel pede de novo
- `GET /api/cameras/:id/snapshot?stream=0|1` — foto atual
- `GET /api/cameras/:id/controls` — o que a câmera suporta + luz e volume atuais
  (luz/volume só nas Xiongmai)
- `POST /api/cameras/:id/ptz` `{command, action: "start"|"stop"}` · `/light` `{mode, brightness}` ·
  `/volume` `{volume}` · `/reboot`
- WebSocket `/api/cameras/:id/live?stream=0|1` — ao vivo com áudio (MSE/WebRTC do go2rtc)
- WebSocket `/api/cameras/:id/talk` — microfone: envie PCM 16 bits, 8 kHz, mono → alto-falante

O ao vivo com áudio usa o **go2rtc** (`C:\CameraGravacoes\bin\go2rtc.exe`), iniciado pelo próprio
servidor com um `go2rtc.yaml` gerado a partir do `nvr.config.json` (fica fora do git). A API do
go2rtc escuta só em `127.0.0.1`; o acesso passa pelo login do painel. WebSockets só são aceitos da
mesma origem ou das origens em `allowedOrigins`.

## Retenção e espaço em disco

Duas travas, e vale a que apertar primeiro:

- **Idade**: apaga `.mkv` com mais de `retentionDays` dias (padrão 7).
- **Espaço** (`minFreeGB`, padrão 15): se o volume ficar com menos que isso livre,
  apaga as gravações **mais antigas de qualquer câmera** até folgar. A retenção por
  dias sozinha não protege de disco cheio — aqui, 3 câmeras a ~285 MB/h pedem ~48 GB
  para 7 dias — e quando o volume enche o ffmpeg simplesmente para de gravar. Perder
  a ponta velha do histórico custa menos que ficar sem gravar. O segmento que está
  sendo gravado nunca é apagado, e se o espaço livre não puder ser lido a guarda
  **não age** (um "0 livre" vindo de erro apagaria gravação boa). `0` desliga.

O espaço livre vem do `fs.statfs` (~2 ms). O PowerShell que fazia isso levava ~620 ms
e nascia um processo por consulta — e o painel consulta a cada 30 s, por aba aberta;
ele ficou só como reserva para Node < 18.15.

O cache de miniaturas tem teto em `thumbCacheMB` (padrão 512): acima dele caem as
menos recentes. Navegar no zoom de 15 s gera 240 quadros por hora de gravação, então
o caso comum é de poucos MB, mas o teto evita a surpresa.

## Se a gravação parar sozinha

Um `ffmpeg` que perde a câmera **sem** a conexão cair direito (PC suspenso, Wi-Fi da
câmera oscilando) fica pendurado para sempre: vivo, sem gravar nada, e por estar vivo
ninguém o substituía. Três travas cuidam disso:

- **Timeout de RTSP** (`-timeout 20s`): o ffmpeg desiste sozinho e sai com erro.
- **Watchdog**: o ffmpeg reporta progresso a cada segundo; 60 s sem nenhum sinal e o
  servidor o derruba e sobe outro.
- **Volta da suspensão**: um salto no relógio entre dois tiques de 15 s denuncia que o
  PC dormiu — a captura inteira (gravação + go2rtc) é religada na hora.

Câmera que não volta não vira tentativa infinita a cada 5 s: a espera cresce até 1 min.
Tudo isso aparece nos logs do painel (`[rec]`, `[sys]`).

Para religar tudo na mão (PowerShell **como Administrador**, porque a tarefa roda
como SYSTEM) — ele também mata `ffmpeg`/`go2rtc`/`cloudflared` órfãos e mostra o
último arquivo de cada câmera:

```powershell
powershell -ExecutionPolicy Bypass -File C:\CameraGravacoes\web\restart-nvr.ps1
```

## Acesso pelo celular / outra máquina

Por padrão o servidor escuta em todas as interfaces (porta `8080`). Para acessar de
outro aparelho na LAN, libere a porta no firewall do Windows (PowerShell **admin**):

```powershell
New-NetFirewallRule -DisplayName 'CameraNVR' -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
```

Depois acesse `http://IP-DO-PC:8080`. **Defina uma senha** no painel antes de expor.

## Segurança

- Senhas das câmeras ficam em `nvr.config.json` (texto puro, necessário para o RTSP),
  fora do git. Só quem acessa o Windows as vê.
- A senha do painel é opcional e vale para toda a LAN — use se for liberar no firewall.
- Não exponha este painel na internet sem uma camada extra (VPN/reverse proxy com TLS).
