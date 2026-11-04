# Run from an elevated PowerShell on the target server AFTER manual bootstrap.
[CmdletBinding()]
param(
    [ValidateRange(1024,65535)][int]$Port = 8080,
    [string]$ListenAddress = '0.0.0.0',
    [string]$DataDirectory = "$env:ProgramData\LabInventory",
    [switch]$BehindHttpsProxy,
    [string]$AllowedOrigins = ''
)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run as Administrator.' }
$node = (Get-Command node -ErrorAction Stop).Source
if ($node -like "$env:USERPROFILE\*") { throw 'Install Node machine-wide, not under a user profile, before registering startup.' }
& $node -e "require('node:sqlite')"
if ($LASTEXITCODE -ne 0) { throw 'Node with built-in SQLite support is required.' }
$root = Split-Path -Parent $PSScriptRoot
if ($root -like "$env:USERPROFILE\*") { throw 'Deploy into a dedicated machine folder (for example C:\LabInventory), not a user profile.' }
New-Item -ItemType Directory -Force -Path $DataDirectory | Out-Null
$db = Join-Path $DataDirectory 'inventory.db'
if (-not (Test-Path -LiteralPath $db)) { throw 'Bootstrap the administrator/database first; see docs/WINDOWS_SERVER.md.' }
# Fail closed: /inheritance:r removes inherited rules, not arbitrary explicit grants.
$allowedDataSids = @('S-1-5-18','S-1-5-32-544','S-1-5-19')
$dataPaths = @($DataDirectory) + @(Get-ChildItem -LiteralPath $DataDirectory -Recurse -Force | ForEach-Object FullName)
foreach ($entry in $dataPaths) {
    $acl = Get-Acl -LiteralPath $entry
    foreach ($accessRule in $acl.Access) {
        if ($accessRule.IsInherited) { continue }
        try { $sid = $accessRule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value }
        catch { throw "Cannot identify an explicit ACL entry on $entry" }
        if ($sid -notin $allowedDataSids) { throw 'Data directory has unexpected explicit ACL entries; inspect and secure it manually before installing.' }
    }
}
# Check executable files and their parent folders too: a writable inherited ACE
# is just as dangerous as an explicit one for code loaded by the task.
$appPaths = @($root) + @(Get-ChildItem -LiteralPath $root -Recurse -Force | Where-Object { $_.FullName -notmatch '[\\/][.]git([\\/]|$)' } | ForEach-Object FullName)
foreach ($entry in $appPaths) {
    $acl = Get-Acl -LiteralPath $entry
    foreach ($accessRule in $acl.Access) {
        if ($accessRule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) { continue }
        if (($accessRule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Write) -eq 0 -and
            ($accessRule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Delete) -eq 0 -and
            ($accessRule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ChangePermissions) -eq 0) { continue }
        try { $sid = $accessRule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value }
        catch { throw "Cannot identify a writable ACL entry on $entry" }
        if ($sid -notin @('S-1-5-18','S-1-5-32-544')) { throw 'Application directory has unexpected writable ACL entries; secure deployment files manually before installing.' }
    }
}
$config = Join-Path $DataDirectory 'config.json'
if (Test-Path -LiteralPath $config) { throw 'Configuration exists; update it deliberately instead of overwriting it.' }
@{ host = $ListenAddress; port = $Port; dbPath = $db; secureCookies = [bool]$BehindHttpsProxy; allowedOrigins = $AllowedOrigins } | ConvertTo-Json | Set-Content -LiteralPath $config -Encoding UTF8
# LocalService: read-only application files, writable local database directory.
& icacls.exe $root /grant '*S-1-5-19:(OI)(CI)RX' /T /Q | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Failed granting application read access.' }
& icacls.exe $DataDirectory /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-19:(OI)(CI)M' /T /Q | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Failed restricting data-directory access.' }
$launcher = Join-Path $PSScriptRoot 'Start-LabInventory.ps1'
$arguments = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "' + $launcher + '" -ConfigPath "' + $config + '"'
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument $arguments -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtStartup
$taskPrincipal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\LOCAL SERVICE' -LogonType ServiceAccount -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -MultipleInstances IgnoreNew
if (Get-ScheduledTask -TaskName 'LabInventory' -ErrorAction SilentlyContinue) { throw 'LabInventory task already exists; remove/update it deliberately.' }
Register-ScheduledTask -TaskName 'LabInventory' -Action $action -Trigger $trigger -Principal $taskPrincipal -Settings $settings -Description 'Lab Inventory LAN application' | Out-Null
if (-not $BehindHttpsProxy) {
    if (Get-NetFirewallRule -DisplayName 'Lab Inventory LAN' -ErrorAction SilentlyContinue) { throw 'Firewall rule already exists; inspect it before changing.' }
    New-NetFirewallRule -DisplayName 'Lab Inventory LAN' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -RemoteAddress LocalSubnet -Profile Domain,Private -Program $node | Out-Null
}
Start-ScheduledTask -TaskName 'LabInventory'
Write-Host 'Startup task registered. Verify /api/health locally and from a LAN client; inspect Task Scheduler if startup fails.'
