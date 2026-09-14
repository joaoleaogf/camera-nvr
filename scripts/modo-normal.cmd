@echo off
setlocal
title Modo Normal - NVR

REM ==================================================================
REM  Desfaz o modo-silencioso.cmd: devolve desempenho total a CPU.
REM  A gravacao nao e afetada por nenhum dos dois modos.
REM ==================================================================

echo.
echo Devolvendo desempenho total a CPU...
powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMAX 100
powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMIN 5
powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR SYSCOOLPOL 1 >nul 2>&1
powercfg /setactive SCHEME_CURRENT

REM Obs: o plano vinha de fabrica com PROCTHROTTLEMIN=100 (clock travado
REM no maximo o tempo todo). Nao restauramos isso de proposito: min=5 nao
REM tira desempenho (o Ryzen sobe o clock em milissegundos) e evita que a
REM maquina fique fritando a toa. Se quiser mesmo o valor antigo:
REM   powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMIN 100

echo Mantendo suspensao desligada (a gravacao depende disso)...
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0

echo.
echo Pronto - modo normal.
endlocal
