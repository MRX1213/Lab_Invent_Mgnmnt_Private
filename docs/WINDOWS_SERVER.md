# Windows Server and LAN operation

## Deployment model

One Node.js process serves both the browser application and JSON API from the same origin. SQLite is stored on the server's **local disk**. Browsers never open the database. Do not put the database in an SMB share, OneDrive, or a synchronized folder. This design targets a modest single-server lab workload, not multiple application servers sharing a file.

Use a current supported Node.js release with built-in `node:sqlite` and `backup` support (Node 24.15+ recommended); the development machine was verified using Node 26.7. No npm package installation or internet connection is needed to run the app. Do not execute the legacy `Database/LabInventory.sql`: it is not the runtime schema and contains destructive reset commands. SQL Server deployment is not implemented by this configuration.

## Prepare the target server

1. Install Node **machine-wide** and verify `node -e "require('node:sqlite')"`.
2. Copy the application to a dedicated directory such as `C:\LabInventory`; keep application code read-only for its runtime identity. Do not deploy from a developer's user profile.
3. Reserve a stable server address or internal DNS name. Choose a non-conflicting TCP port (default 8080).
4. Bootstrap an administrator locally before exposing any LAN port. Do not use a default/shared password.

In PowerShell, from the application directory:

```powershell
New-Item -ItemType Directory -Force C:\ProgramData\LabInventory
$env:HOST = '127.0.0.1'
$env:PORT = '8080'
$env:DB_PATH = 'C:\ProgramData\LabInventory\inventory.db'
$env:ADMIN_EMAIL = Read-Host 'Initial administrator email'
$secret = Read-Host 'Initial administrator password (12+ characters)' -AsSecureString
$env:ADMIN_PASSWORD = [System.Net.NetworkCredential]::new('', $secret).Password
try { node server/index.js }
finally {
    Remove-Item Env:ADMIN_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:ADMIN_EMAIL -ErrorAction SilentlyContinue
    $secret = $null
}
```

Open `http://127.0.0.1:8080`, sign in, and confirm the administrator and seeded locations exist. Stop with Ctrl+C. Bootstrap credentials are only needed for an empty database. The password is briefly in the child-process environment during bootstrap, not saved in the project or config. Treat privileged local processes as trusted.

## Automatic startup

The installer must be reviewed and executed **on the actual server**, from elevated Windows PowerShell:

```powershell
.\deploy\Install-LabInventory.ps1 -Port 8080
```

It creates:

- Machine-local configuration at `C:\ProgramData\LabInventory\config.json`.
- A Task Scheduler startup task running as `NT AUTHORITY\LOCAL SERVICE`, not SYSTEM or an administrator.
- Read access to the application and modify access to the restricted data directory.
- A firewall rule limited to `LocalSubnet`, Domain/Private profiles, the Node executable and selected TCP port. Public network profiles are excluded.

The installer refuses existing configuration/tasks rather than overwriting them. It also fails closed if it finds unexpected explicit ACL grants on existing data or writable application ACLs; an administrator must inspect and secure those paths rather than trusting `/inheritance:r` to remove explicit entries. This may require staging the app in an administrator-managed directory before running the installer. It is not an atomic deployment manager: if a step fails, inspect created resources before retrying. Parent-folder ACLs still matter; verify that LocalService can traverse the chosen application path. `LOCAL SERVICE` means Windows' local built-in service identity, not a domain account.

The startup task runs continuously and restarts after failure; inspect Task Scheduler operational history and the task's last result for startup errors. Foreground diagnostics:

```powershell
Stop-ScheduledTask -TaskName LabInventory
.\deploy\Start-LabInventory.ps1
```

Stop the foreground process before restarting the task; never run two instances on the same port/database.

## TLS and LAN boundaries

**LAN traffic is not automatically private.** HTTP exposes passwords and session traffic to network observers. For real accounts, use an internal HTTPS certificate and an IIS/reverse-proxy TLS endpoint, and keep Node bound to loopback:

```powershell
.\deploy\Install-LabInventory.ps1 -ListenAddress 127.0.0.1 -BehindHttpsProxy -AllowedOrigins 'https://inventory.example.internal'
```

Replace the example origin with your actual internal origin. `-BehindHttpsProxy` sets Secure cookies and does not open Node's port in the firewall. Configure the proxy separately: forward the original Host, route `/` and `/api/` to the loopback Node address, disable caching authenticated responses, limit request sizes, and expose only HTTPS to Domain/Private LAN clients. Do not use wildcard origins or forward untrusted client-supplied proxy headers as authority. IIS, certificate enrollment, DNS, and remote firewall provisioning are not performed by these scripts.

Direct HTTP can be used for an isolated development network, with explicit acceptance of the cleartext risk; Secure cookies must be false in that mode or browsers cannot log in. Never port-forward the app to the public internet. If clients are on routed VLANs, `LocalSubnet` may intentionally deny them: an administrator must define approved subnets rather than changing the rule to Any.

## Verification on the target server

- Check `http://127.0.0.1:8080/api/health` (or the configured local port).
- Open the actual HTTPS/internal hostname from a **different LAN computer**.
- Create an item, change stock, reload, sign out/in, and confirm persistence.
- Verify a student cannot administer users or approve a request; verify a blocked user's existing session stops working.
- Reboot the server and repeat the health/login checks.
- Confirm the database, config, source files, and Git metadata are not exposed as web content.

Local automated tests do not substitute for these network, certificate, account-permission, and reboot checks.

## Backup and restore

Keep backups on restricted storage, preferably also transferred to a separate machine using an approved secure backup mechanism. Backups contain personal information and password hashes.

```powershell
node deploy/backup.js C:\ProgramData\LabInventory\inventory.db C:\RestrictedBackups\inventory-2026-11-03.db
```

The backup tool uses SQLite's consistent online backup API, performs `integrity_check`, and refuses to overwrite an existing destination. Windows backup ACLs must be managed by the operator; Unix-style chmod does not replace Windows ACLs. Schedule it under an identity with read access to the database and write access to the restricted backup directory. Monitor failures and test restores.

To restore: stop the startup task and all manual app processes, retain a backup of current data, restore a verified backup as the configured database file, remove only stale matching `-wal`/`-shm` files **while all connections are closed**, apply the data-directory ACLs, then start and test the application. Do not overwrite a live database or blindly copy only its main file while WAL writes are active.

## Deferred integrations

Email/SMS password-reset delivery requires a separately configured provider and is not represented by browser-generated codes. Use an authorized administrator password reset until delivery is implemented. Existing SQL Server data is not automatically migrated. Multi-server hosting and high-volume reporting should use a separately designed database deployment.
