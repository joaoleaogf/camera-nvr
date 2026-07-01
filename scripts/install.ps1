<#
  Registra as Tarefas Agendadas do NVR.

  Modo usuario (padrao, NAO precisa admin) - grava enquanto voce estiver logado:
      powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1

  Modo SYSTEM (precisa PowerShell como Administrador) - grava 24/7,
  inclusive antes do login:
      powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -System
#>
param([switch]$System)
$ErrorActionPreference = 'Stop'

$recorder = Join-Path $PSScriptRoot 'record_all.cmd'
$cleanup  = Join-Path $PSScriptRoot 'cleanup.cmd'

$set = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

if ($System) {
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $trigger   = New-ScheduledTaskTrigger -AtStartup
    Register-ScheduledTask -Force -TaskName 'CameraRecorder' `
        -Action (New-ScheduledTaskAction -Execute $recorder) `
        -Trigger $trigger -Principal $principal -Settings $set | Out-Null
} else {
    $u       = "$env:USERDOMAIN\$env:USERNAME"
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $u
    Register-ScheduledTask -Force -TaskName 'CameraRecorder' `
        -Action (New-ScheduledTaskAction -Execute $recorder) `
        -Trigger $trigger -User $u -Settings $set | Out-Null
}

Register-ScheduledTask -Force -TaskName 'CameraCleanup' `
    -Action (New-ScheduledTaskAction -Execute $cleanup) `
    -Trigger (New-ScheduledTaskTrigger -Daily -At 3am) `
    -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable) | Out-Null

Start-ScheduledTask -TaskName 'CameraRecorder'
Write-Host 'OK: tarefas CameraRecorder e CameraCleanup instaladas e iniciadas.'
