# bump-version.ps1 - Update Elodyne version across all config files.
#
# Usage:
#   .\scripts\bump-version.ps1 0.2.0
#   .\scripts\bump-version.ps1 0.2.0-3
#
# ⚠  MSI CONSTRAINT: The Windows installer (WiX) only accepts numeric pre-release
#    identifiers. Use "0.2.0-3" (not "0.2.0-beta.3").
#    The git tag and GitHub release title can still say "v0.2.0-beta.3".
#
# Files updated:
#   src-tauri/Cargo.toml   ← Tauri app version (source of truth for installer)
#   Cargo.toml             ← Workspace version (elodyne-core, elodyne-memory)
#   package.json           ← npm package version (cosmetic sync)
#
# After running, commit and tag:
#   git add -A
#   git commit -m "chore: bump version to $version"
#   git tag v$version          # tag can use the friendly name, e.g. v0.2.0-beta.3
#   git push && git push --tags

param(
    [Parameter(Mandatory=$true)]
    [string]$Version
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent

# Validate semver format; pre-release must be numeric-only (WiX MSI requirement)
if ($Version -notmatch '^\d+\.\d+\.\d+(-\d+)?$') {
    Write-Error "Invalid version format. Expected: 1.2.3 or 1.2.3-3 (numeric pre-release only — WiX MSI constraint)"
    exit 1
}

Write-Host ""
Write-Host "  Bumping Elodyne to v$Version" -ForegroundColor Cyan
Write-Host "  -----------------------------------------" -ForegroundColor DarkGray
Write-Host ""

# ── 1. src-tauri/Cargo.toml ─────────────────────────────────────────────────
$tauriCargo = Join-Path $root "src-tauri\Cargo.toml"
$content    = Get-Content $tauriCargo -Raw
$updated    = $content -replace '(?m)^version = "[\w\.\-]+"', "version = `"$Version`""
Set-Content $tauriCargo $updated -NoNewline
Write-Host "  OK  src-tauri/Cargo.toml" -ForegroundColor Green

# ── 2. Cargo.toml (workspace) ────────────────────────────────────────────────
$wsCargo = Join-Path $root "Cargo.toml"
$content  = Get-Content $wsCargo -Raw
# Only replace the version under [workspace.package], not in dependency strings
$updated  = $content -replace '(?ms)(\[workspace\.package\].*?^version = ")[\w\.\-]+"', "`${1}$Version`""
Set-Content $wsCargo $updated -NoNewline
Write-Host "  OK  Cargo.toml (workspace)" -ForegroundColor Green

# ── 3. package.json ──────────────────────────────────────────────────────────
$pkgJson = Join-Path $root "package.json"
$pkg     = Get-Content $pkgJson -Raw | ConvertFrom-Json
$pkg.version = $Version
$pkg | ConvertTo-Json -Depth 20 | Set-Content $pkgJson -NoNewline
Write-Host "  OK  package.json" -ForegroundColor Green

Write-Host ""
Write-Host "  Version set to v$Version" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Next steps:" -ForegroundColor Yellow
Write-Host "    git add -A"
Write-Host "    git commit -m `"chore: bump version to $Version`""
Write-Host "    git tag v$Version"
Write-Host "    git push origin main --tags"
Write-Host ""
Write-Host "  The GitHub Actions release workflow will start automatically." -ForegroundColor DarkGray
Write-Host ""
