<#
.SYNOPSIS
    Instalador idempotente del Puente Liviano Zebra (:3099) al inicio de Windows en PcAlmacen.

.DESCRIPTION
    Registra una Tarea Programada (LAMDA-Zebra-PrintBridge) que inicia únicamente
    `scripts\lamdaPrintBridgeAgent.js` (sin bases de datos ni puertos 3000..3005, ~30 MB RAM)
    de forma oculta al iniciar sesión en Windows, con reinicio automático ante fallas.

.PARAMETER Estado
    Muestra el estado de la tarea programada, proceso activo y respuesta en vivo de 127.0.0.1:3099/status.

.PARAMETER Desinstalar
    Detiene el puente y elimina la tarea programada.

.PARAMETER RepoDir
    Ruta del repositorio productivo local (por defecto detecta la raíz del script actual).

.PARAMETER NodePath
    Ruta explícita a node.exe (por defecto se detecta automáticamente).

.PARAMETER TaskName
    Nombre de la tarea programada (por defecto: LAMDA-Zebra-PrintBridge).
#>
[CmdletBinding()]
param(
    [switch]$Desinstalar,
    [switch]$Estado,
    [string]$RepoDir = '',
    [string]$NodePath = '',
    [string]$TaskName = 'LAMDA-Zebra-PrintBridge'
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($RepoDir)) {
    $RepoDir = Split-Path -Parent $PSScriptRoot
}
$RepoDir = [System.IO.Path]::GetFullPath($RepoDir)

$AgentScript = Join-Path $RepoDir 'scripts\lamdaPrintBridgeAgent.js'
$VbsWrapper  = Join-Path $RepoDir 'scripts\iniciarPuenteZebraOculto.vbs'
$EnvFile     = Join-Path $RepoDir '.env'
$LogFile     = Join-Path $RepoDir 'logs\zebra-bridge.log'

function Resolve-NodeExecutable {
    param([string]$ExplicitPath)
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath) -and (Test-Path $ExplicitPath)) {
        return (Resolve-Path $ExplicitPath).Path
    }
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source)) {
        return $cmd.Source
    }
    foreach ($candidate in @('C:\Program Files\nodejs\node.exe', 'C:\Program Files (x86)\nodejs\node.exe')) {
        if (Test-Path $candidate) { return $candidate }
    }
    throw 'No se encontró node.exe en el sistema. Especificá -NodePath.'
}

function Get-BridgeProcesses {
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*lamdaPrintBridgeAgent.js*') -or
        ($_.Name -eq 'wscript.exe' -and $_.CommandLine -like '*iniciarPuenteZebraOculto.vbs*')
    }
}

function Get-BridgeStatusProbe {
    try {
        return Invoke-RestMethod -Uri 'http://127.0.0.1:3099/status' -TimeoutSec 2 -ErrorAction Stop
    } catch {
        return $null
    }
}

if ($Estado) {
    Write-Host '==================================================================' -ForegroundColor Cyan
    Write-Host "  ESTADO PUENTE ZEBRA (:3099) — $TaskName" -ForegroundColor Cyan
    Write-Host '==================================================================' -ForegroundColor Cyan
    Write-Host "Repositorio   : $RepoDir"

    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($task) {
        $taskInfo = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
        Write-Host "Tarea Windows : REGISTRADA (Estado: $($task.State), Último resultado: $($taskInfo.LastTaskResult))" -ForegroundColor Green
    } else {
        Write-Host 'Tarea Windows : NO INSTALADA' -ForegroundColor Yellow
    }

    $procs = @(Get-BridgeProcesses)
    if ($procs.Count -gt 0) {
        foreach ($p in $procs) {
            Write-Host "Proceso activo: $($p.Name) (PID $($p.ProcessId))" -ForegroundColor Green
        }
    } else {
        Write-Host 'Proceso activo: Ninguno corriendo' -ForegroundColor Yellow
    }

    $probe = Get-BridgeStatusProbe
    if ($probe -and $probe.ok) {
        Write-Host "Endpoint :3099: ONLINE (Impresora=$($probe.printerName) [$($probe.printerStatusText)], CloudPollerOk=$($probe.cloudPollerOk))" -ForegroundColor Green
        if ($probe.lastCloudError) {
            Write-Host "Último error  : $($probe.lastCloudError)" -ForegroundColor Red
        }
    } else {
        Write-Host 'Endpoint :3099: SIN RESPUESTA' -ForegroundColor Red
    }

    if (Test-Path $LogFile) {
        Write-Host "`nÚltimas líneas de logs\zebra-bridge.log:" -ForegroundColor DarkCyan
        Get-Content $LogFile -Tail 8 -ErrorAction SilentlyContinue
    }
    exit 0
}

