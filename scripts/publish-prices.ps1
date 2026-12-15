# Legacy local helper — price updates now run automatically in the cloud via
# .github/workflows/update-prices.yml. This script can still be run manually if needed.
$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$NodeExe = if ($env:NODE_BIN) { $env:NODE_BIN } else { "node" }

$TmpDir = Join-Path $env:TEMP "wabi_prices_data_branch"
if (Test-Path $TmpDir) { Remove-Item -Recurse -Force $TmpDir }
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

$OutJson = Join-Path $TmpDir "prices.json"
& $NodeExe (Join-Path $RepoRoot "scripts\update-prices.mjs") $OutJson

# Also keep a fresh local copy in public/prices.json
Copy-Item -Force $OutJson (Join-Path $RepoRoot "public\prices.json")

$RemoteUrl = (git -C $RepoRoot remote get-url origin).Trim()
$GitUser = (git -C $RepoRoot config user.name).Trim()
$GitEmail = (git -C $RepoRoot config user.email).Trim()
if (-not $GitUser) { $GitUser = "github-actions[bot]" }
if (-not $GitEmail) { $GitEmail = "41898282+github-actions[bot]@users.noreply.github.com" }

Push-Location $TmpDir
try {
    git init -b prices-data | Out-Null
    git config user.name $GitUser
    git config user.email $GitEmail
    git remote add origin $RemoteUrl
    git add prices.json
    git commit -m ("chore(prices): update market prices " + (Get-Date -Format "yyyy-MM-dd HH:mm")) | Out-Null
    git push --force origin prices-data
} finally {
    Pop-Location
    Remove-Item -Recurse -Force $TmpDir -ErrorAction SilentlyContinue
}
Write-Host "[OK] Published latest prices.json to prices-data branch!" -ForegroundColor Green
