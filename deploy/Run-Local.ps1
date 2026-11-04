# Run locally in Windows PowerShell. Keep this terminal open while testing.
[CmdletBinding()]
param(
    [ValidateRange(1024,65535)][int]$Port = 8080,
    [string]$DataPath = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$command = Get-Command node -ErrorAction SilentlyContinue
$node = if ($command) { $command.Source } else { $null }
if (-not $node) {
    # Hermes ships a private Node runtime that may not be on a normal PowerShell PATH.
    $tools = Join-Path $env:LOCALAPPDATA 'hermes\tools'
    if (Test-Path -LiteralPath $tools) {
        $node = Get-ChildItem -LiteralPath $tools -Directory -Filter 'node-*' |
            Sort-Object Name -Descending |
            ForEach-Object { Join-Path $_.FullName 'node.exe' } |
            Where-Object { Test-Path -LiteralPath $_ } |
            Select-Object -First 1
    }
}
if (-not $node) { throw 'Node.js was not found on PATH or in the local Hermes tools folder. Install Node.js 24.15+ and reopen PowerShell.' }
& $node --check (Join-Path $root 'server/app.js')
if ($LASTEXITCODE -ne 0) { throw 'Node.js cannot load the server source.' }
if (-not $DataPath) { $DataPath = Join-Path $root 'data\inventory.db' }
$env:HOST = '127.0.0.1'
$env:PORT = [string]$Port
$env:DB_PATH = [System.IO.Path]::GetFullPath($DataPath)
$env:SECURE_COOKIES = 'false'
$userCountText = & $node (Join-Path $PSScriptRoot 'check-bootstrap.js') $env:DB_PATH
if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect the local database; it has not been changed.' }
$userCount = 0
if (-not [int]::TryParse($userCountText.Trim(),[ref]$userCount)) { throw 'Unexpected database inspection result.' }
if ($userCount -eq 0) {
    $env:ADMIN_EMAIL = Read-Host 'Initial admin email'
    $securePassword = Read-Host 'Initial admin password (12-128 characters)' -AsSecureString
    $env:ADMIN_PASSWORD = [System.Net.NetworkCredential]::new('', $securePassword).Password
}
Push-Location $root
try {
    Write-Host "Opening local lab inventory at http://127.0.0.1:$Port/ (Ctrl+C to stop)"
    & $node (Join-Path $root 'server/index.js')
    if ($LASTEXITCODE -ne 0) { throw 'Local lab inventory server failed.' }
} finally {
    Pop-Location
    Remove-Item Env:ADMIN_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:ADMIN_EMAIL -ErrorAction SilentlyContinue
    Remove-Item Env:DB_PATH -ErrorAction SilentlyContinue
    Remove-Item Env:HOST -ErrorAction SilentlyContinue
    Remove-Item Env:PORT -ErrorAction SilentlyContinue
    Remove-Item Env:SECURE_COOKIES -ErrorAction SilentlyContinue
    $securePassword = $null
}
