@echo off
rem =====================================================================
rem  Copie este arquivo para  config.cmd  e ajuste os valores.
rem  IMPORTANTE: config.cmd contem as SENHAS e NAO vai para o git.
rem =====================================================================

rem Onde salvar gravacoes e onde esta o ffmpeg/ffplay
set "OUT_BASE=C:\CameraGravacoes"
set "FFMPEG=C:\CameraGravacoes\bin\ffmpeg.exe"
set "FFPLAY=C:\CameraGravacoes\bin\ffplay.exe"

rem Retencao (dias) e tamanho de cada arquivo (segundos; 3600 = 1h)
set "RETENTION_DAYS=7"
set "SEGMENT_SECONDS=3600"

rem =====================================================================
rem  Cameras (ate 3). Credenciais sao POR CAMERA (usuario/senha do iCSee).
rem  Use nomes DISTINTOS (viram a subpasta das gravacoes).
rem  stream: 0 = HD (principal) | 1 = SD (sub)
rem =====================================================================
set "CAM1_NAME=cam1"
set "CAM1_IP=192.168.3.239"
set "CAM1_USER=admin"
set "CAM1_PASS=troque_aqui"
set "CAM1_STREAM=1"

rem set "CAM2_NAME=cam2"
rem set "CAM2_IP=192.168.3.251"
rem set "CAM2_USER=admin"
rem set "CAM2_PASS=troque_aqui"
rem set "CAM2_STREAM=1"

rem set "CAM3_NAME=cam3"
rem set "CAM3_IP=192.168.3.xxx"
rem set "CAM3_USER=admin"
rem set "CAM3_PASS=troque_aqui"
rem set "CAM3_STREAM=1"
