$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$NodeExe = "C:\Users\Rai\.gemini\antigravity\scratch\.tools\node\node.exe"
if (-not (Test-Path $NodeExe)) { $NodeExe = "node" }

$GhDir = "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\GitHub.cli_Microsoft.Winget.Source_8wekyb3d8bbwe\bin"
$GitDir = "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Git.MinGit_Microsoft.Winget.Source_8wekyb3d8bbwe\cmd"
$env:PATH = "$GhDir;$GitDir;" + $env:PATH

$TmpDir = Join-Path $env:TEMP "wabi_prices_data_branch"
if (Test-Path $TmpDir) { Remove-Item -Recurse -Force $TmpDir }
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

$OutJson = Join-Path $TmpDir "prices.json"
& $NodeExe (Join-Path $RepoRoot "scripts\update-prices.mjs") $OutJson

# Also keep a fresh local copy in public/prices.json
Copy-Item -Force $OutJson (Join-Path $RepoRoot "public\prices.json")

Push-Location $TmpDir
try {
    git init -b prices-data | Out-Null
    git config user.name "xbbfox-99"
    git config user.email "thebestfor605@gmail.com"
    git remote add origin https://github.com/xbbfox-99/Assets.git
    git add prices.json
    git commit -m ("chore(prices): update market prices " + (Get-Date -Format "yyyy-MM-dd HH:mm")) | Out-Null
    git push --force origin prices-data
} finally {
    Pop-Location
    Remove-Item -Recurse -Force $TmpDir -ErrorAction SilentlyContinue
}
Write-Host "[OK] Published latest prices.json to prices-data branch!" -ForegroundColor Green
