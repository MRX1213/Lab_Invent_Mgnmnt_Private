param([string]$ConfigPath = "$env:ProgramData\LabInventory\config.json")
$ErrorActionPreference = 'Stop'
$node = (Get-Command node -ErrorAction Stop).Source
& $node -e "require('node:sqlite')"
if ($LASTEXITCODE -ne 0) { throw 'Install Node.js 24.15 or newer with node:sqlite support.' }
if (-not (Test-Path -LiteralPath $ConfigPath)) { throw "Configuration not found: $ConfigPath" }
$config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
$root = Split-Path -Parent $PSScriptRoot
$env:HOST = [string]$config.host
$env:PORT = [string]$config.port
$env:DB_PATH = [string]$config.dbPath
$env:SECURE_COOKIES = if ($config.secureCookies) { 'true' } else { 'false' }
$env:ALLOWED_ORIGINS = [string]$config.allowedOrigins
# Initial administrator credentials are supplied by the operator only for bootstrap.
# They are deliberately not stored in config.json or command-line arguments.
Push-Location $root
try {
    & $node (Join-Path $root 'server/index.js')
    if ($LASTEXITCODE -ne 0) { throw "Lab Inventory exited with code $LASTEXITCODE" }
} finally { Pop-Location }
