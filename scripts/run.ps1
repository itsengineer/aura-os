<#
.SYNOPSIS
  Run the AURA source locally (development; no packaging / no compilation).

.DESCRIPTION
  Launches the source tree (src\) directly with the Electron runtime installed
  from npm (node_modules\electron\dist\electron.exe). Nothing is compiled and
  no binaries are copied from the original ARIAL installation.

  By default the app runs in its built-in local relay mode
  (AURA_USE_LOCAL_RELAY=1): the Remote coordinator starts
  services/free-relay/server.js and the source's own FreeTunnelManager
  (Cloudflare quick tunnel via cloudflared when available, LAN URL fallback
  otherwise).

  DEVELOPMENT ONLY: this script isolates app data in .data\userdata
  (--user-data-dir) so a source run does not collide with an installed AURA.
  The product/release build NEVER uses the .data sandbox; an installed or
  packaged AURA uses the standard %APPDATA%\AURA directory.

.PARAMETER DryRun
  Start the app with --dry-run (boots, shows window briefly, exits 0). Used for
  smoke testing.

.PARAMETER CloudOnly
  Only run the local cloud relay (src\tools\cloud-server.js) in the foreground.

.PARAMETER CloudPort
  Port for the local relay. Default 8787.

.PARAMETER RelayUrl
  Use an already-running relay URL instead of the embedded local relay.

.EXAMPLE
  .\scripts\run.ps1
  .\scripts\run.ps1 -DryRun
  .\scripts\run.ps1 -CloudOnly -CloudPort 8787
#>
[CmdletBinding()]
param(
  [switch]$DryRun,
  [switch]$CloudOnly,
  [int]$CloudPort = 8787,
  [string]$RelayUrl = '',
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$AppArgs = @()
)

$ErrorActionPreference = 'Stop'

$Root        = Split-Path -Parent $PSScriptRoot
$Src         = Join-Path $Root 'src'
$ElectronExe = Join-Path $Root 'node_modules\electron\dist\electron.exe'
$CloudJs     = Join-Path $Src 'tools\cloud-server.js'
$DataDir     = Join-Path $Root '.data'
$LogDir      = Join-Path $DataDir 'logs'
$AppOut      = Join-Path $LogDir 'app.out.log'
$AppErr      = Join-Path $LogDir 'app.err.log'

function Write-Step([string]$msg) { Write-Host "[run] $msg" -ForegroundColor Cyan }
function Write-Warn([string]$msg) { Write-Host "[run] $msg" -ForegroundColor Yellow }

New-Item -ItemType Directory -Force -Path $DataDir, $LogDir | Out-Null

if (-not (Test-Path -LiteralPath $Src)) { throw "Source folder not found: $Src" }
if (-not (Test-Path -LiteralPath $CloudJs)) { throw "Cloud server script not found: $CloudJs" }

# ---------------------------------------------------------------------------
# Cloud-only mode: run the local relay in the foreground (dev tool).
# ---------------------------------------------------------------------------
if ($CloudOnly) {
  Write-Step "Starting local cloud relay on port $CloudPort (Ctrl+C to stop)"
  & node $CloudJs --port $CloudPort
  exit $LASTEXITCODE
}

# ---------------------------------------------------------------------------
# Electron runtime comes from npm (devDependency in project root).
# ---------------------------------------------------------------------------
if (-not (Test-Path -LiteralPath $ElectronExe)) {
  throw "Electron runtime not found: $ElectronExe`nRun 'npm install' in $Root first (it installs electron 34.5.8)."
}

