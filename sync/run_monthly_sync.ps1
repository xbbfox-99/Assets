param(
    [string]$Month = (Get-Date -Format "yyyy-MM"),
    [switch]$DryRun,
    [switch]$LocalOnly
)

$ErrorActionPreference = "Stop"
$SyncDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Python = Join-Path $SyncDir ".venv\Scripts\python.exe"
$Script = Join-Path $SyncDir "sync_statements.py"

if (-not (Test-Path $Python)) {
    throw "Python venv not found at $Python. Please recreate sync\.venv."
}

$EnvFile = Join-Path $SyncDir ".env"
$Acc1 = ""
$Acc2 = ""
if (Test-Path $EnvFile) {
    Get-Content $EnvFile -Encoding UTF8 | ForEach-Object {
        if ($_ -match '^GMAIL_ACCOUNT_1=(.+)$') { $Acc1 = $Matches[1].Trim() }
        if ($_ -match '^GMAIL_ACCOUNT_2=(.+)$') { $Acc2 = $Matches[1].Trim() }
    }
}
if (-not $LocalOnly -and (-not $Acc1 -or -not $Acc2)) {
    throw "Please set GMAIL_ACCOUNT_1 and GMAIL_ACCOUNT_2 in sync\.env"
}

if (-not $LocalOnly) {
    Write-Host ">>> [1/3] Downloading statements from $Acc1 ($Month) ..." -ForegroundColor Cyan
    $env:AGY_ACCOUNT = $Acc1
    & $Python $Script --month $Month --account $Acc1 --download-only

    Write-Host ">>> [2/3] Downloading statements from $Acc2 ($Month) ..." -ForegroundColor Cyan
    $env:AGY_ACCOUNT = $Acc2
    & $Python $Script --month $Month --account $Acc2 --download-only
}

Write-Host ">>> [3/3] Decrypting locally, parsing balances, and syncing draft ($Month) ..." -ForegroundColor Green
$ArgsList = @($Script, "--month", $Month, "--local-only")
if ($DryRun) { $ArgsList += "--dry-run" }
& $Python @ArgsList
