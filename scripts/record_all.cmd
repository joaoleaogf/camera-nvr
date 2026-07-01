@echo off
rem =====================================================================
rem  Supervisor unico (processo de vida longa) do NVR.
rem  A cada 20s garante que cada camera do config.cmd tenha 1 ffmpeg vivo.
rem  E o alvo da Tarefa Agendada: fica rodando -> o Task Scheduler mantem
rem  a tarefa "Running" e nao encerra os ffmpeg (que rodam destacados).
rem =====================================================================
call "%~dp0..\config.cmd" 2>nul || (echo [ERRO] Falta config.cmd - copie de config.example.cmd & exit /b 1)
if not exist "%FFMPEG%" (echo [ERRO] ffmpeg nao encontrado em "%FFMPEG%" & exit /b 1)

:loop
if defined CAM1_IP call "%~dp0record_camera.cmd" "%CAM1_NAME%" "%CAM1_IP%" "%CAM1_USER%" "%CAM1_PASS%" "%CAM1_STREAM%"
if defined CAM2_IP call "%~dp0record_camera.cmd" "%CAM2_NAME%" "%CAM2_IP%" "%CAM2_USER%" "%CAM2_PASS%" "%CAM2_STREAM%"
if defined CAM3_IP call "%~dp0record_camera.cmd" "%CAM3_NAME%" "%CAM3_IP%" "%CAM3_USER%" "%CAM3_PASS%" "%CAM3_STREAM%"
timeout /t 20 /nobreak >nul
goto loop
