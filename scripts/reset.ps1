# reset.ps1 - Wipes all Elodyne data for a clean slate.
#
# Clears:
#   1. SurrealDB data         (~/.elodyne/core-db/)
#   2. User settings          (~/.elodyne/elodyne-settings.json)
#   3. Legacy SQLite/LanceDB files
#   4. Tauri AppData          (%APPDATA%\com.dinnovos.elodyne\)      - desktop-layout.json
#   5. Tauri LocalAppData     (%LOCALAPPDATA%\com.dinnovos.elodyne\) - WebView2/localStorage
#
# Usage:
#   .\scripts\reset.ps1
#   .\scripts\reset.ps1 -Force   # skip confirmation prompt

param(
    [switch]$Force
)

$ErrorActionPreference = "Stop"

# -- Paths --------------------------------------------------------------------

$elodyneHome   = "$env:USERPROFILE\.elodyne"
$tauriAppData  = "$env:APPDATA\com.dinnovos.elodyne"
$tauriLocal    = "$env:LOCALAPPDATA\com.dinnovos.elodyne"

$targets = @(
    [PSCustomObject]@{ Path = "$elodyneHome\core-db";            Label = "SurrealDB data" },
    [PSCustomObject]@{ Path = "$elodyneHome\elodyne-settings.json"; Label = "User settings" },
    [PSCustomObject]@{ Path = "$elodyneHome\lancedb";            Label = "LanceDB legacy" },
    [PSCustomObject]@{ Path = "$elodyneHome\elodyne.db";         Label = "SQLite legacy (elodyne.db)" },
    [PSCustomObject]@{ Path = "$elodyneHome\elodyne.db-shm";     Label = "SQLite WAL shm" },
    [PSCustomObject]@{ Path = "$elodyneHome\elodyne.db-wal";     Label = "SQLite WAL" },
    [PSCustomObject]@{ Path = "$elodyneHome\decay.db";           Label = "SQLite legacy (decay.db)" },
    [PSCustomObject]@{ Path = "$elodyneHome\mcp-config.json";   Label = "MCP config (regenerated on startup)" },
    [PSCustomObject]@{ Path = $tauriAppData;                     Label = "Tauri AppData (layout)" },
    [PSCustomObject]@{ Path = $tauriLocal;                       Label = "Tauri LocalAppData (localStorage/WebView2)" }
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

# -- API reset (wipes DB without needing to kill the process) -----------------

$apiResetOk = $false
Write-Host ""
Write-Host "  Attempting live DB reset via API..." -ForegroundColor Yellow
try {
    $resp = Invoke-RestMethod -Method Post -Uri "http://localhost:3335/api/v1/admin/reset" `
                              -TimeoutSec 5 -ErrorAction Stop
    Write-Host "    DB wiped: $($resp.total) records deleted" -ForegroundColor Green
    $apiResetOk = $true
} catch {
    Write-Host "    Server not reachable - will delete files instead" -ForegroundColor DarkGray
}

# -- Kill running processes ---------------------------------------------------

Write-Host ""
Write-Host "  Stopping Elodyne processes..." -ForegroundColor Yellow

# Kill by name - Rust binaries replace hyphens with underscores on Windows.
$names = @("elodyne", "elodyne_core", "elodyne-core")
foreach ($name in $names) {
    $procs = Get-Process -Name $name -ErrorAction SilentlyContinue
    if ($procs) {
        $procs | Stop-Process -Force
        Write-Host "    Killed: $name ($($procs.Count))" -ForegroundColor DarkGray
    }
}

# Kill by port 3335 (catches any process holding the server port).
$portPids = netstat -ano 2>$null |
    Select-String "^\s+TCP\s+.*:3335\s+.*LISTENING" |
    ForEach-Object { ($_ -split '\s+')[-1] } |
    Select-Object -Unique
foreach ($portPid in $portPids) {
    if ($portPid -match '^\d+$') {
        Stop-Process -Id ([int]$portPid) -Force -ErrorAction SilentlyContinue
        Write-Host "    Killed PID $portPid (port 3335)" -ForegroundColor DarkGray
    }
}

# Wait for file handles to be released.
Start-Sleep -Milliseconds 1000

# -- Delete -------------------------------------------------------------------
#
# If the API reset succeeded, skip the SurrealDB files on disk.
# The API already cleared all tables (except users, intentionally) so the
# data is gone. Deleting the files would also destroy the user record,
# which causes the onboarding wizard to fire on next startup and recreate
# all the nodes we just cleared.
#
# Only delete the DB files when the server was unreachable (cold reset).

Write-Host ""
$failed = @()
foreach ($t in $existing) {
    if ($apiResetOk -and $t.Path -eq "$elodyneHome\core-db") {
        Write-Host "  SKIP $($t.Label) - API reset preserved user record" -ForegroundColor DarkGray
        continue
    }
    if (Test-Path $t.Path) {
        try {
            Remove-Item -Recurse -Force -ErrorAction Stop $t.Path
            Write-Host "  OK  $($t.Label)" -ForegroundColor Green
        } catch {
            Write-Host "  FAIL $($t.Label) - $_" -ForegroundColor Red
            $failed += $t
        }
    }
}

# -- Result -------------------------------------------------------------------

Write-Host ""
if ($failed.Count -gt 0) {
    Write-Host "  WARNING: some paths could not be deleted (process still running?):" -ForegroundColor Yellow
    foreach ($t in $failed) {
        Write-Host "    - $($t.Label)" -ForegroundColor Yellow
        Write-Host "      $($t.Path)" -ForegroundColor DarkGray
    }
    Write-Host ""
    Write-Host "  Stop those processes manually and re-run the script." -ForegroundColor Yellow
} else {
    Write-Host "  Done. Elodyne is clean." -ForegroundColor Cyan
    Write-Host "  Restart the server and app - data cleared, user preserved." -ForegroundColor DarkGray
}
Write-Host ""