if ($Desinstalar) {
    Write-Host "🧹 Desinstalando tarea '$TaskName' y deteniendo puente Zebra..." -ForegroundColor Yellow
    $existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($existingTask) {
        try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host "   ✅ Tarea '$TaskName' eliminada." -ForegroundColor Green
    } else {
        Write-Host "   ℹ️ La tarea '$TaskName' no estaba registrada." -ForegroundColor Gray
    }

    $procs = @(Get-BridgeProcesses)
    foreach ($p in $procs) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        Write-Host "   🛑 Proceso detenido: $($p.Name) (PID $($p.ProcessId))" -ForegroundColor Yellow
    }
    Write-Host '✅ Desinstalación completada.' -ForegroundColor Green
    exit 0
}

# --- MODO INSTALACIÓN IDEMPOTENTE ---
if (-not (Test-Path $AgentScript)) {
    throw "No se encontró el agente en '$AgentScript'."
}
if (-not (Test-Path $VbsWrapper)) {
    throw "No se encontró el wrapper oculto en '$VbsWrapper'."
}
if (-not (Test-Path $EnvFile)) {
    Write-Warning "No se encontró '$EnvFile'. Verificá que estés ejecutando el instalador dentro de la carpeta productiva de PcAlmacen."
}

$ResolvedNode = Resolve-NodeExecutable -ExplicitPath $NodePath
$CurrentUser = if ($env:USERDOMAIN) { "$($env:USERDOMAIN)\$($env:USERNAME)" } else { $env:USERNAME }

Write-Host '==================================================================' -ForegroundColor Cyan
Write-Host "  INSTALADOR PUENTE LIVIANO ZEBRA (:3099) — $TaskName" -ForegroundColor Cyan
Write-Host '==================================================================' -ForegroundColor Cyan
Write-Host "Repositorio : $RepoDir"
Write-Host "Node.exe    : $ResolvedNode"
Write-Host "Usuario     : $CurrentUser"
Write-Host 'Alcance     : Solo puente de hardware :3099 (0 BD, 0 puertos 3000..3005)'

$Action = New-ScheduledTaskAction `
    -Execute 'wscript.exe' `
    -Argument "//Nologo `"$VbsWrapper`"" `
    -WorkingDirectory $RepoDir

$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $CurrentUser

$Principal = New-ScheduledTaskPrincipal `
    -UserId $CurrentUser `
    -LogonType Interactive `
    -RunLevel Limited

$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew `
    -Hidden

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $Action `
    -Trigger $Trigger `
    -Principal $Principal `
    -Settings $Settings `
    -Description 'Puente liviano de impresora térmica Zebra (:3099) para LAMDA Cloud. No levanta PostgreSQL ni puertos 3000..3005.' `
    -Force | Out-Null

Write-Host "✅ Tarea programada '$TaskName' registrada/actualizada." -ForegroundColor Green

$alreadyAlive = Get-BridgeStatusProbe
if ($alreadyAlive -and $alreadyAlive.ok) {
    Write-Host 'ℹ️ El puerto 127.0.0.1:3099 ya estaba escuchando; no hace falta relanzar.' -ForegroundColor Cyan
} else {
    Write-Host '🚀 Iniciando tarea programada ahora...' -ForegroundColor Cyan
    Start-ScheduledTask -TaskName $TaskName
    $ready = $null
    for ($i = 0; $i -lt 10; $i++) {
        Start-Sleep -Milliseconds 400
        $ready = Get-BridgeStatusProbe
        if ($ready -and $ready.ok) { break }
    }
    if ($ready -and $ready.ok) {
        Write-Host "✅ Puente Zebra ONLINE en http://127.0.0.1:3099/status (Impresora=$($ready.printerName) [$($ready.printerStatusText)])" -ForegroundColor Green
    } else {
        Write-Warning "La tarea quedó registrada, pero 127.0.0.1:3099 no respondió en 4s. Revisá '$LogFile' o ejecutá con -Estado."
    }
}
