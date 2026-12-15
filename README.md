# camera-nvr

> **Quer montar na sua casa?** O passo a passo completo — câmeras, gravação 24/7,
> alerta de pessoa, quem está em casa, acesso de fora e app no celular — está em
> **[docs/COMO-MONTAR.md](docs/COMO-MONTAR.md)**.

NVR caseiro para câmeras IP **Xiongmai / XMeye (app iCSee)** — firmware `H264DVR`,
vídeo **HEVC/H.265** via RTSP local. Grava 24/7 no PC com **ffmpeg**, em segmentos
`.mkv` de 1 hora, com **retenção automática** e **reinício automático** se a câmera cair.

Sem dependências além do ffmpeg. Feito para **Windows** (Tarefas Agendadas).

> **Painel web** (`web/`): há também um controlador via navegador — iniciar/parar
> gravação, configurar retenção e pasta destino, adicionar câmeras e **ver ao vivo**.
> Node.js puro (zero dependências npm). Veja [web/README.md](web/README.md).
>
> **Painel remoto** (`painel/`): o mesmo servidor, visto de fora de casa — site
> estático na Vercel pelo Cloudflare Tunnel, com ao vivo em tela cheia e uma linha
> do tempo de quadros para navegar nas gravações. Veja [painel/README.md](painel/README.md).
>
> **Alertas**: o servidor avisa quando aparece **gente** (alarme da câmera →
> confirmação por YOLO → zona → triagem), quando a câmera fica **cega**, e quem
> **chegou ou saiu de casa** (pelo celular no Wi-Fi, não por rosto). O aviso chega
> no celular por Web Push, com a foto e a pessoa circulada. A **triagem** decide o
> que merece virar alerta (confiança, tamanho da pessoa no quadro, permanência,
> teto por hora); o que ela deixa de fora continua gravado e fica em
> **Alertas → Tudo**, com o motivo. Veja
> [web/README.md](web/README.md#alertas-pessoa-detectada-e-quem-está-em-casa).

## Como funciona

- Um **supervisor** (`record_camera.cmd`) mantém exatamente **um** `ffmpeg` por câmera,
  lançado **destacado do console** (senão ele morre com `0xC000013A` /
  `STATUS_CONTROL_C_EXIT` quando algum console é fechado).
- O `ffmpeg` copia o vídeo sem recodificar (`-c:v copy`, quase 0% de CPU) e corta
  em arquivos por hora (`-f segment -segment_time 3600`, nome por data/hora).
- A cada 20s o supervisor verifica se o `ffmpeg` ainda está vivo; se caiu
  (queda/reboot da câmera), sobe outro.
- Uma tarefa diária (`cleanup.cmd`) apaga gravações com mais de `RETENTION_DAYS` dias.

## Requisitos

- Windows 10/11
- ffmpeg (inclui `ffplay`/`ffprobe`). Instale e copie para `bin/`:
  ```powershell
  winget install Gyan.FFmpeg
  ```
  Depois copie `ffmpeg.exe`, `ffplay.exe`, `ffprobe.exe` para `C:\CameraGravacoes\bin\`
  (ou ajuste `FFMPEG`/`FFPLAY` no `config.cmd`).

## Instalação

1. Copie o repositório para o Windows (ex.: `C:\CameraGravacoes`).
2. Crie sua configuração:
   ```cmd
   copy config.example.cmd config.cmd
   ```
   Edite `config.cmd` com **usuário, senha e IPs** das câmeras. (`config.cmd`
   está no `.gitignore` — a senha nunca vai para o git.)
3. Registre as tarefas:
   ```powershell
   # modo usuário (não precisa admin) — grava enquanto você está logado
   powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1

   # OU 24/7 de verdade (grava antes do login) — PowerShell como Administrador
   powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -System
   ```

Pronto. As gravações aparecem em `%OUT_BASE%\<nome_da_camera>\`.

## Licença

**AGPL-3.0.** O detector de pessoas usa o YOLO11 da Ultralytics, que é AGPL-3.0, e
o projeto acompanha. Na prática: pode usar, modificar e distribuir à vontade; se
você oferecer uma versão **modificada** para outras pessoas usarem pela rede,
precisa oferecer o código dela também (o painel já tem o link "Código-fonte" no
menu para isso). As versões até o commit `a088fcc` foram publicadas sob MIT e
continuam valendo assim para quem as pegou.

## Descobrir a URL RTSP / credenciais

- A senha é a **senha do dispositivo** no app **iCSee** (usuário `admin` por padrão),
  **não** a conta de nuvem/e-mail do app.
- Formato da URL destas câmeras:
  ```
  rtsp://USUARIO:SENHA@IP:554/user=USUARIO_password=SENHA_channel=1_stream=N.sdp?real_stream
  ```
  `stream=0` = HD (principal) · `stream=1` = SD (sub, menor).
- Para achar as câmeras na rede, procure a porta **554** aberta nos IPs da sua LAN.

### Câmeras Yoosee (só pelo painel web)

- Ative o **NVR** da câmera no app Yoosee e defina a senha. Usuário: `admin`.
- URL: `rtsp://admin:SENHA@IP:554/onvif1` (HD) · `/onvif2` (SD).
- Só aceitam RTSP via **UDP** (em TCP respondem `Nonmatching transport`).
- No painel, escolha **Modelo: Yoosee** ao adicionar a câmera.
- O mesmo modo NVR/ONVIF também dá o **controle de movimento** (PTZ por ONVIF).
  Luz, volume e microfone só existem nas Xiongmai.

## Ver ao vivo

```cmd
scripts\live.cmd            :: câmera 1 (CAM1) em HD
scripts\live.cmd 2          :: câmera 2 (CAM2) em HD
```

## Uso de disco (referência)

SD (~0,5 Mbps) ≈ **5 GB/dia por câmera**. HD (~2 Mbps) ≈ **21 GB/dia por câmera**.
Ex.: 2 câmeras em SD por 7 dias ≈ **70 GB**. Ajuste `RETENTION_DAYS` ao seu disco.

## Gerenciar

```powershell
Get-ScheduledTask CameraRecorder,CameraCleanup      # status
Start-ScheduledTask CameraRecorder                  # iniciar
Stop-ScheduledTask  CameraRecorder                  # parar (o ffmpeg pode seguir; veja abaixo)
Get-Process ffmpeg | Stop-Process -Force            # parar as gravações agora
```

## Observações de segurança

- A senha fica em **texto puro** no `config.cmd` (necessária para o RTSP). Só quem
  tem acesso ao Windows a vê. `config.cmd` **não** é versionado.
- Troque a senha padrão das câmeras no iCSee.

## Notas

- Testado com câmeras genéricas Xiongmai/XMeye (`Server: H264DVR 1.0`).
- Se roda WSL: o WSL costuma ficar atrás de NAT e **não enxerga a LAN** das câmeras;
  rode o ffmpeg no **Windows** (é o que estas tarefas fazem).
