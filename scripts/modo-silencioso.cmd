@echo off
setlocal
title Modo Silencioso - NVR

REM ==================================================================
REM  Deixa o PC "apagado" (frio, quieto, tela desligada) SEM parar
REM  a gravacao das cameras.
REM
REM  Isto NAO e suspender. Este PC so tem S3 e Hibernacao (powercfg /a
REM  confirma que nao ha Modern Standby / S0ix). Nesses estados a CPU
REM  para, o ffmpeg morre e a gravacao para. Nao existe suspensao que
REM  mantenha a gravacao viva nesta maquina.
REM ==================================================================

echo.
echo [1/4] Travando o PC para nunca suspender/hibernar na tomada...
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
powercfg /change disk-timeout-ac 0

echo [2/4] Deixando a CPU descansar (menos calor = ventoinha lenta)...
REM O plano ativo estava com o estado MINIMO de desempenho em 100%%,
REM ou seja, o Ryzen ficava em clock cheio 24h por dia mesmo com o
REM ffmpeg em "copy" (que quase nao usa CPU). Era a maior fonte de calor.
powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMIN 5
powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMAX 40
REM Resfriamento passivo: baixa o clock antes de acelerar a ventoinha.
powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR SYSCOOLPOL 0 >nul 2>&1
powercfg /setactive SCHEME_CURRENT

echo [3/4] Conferindo se a gravacao continua viva...
tasklist /fi "imagename eq ffmpeg.exe" | find /i "ffmpeg.exe" >nul
if errorlevel 1 (
  echo       ATENCAO: nenhum ffmpeg rodando. A gravacao NAO esta ativa!
  echo       Rode scripts\record_all.cmd antes de apagar a tela.
  pause
) else (
  for /f %%A in ('tasklist /fi "imagename eq ffmpeg.exe" ^| find /c /i "ffmpeg.exe"') do echo       OK: %%A processo^(s^) ffmpeg gravando.
)

echo [4/4] Apagando o monitor em 3s (mexer o mouse religa)...
timeout /t 3 /nobreak >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0monitor-off.ps1"

endlocal
