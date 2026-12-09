# start-app.ps1 — launch the Trolly Agent desktop app.
#
# WHY THIS EXISTS: the DeepSeek Harness process sets ELECTRON_RUN_AS_NODE=1
# for its own Electron runtime, and every child process inherits it. Electron
# treats that variable as "run as plain Node", so an app launched from a
# harness shell never opens a window — it just exits with a module error
# about the 'electron' module. The variable is UNSET here (not set to 0:
# Electron checks for a non-empty string, so "0" would still trigger it).
#
# Usage:  pwsh -File scripts/start-app.ps1

$ErrorActionPreference = 'Continue'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

$root = Split-Path -Parent $PSScriptRoot
Push-Location $root

$electron = Join-Path $root 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $electron)) {
  Write-Host "Electron binary not found at $electron — run 'npm install' first." -ForegroundColor Yellow
  Pop-Location
  exit 1
}

Write-Host 'Launching Trolly Agent...' -ForegroundColor Cyan
& $electron '.'
Pop-Location
