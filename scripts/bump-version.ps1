# bump-version.ps1 - Set Elodyne's version in every file that holds it, or check they agree.
#
# Usage:
#   .\scripts\bump-version.ps1 0.2.0                 # set the version everywhere
#   .\scripts\bump-version.ps1 -Check                # fail if the files disagree with each other
#   .\scripts\bump-version.ps1 -Check -Tag v0.2.0    # also fail if they disagree with a release tag
#
# Only stable versions (1.2.3) are accepted. There is no beta channel: a pre-release published
# on GitHub would become "latest" and reach every installed copy through the auto-updater.
# The release tag is always "v" + the version (v0.2.0), so the tag, the installer and the
# update manifest the app reads all say the same thing.
#
# Files kept in step:
#   src-tauri/Cargo.toml   <- the app's version: the installer and the updater's latest.json use it
#   Cargo.toml             <- workspace version (elodyne-core, elodyne-memory)
#   package.json, package-lock.json   <- npm package version
#   Cargo.lock, src-tauri/Cargo.lock  <- the entries of Elodyne's own crates
#
# After setting a version, commit and tag by hand:
#   git add src-tauri/Cargo.toml Cargo.toml package.json package-lock.json Cargo.lock src-tauri/Cargo.lock
#   git commit -m "chore: release 0.2.0"
#   git tag v0.2.0
#   git push && git push origin v0.2.0

param(
    [Parameter(Position = 0)]
    [string]$Version,
    [switch]$Check,
    [string]$Tag
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$VersionFormat = '^\d+\.\d+\.\d+$'

# Where each version lives: a label, a path and a regex whose group 1 is the version.
# The first match in the file is the one used.
$sources = @(
    @{ Label = "src-tauri/Cargo.toml"; Path = "src-tauri\Cargo.toml"; Pattern = '(?m)^version = "([^"]+)"' },
    @{ Label = "Cargo.toml (workspace)"; Path = "Cargo.toml"; Pattern = '(?ms)\[workspace\.package\].*?^version = "([^"]+)"' },
    @{ Label = "package.json"; Path = "package.json"; Pattern = '(?m)^\s*"version":\s*"([^"]+)"' },
    @{ Label = "package-lock.json"; Path = "package-lock.json"; Pattern = '(?s)\A\{\s*"name": "elodyne",\s*"version": "([^"]+)"' },
    @{ Label = "package-lock.json (root package)"; Path = "package-lock.json"; Pattern = '(?s)"packages": \{\s*"": \{\s*"name": "elodyne",\s*"version": "([^"]+)"' },
    @{ Label = "Cargo.lock (elodyne-core)"; Path = "Cargo.lock"; Pattern = '(?m)^name = "elodyne-core"\r?\nversion = "([^"]+)"' },
    @{ Label = "Cargo.lock (elodyne-memory)"; Path = "Cargo.lock"; Pattern = '(?m)^name = "elodyne-memory"\r?\nversion = "([^"]+)"' },
    @{ Label = "src-tauri/Cargo.lock (elodyne)"; Path = "src-tauri\Cargo.lock"; Pattern = '(?m)^name = "elodyne"\r?\nversion = "([^"]+)"' }
)

# The version the installer and the update manifest carry: what everything else is compared to.
$installerSource = $sources[0]

function Read-Text([string]$relativePath) {
    return [System.IO.File]::ReadAllText((Join-Path $root $relativePath), $utf8NoBom)
}

function Get-FoundVersion($source) {
    $match = [regex]::Match((Read-Text $source.Path), $source.Pattern)
    if (-not $match.Success) {
        Write-Host "  ERROR  could not find the version in $($source.Label)" -ForegroundColor Red
        exit 1
    }
    return $match.Groups[1].Value
}

# Replaces the version found by the pattern, leaving every other byte of the file as it was.
function Set-FoundVersion($source, [string]$newVersion) {
    $text = Read-Text $source.Path
    $match = [regex]::Match($text, $source.Pattern)
    if (-not $match.Success) {
        Write-Host "  ERROR  could not find the version in $($source.Label)" -ForegroundColor Red
        exit 1
    }
    $group = $match.Groups[1]
    $updated = $text.Substring(0, $group.Index) + $newVersion + $text.Substring($group.Index + $group.Length)
    [System.IO.File]::WriteAllText((Join-Path $root $source.Path), $updated, $utf8NoBom)
}

# ── Check mode ───────────────────────────────────────────────────────────────
if ($Check) {
    if ($Version) {
        Write-Host "  ERROR  -Check takes no version; use -Tag vX.Y.Z to compare with a release tag" -ForegroundColor Red
        exit 1
    }
    $expected = $null
    if ($Tag) {
        if ($Tag -cnotmatch '^v(.+)$') {
            Write-Host "  ERROR  tag '$Tag' must start with a lowercase 'v' (for example v0.2.0)" -ForegroundColor Red
            exit 1
        }
        $expected = $Matches[1]
    } else {
        $expected = Get-FoundVersion $installerSource
    }
    if ($expected -notmatch $VersionFormat) {
        Write-Host "  ERROR  '$expected' is not a valid version: only stable versions (1.2.3) are released" -ForegroundColor Red
        exit 1
    }

    $failed = $false
    foreach ($source in $sources) {
        $found = Get-FoundVersion $source
        if ($found -eq $expected) {
            Write-Host "  OK     $($source.Label): $found" -ForegroundColor Green
        } else {
            Write-Host "  FAIL   $($source.Label): $found (expected $expected)" -ForegroundColor Red
            $failed = $true
        }
    }
    if ($failed) {
        Write-Host ""
        Write-Host "  The versions disagree. Run: .\scripts\bump-version.ps1 $expected" -ForegroundColor Yellow
        exit 1
    }
    Write-Host ""
    Write-Host "  All versions agree: $expected" -ForegroundColor Cyan
    exit 0
}

# ── Set mode ─────────────────────────────────────────────────────────────────
if (-not $Version) {
    Write-Host "  ERROR  give a version (.\scripts\bump-version.ps1 0.2.0) or use -Check" -ForegroundColor Red
    exit 1
}
if ($Version -notmatch $VersionFormat) {
    Write-Host "  ERROR  invalid version '$Version'. Expected a stable version like 1.2.3 (no pre-release suffix: it would reach every user)" -ForegroundColor Red
    exit 1
}
if ($Tag) {
    Write-Host "  ERROR  -Tag is only used with -Check" -ForegroundColor Red
    exit 1
}

# Every place must be found before any is written: a file half rewritten is worse than none.
foreach ($source in $sources) {
    Get-FoundVersion $source | Out-Null
}

Write-Host ""
Write-Host "  Setting Elodyne to v$Version" -ForegroundColor Cyan
Write-Host "  -----------------------------------------" -ForegroundColor DarkGray
foreach ($source in $sources) {
    Set-FoundVersion $source $Version
    Write-Host "  OK  $($source.Label)" -ForegroundColor Green
}

Write-Host ""
Write-Host "  Next steps (nothing was committed):" -ForegroundColor Yellow
Write-Host "    git add src-tauri/Cargo.toml Cargo.toml package.json package-lock.json Cargo.lock src-tauri/Cargo.lock"
Write-Host "    git commit -m `"chore: release $Version`""
Write-Host "    git tag v$Version"
Write-Host "    git push && git push origin v$Version"
Write-Host ""
Write-Host "  The GitHub Actions release workflow starts when the tag is pushed." -ForegroundColor DarkGray
Write-Host ""
