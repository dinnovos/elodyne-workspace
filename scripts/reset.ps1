# reset.ps1 - Wipes all Elodyne data for a clean slate.
#
# Clears:
#   1. SurrealDB data     (~/.elodyne/core-db/)
#   2. Legacy SQLite/LanceDB files
#   3. Tauri WebView2 cache (%APPDATA%\com.dinnovos.elodyne\) - includes localStorage
#
# Usage:
#   .\scripts\reset.ps1
#   .\scripts\reset.ps1 -Force   # skip confirmation prompt

param(
    [switch]$Force
)

$ErrorActionPreference = "Stop"

# -- Paths --------------------------------------------------------------------

$elodyneHome = "$env:USERPROFILE\.elodyne"
$tauriData   = "$env:APPDATA\com.dinnovos.elodyne"

$targets = @(
    [PSCustomObject]@{ Path = "$elodyneHome\core-db";        Label = "SurrealDB data" },
    [PSCustomObject]@{ Path = "$elodyneHome\lancedb";        Label = "LanceDB legacy" },
    [PSCustomObject]@{ Path = "$elodyneHome\elodyne.db";     Label = "SQLite legacy (elodyne.db)" },
    [PSCustomObject]@{ Path = "$elodyneHome\elodyne.db-shm"; Label = "SQLite WAL shm" },
    [PSCustomObject]@{ Path = "$elodyneHome\elodyne.db-wal"; Label = "SQLite WAL" },
    [PSCustomObject]@{ Path = "$elodyneHome\decay.db";       Label = "SQLite legacy (decay.db)" },
    [PSCustomObject]@{ Path = $tauriData;                    Label = "Tauri cache + localStorage" }
)

# -- Header -------------------------------------------------------------------

Write-Host ""
Write-Host "  Elodyne Reset" -ForegroundColor Cyan
Write-Host "  -----------------------------------------" -ForegroundColor DarkGray
Write-Host ""

$existing = $targets | Where-Object { Test-Path $_.Path }

if ($existing.Count -eq 0) {
    Write-Host "  Nothing to clean - already empty." -ForegroundColor Green
    exit 0
}

Write-Host "  Will delete:" -ForegroundColor Yellow
foreach ($t in $existing) {
    Write-Host "    - $($t.Label)" -ForegroundColor DarkGray
    Write-Host "      $($t.Path)" -ForegroundColor DarkGray
}
Write-Host ""

# -- Confirm ------------------------------------------------------------------

if (-not $Force) {
    $answer = Read-Host "  Continue? [y/N]"
    if ($answer -notmatch '^[yYsS]$') {
        Write-Host "  Cancelled." -ForegroundColor DarkGray
        exit 0
    }
}

# -- Kill running process -----------------------------------------------------

$procs = Get-Process -Name "elodyne*","elodyne-core*" -ErrorAction SilentlyContinue
if ($procs) {
    Write-Host ""
    Write-Host "  Stopping Elodyne processes..." -ForegroundColor Yellow
    $procs | Stop-Process -Force
    Start-Sleep -Milliseconds 500
}

# -- Delete -------------------------------------------------------------------

Write-Host ""
foreach ($t in $existing) {
    if (Test-Path $t.Path) {
        Remove-Item -Recurse -Force $t.Path
        Write-Host "  OK $($t.Label)" -ForegroundColor Green
    }
}

Write-Host ""
Write-Host "  Done. Elodyne is clean." -ForegroundColor Cyan
Write-Host "  Start the server and app to see the onboarding wizard." -ForegroundColor DarkGray
Write-Host ""