# ---------------------------------------------------------------------------
# Relay mode env (same env vars the source's Remote coordinator reads).
# ---------------------------------------------------------------------------
try {
  if ($RelayUrl) {
    $effectiveRelay = $RelayUrl.TrimEnd('/')
    $env:AURA_RELAY_URL = $effectiveRelay
    Remove-Item Env:AURA_USE_LOCAL_RELAY -ErrorAction SilentlyContinue
    Remove-Item Env:AURA_FREE_RELAY_PORT -ErrorAction SilentlyContinue
    Write-Step "Using external relay: $effectiveRelay"
  }
  else {
    # Source behaviour: embedded free-relay + quick tunnel (if cloudflared is available).
    $env:AURA_USE_LOCAL_RELAY = '1'
    $env:AURA_FREE_RELAY_PORT = "$CloudPort"
    Remove-Item Env:AURA_RELAY_URL -ErrorAction SilentlyContinue
    Write-Step "Local relay mode: http://127.0.0.1:$CloudPort (embedded free-relay + source tunnel logic)"
  }

  # -------------------------------------------------------------------------
  # DEV SANDBOX ONLY: pick a free companion-server port and isolate app data
  # in .data\userdata. The packaged/release app does not use this sandbox.
  # -------------------------------------------------------------------------
  $remotePort = 0
  foreach ($candidate in 5174..5204) {
    $listener = $null
    try {
      $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $candidate)
      $listener.Start()
      $remotePort = $candidate
      break
    }
    catch { }
    finally { if ($listener) { try { $listener.Stop() } catch { } } }
  }
  if ($remotePort -gt 0) { $env:AURA_REMOTE_PORT = "$remotePort" }
  else { Write-Warn "No free port found in 5174-5204 for AURA_REMOTE_PORT; leaving default." }

  $userDataDir = Join-Path $DataDir 'userdata'
  New-Item -ItemType Directory -Force -Path $userDataDir | Out-Null
  Write-Step "DEV sandbox | Companion server port: $remotePort | user data: $userDataDir"

  # -------------------------------------------------------------------------
  # Launch the source tree directly with Electron (no compilation, no asar).
  # -------------------------------------------------------------------------
  $argParts = @('"' + $Src + '"', '--user-data-dir="' + $userDataDir + '"')
  if ($DryRun) { $argParts += '--dry-run' }
  if ($AppArgs) {
    foreach ($a in $AppArgs) {
      if ($a -match '\s') { $argParts += '"' + $a + '"' } else { $argParts += $a }
    }
  }
  $argLine = $argParts -join ' '

  $env:ELECTRON_ENABLE_LOGGING = '1'
  Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue

  Write-Step "Launching source with Electron: $ElectronExe $argLine"
  Write-Step "Logs: $AppOut , $AppErr"

  $appProc = Start-Process -FilePath $ElectronExe -ArgumentList $argLine -WorkingDirectory $Src `
    -PassThru -RedirectStandardOutput $AppOut -RedirectStandardError $AppErr

  $exitCode = 0
  if ($DryRun) {
    Write-Step "Dry-run boot test (auto-exits) ..."
    if (-not $appProc.WaitForExit(90000)) {
      try { $appProc.Kill() } catch { }
      throw "Dry-run boot test timed out after 90s. Check $AppErr and .data\userdata\app_boot.log"
    }
    $appProc.Refresh()
    $exitCode = $appProc.ExitCode
    if ($null -eq $exitCode) { $exitCode = 0 }
    Write-Step "App exited with code $exitCode"
  }
  else {
    Write-Step "App is running. Close the AURA window (or press Ctrl+C) to stop."
    $appProc.WaitForExit()
    $appProc.Refresh()
    $exitCode = $appProc.ExitCode
    if ($null -eq $exitCode) { $exitCode = 0 }
    Write-Step "App exited with code $exitCode"
  }

  if ($exitCode -ne 0 -and (Test-Path -LiteralPath $AppErr)) {
    $tail = Get-Content -LiteralPath $AppErr -Tail 15 -ErrorAction SilentlyContinue
    if ($tail) { Write-Warn "Last stderr lines:`n$($tail -join "`n")" }
  }
  exit $exitCode
}
finally {
  # The embedded relay/tunnel is owned by the Electron app and stops with it.
}
