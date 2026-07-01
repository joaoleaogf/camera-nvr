@echo off
rem Visualizacao AO VIVO (HD). Uso: live.cmd [N]  (N = numero da camera, padrao 1)
rem Fecha com a tecla Q ou no X da janela.
call "%~dp0..\config.cmd" 2>nul || (echo [ERRO] Falta config.cmd & pause & exit /b 1)
set "N=%~1"
if "%N%"=="" set "N=1"
call set "IP=%%CAM%N%_IP%%"
call set "USR=%%CAM%N%_USER%%"
call set "PSW=%%CAM%N%_PASS%%"
if "%IP%"=="" (echo [ERRO] Camera %N% nao definida no config.cmd & pause & exit /b 1)
"%FFPLAY%" -rtsp_transport tcp -fflags nobuffer -flags low_delay -framedrop -window_title "AO VIVO %IP% (Q sai)" -i "rtsp://%USR%:%PSW%@%IP%:554/user=%USR%_password=%PSW%_channel=1_stream=0.sdp?real_stream"
