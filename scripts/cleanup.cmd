@echo off
rem Retencao: apaga MKV com mais de RETENTION_DAYS em cada subpasta de camera.
call "%~dp0..\config.cmd" 2>nul || exit /b 1
if "%RETENTION_DAYS%"=="" set "RETENTION_DAYS=7"
for /d %%D in ("%OUT_BASE%\*") do forfiles /p "%%~fD" /m *.mkv /d -%RETENTION_DAYS% /c "cmd /c del @path" 2>nul
