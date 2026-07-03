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
| Ver ao vivo (H.264 sob demanda) | botão “Ao vivo” no card |
| Uso de disco, nº de arquivos, última gravação | cabeçalho / cards |
| Limpar antigos agora | Configurações |

## Como o “ao vivo” funciona

As câmeras entregam **H.265**, que o navegador não toca direto. Ao abrir “Ao vivo”,
o servidor transcodifica o **sub-stream** para **H.264 HLS** sob demanda e **encerra
o ffmpeg sozinho** ~15 s depois que você fecha. A gravação continua em `copy` (sem
recodificar) o tempo todo. Latência ~2–4 s.

## API (resumo)

- `GET /api/state` — config, status de gravação, disco, resumo das gravações, logs
- `POST /api/sync/start` · `POST /api/sync/stop`
- `POST /api/settings` — retenção, pasta, segmento, ffmpeg, senha
- `POST /api/cameras` · `DELETE /api/cameras/:id`
- `GET /api/live/:id/stream.m3u8` — HLS ao vivo (transcodifica sob demanda)
- `POST /api/cleanup` — aplica a retenção agora
- `GET /api/recordings/:id` · `GET /api/recordings/:id/download?file=...`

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
