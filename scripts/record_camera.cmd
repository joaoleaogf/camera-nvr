@echo off
rem =====================================================================
rem  Garante que exista 1 ffmpeg gravando ESTA camera. Se nao houver,
rem  lanca um DESTACADO do console (imune a Ctrl+C / STATUS_CONTROL_C_EXIT).
rem  Chamado repetidamente por record_all.cmd (nao tem loop proprio).
rem
rem  Uso:  record_camera.cmd  NOME  IP  USUARIO  SENHA  STREAM
rem  Usa variaveis do config.cmd: FFMPEG OUT_BASE SEGMENT_SECONDS
rem =====================================================================
setlocal
set "NAME=%~1"
set "IP=%~2"
set "USR=%~3"
set "PSW=%~4"
set "STREAM=%~5"
if "%STREAM%"=="" set "STREAM=1"
if "%SEGMENT_SECONDS%"=="" set "SEGMENT_SECONDS=3600"

set "OUT=%OUT_BASE%\%NAME%"
if not exist "%OUT%" mkdir "%OUT%"
set "URL=rtsp://%USR%:%PSW%@%IP%:554/user=%USR%_password=%PSW%_channel=1_stream=%STREAM%.sdp?real_stream"

powershell -NoProfile -Command "if(-not (Get-CimInstance Win32_Process -Filter \"Name='ffmpeg.exe'\" | Where-Object { $_.CommandLine -like '*%NAME%*' })){ Start-Process -FilePath '%FFMPEG%' -WindowStyle Hidden -ArgumentList @('-rtsp_transport','tcp','-use_wallclock_as_timestamps','1','-i','%URL%','-map','0:v','-map','0:a?','-c:v','copy','-c:a','aac','-b:a','64k','-f','segment','-segment_time','%SEGMENT_SECONDS%','-reset_timestamps','1','-strftime','1','%OUT%\%%Y-%%m-%%d_%%H-%%M-%%S.mkv') }"
