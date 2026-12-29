<#
.SYNOPSIS
  Build the AURA source from scratch and produce an NSIS installer.

.DESCRIPTION
  Uses electron-builder (npm devDependency in the project root) to package
  src\ into a complete Windows x64 application and build an NSIS installer:
      release\AURA-Setup-<version>.exe
  The unpacked app is left in release\win-unpacked\ for inspection.

  The product/release build NEVER uses or includes the dev .data sandbox.
  No binaries are copied from the original ARIAL installation: the Electron
  runtime (34.5.8) and NSIS toolchain are fetched by npm / electron-builder.
  Released installs use standard per-user app data (%APPDATA%\AURA).

.PARAMETER Clean
  Remove the previous release\ output before building.

.PARAMETER Dir
  Build only the unpacked app (release\win-unpacked), skip the NSIS installer.

.PARAMETER SkipInstall
  Do not run npm install if build tooling is missing (fail instead).

.EXAMPLE
  .\scripts\build.ps1
  .\scripts\build.ps1 -Clean
  .\scripts\build.ps1 -Dir
#>
[CmdletBinding()]
param(
  [switch]$Clean,
  [switch]$Dir,
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'

$Root        = Split-Path -Parent $PSScriptRoot
$Src         = Join-Path $Root 'src'
$Config      = Join-Path $Root 'electron-builder.yml'
$ReleaseDir  = Join-Path $Root 'release'

function Write-Step([string]$msg) { Write-Host "[build] $msg" -ForegroundColor Cyan }
function Write-Warn([string]$msg) { Write-Host "[build] $msg" -ForegroundColor Yellow }

if (-not (Test-Path -LiteralPath (Join-Path $Src 'package.json'))) { throw "Source package.json not found in $Src" }
if (-not (Test-Path -LiteralPath $Config)) { throw "electron-builder.yml not found: $Config" }

$node = Get-Command node -ErrorAction SilentlyContinue
$npm  = Get-Command npm -ErrorAction SilentlyContinue
if (-not $node -or -not $npm) { throw "Node.js and npm are required (node not found in PATH)." }
Write-Step "Node $(& node -v) | npm $(& npm -v)"

$appPkg = Get-Content -LiteralPath (Join-Path $Src 'package.json') -Raw | ConvertFrom-Json
$appName = if ($appPkg.productName) { $appPkg.productName } else { $appPkg.name }
$appVersion = $appPkg.version
Write-Step "Target: $appName $appVersion (product build: dev .data sandbox is not used)"

# ---------------------------------------------------------------------------
# 1. Build tooling (electron + electron-builder) in the project root.
# ---------------------------------------------------------------------------
$BuilderCmd = Join-Path $Root 'node_modules\.bin\electron-builder.cmd'
$ElectronExe = Join-Path $Root 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path -LiteralPath $BuilderCmd) -or -not (Test-Path -LiteralPath $ElectronExe)) {
  if ($SkipInstall) {
    throw "Build tooling missing ($BuilderCmd / $ElectronExe). Run 'npm install' in $Root or omit -SkipInstall."
  }
  Write-Step "Installing build tooling (electron 34.5.8 + electron-builder) ..."
  Push-Location $Root
  try {
    & npm install --no-audit --no-fund --loglevel=error
    $npmCode = $LASTEXITCODE
  } finally {
    Pop-Location
  }
  if ($npmCode -ne 0) { throw "npm install failed with exit code $npmCode" }
  if (-not (Test-Path -LiteralPath $BuilderCmd)) { throw "electron-builder still missing after npm install: $BuilderCmd" }
}

# ---------------------------------------------------------------------------
# 2. Optional clean.
# ---------------------------------------------------------------------------
if ($Clean -and (Test-Path -LiteralPath $ReleaseDir)) {
  Write-Step "Cleaning previous release output ..."
  Remove-Item -LiteralPath $ReleaseDir -Recurse -Force
}

# ---------------------------------------------------------------------------
# 3. Package with electron-builder (from source, no compiled inputs).
# ---------------------------------------------------------------------------
$builderArgs = @(
  '--projectDir', $Src,
  '--config', $Config,
  '--publish', 'never'
)
if ($Dir) { $builderArgs += '--dir' }

Write-Step "Running electron-builder $(if ($Dir) { '(--dir)' } else { '(NSIS installer)' }) ..."
Push-Location $Root
try {
  & $BuilderCmd @builderArgs
  $buildCode = $LASTEXITCODE
} finally {
  Pop-Location
}
if ($buildCode -ne 0) { throw "electron-builder failed with exit code $buildCode" }

# ---------------------------------------------------------------------------
# 4. Verify outputs.
# ---------------------------------------------------------------------------
$unpackedExe = Join-Path $ReleaseDir ("win-unpacked\{0}.exe" -f $appName)
if (-not (Test-Path -LiteralPath $unpackedExe)) {
  throw "Build finished but unpacked app not found: $unpackedExe"
}
Write-Step "Unpacked app: $unpackedExe"

if (-not $Dir) {
  $installer = Get-ChildItem -LiteralPath $ReleaseDir -Filter ("{0}-Setup-{1}*.exe" -f $appName, $appVersion) -File -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $installer) {
    throw "Build finished but NSIS installer was not found in $ReleaseDir"
  }
  $sizeMb = [Math]::Round($installer.Length / 1MB, 1)
  Write-Host ""
  Write-Host "[build] NSIS installer ready:" -ForegroundColor Green
  Write-Host "        $($installer.FullName) ($sizeMb MB)" -ForegroundColor Green
}
else {
  Write-Step "Unpacked build ready in $ReleaseDir\win-unpacked"
}
exit 0
