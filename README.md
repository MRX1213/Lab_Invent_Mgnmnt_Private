# Lab Inventory

Single-server lab inventory application for a local network. A Node.js server serves the responsive browser interface and authenticated JSON API; SQLite persists users, locations, groups, stock, requests, sessions, and audit records on the server's local disk.

## Features

- Account sign-in with Admin, Full-time Lab Worker, and Student Worker roles; blocked accounts cannot authenticate.
- Inventory search, filtering, creation, editing, stock adjustments, moving, and audit history.
- Spaces, locations, nested groups, low-stock thresholds, and out-of-stock summaries.
- Supply requests for new or existing items, with authorized approval/rejection and decision notes.
- Admin account management and self-service profile/password changes.
- Server-side authorization, HTTP-only sessions, CSRF checks, input validation, and optimistic stock updates.

## Quick start (local development)

Requires Node.js with built-in `node:sqlite` (Node 24.15+ recommended). No npm install is needed. On Windows, open PowerShell in the repository directory and run `./deploy/Run-Local.ps1`. The launcher also finds the bundled Hermes Node.js runtime if `node` is missing from your normal PowerShell PATH. It checks whether the database has an administrator account even when the file already exists; an empty first-run database triggers the admin email and masked password prompts (12–128 characters). Open `http://127.0.0.1:8080/` in a local browser. Ctrl+C stops the server; subsequent runs reuse `data/inventory.db` without prompting again. The database is ignored by Git. If script execution is disabled by your organization's policy, ask your administrator rather than weakening machine-wide policy.

Alternatively, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` securely for the **first launch** of a new database, then run `npm start`. The app defaults to `http://127.0.0.1:8080`. Protect credentials: avoid pasting real passwords into shell history. See [backend setup](server/README.md) for environment options and [Windows Server deployment](docs/WINDOWS_SERVER.md) for secure LAN operation.

Run the complete local test suite with `npm test`. Tests use the configured Hermes scratch directory as their temporary fixture location. The old database SQL script is a reference only; it is not the runtime schema and must not be executed against an existing database.

## Historical reference files

The `Front-end/` directory contains an earlier standalone prototype. It is **not served** by the Node application; `web/` is the active client. `Database/LabInventory.sql` is a reference only and is not used by the SQLite runtime. Do not run that script against an existing database. Once the required workflows and any applicable licensing obligations have been reviewed, the unused prototype can be removed from a future release.

## Operational boundaries

- Use HTTPS with an internal certificate for actual LAN accounts; HTTP is cleartext even inside a building.
- Keep the database on the server's local drive. Back it up with `node deploy/backup.js <database-path> <new-backup-path>`.
- Email/SMS password reset, notifications, legacy SQL Server import, and multi-server clustering are not implemented. Existing SQLite databases receive small idempotent startup migrations (for example seeded label updates and `groups.spaceId` backfill); unrelated legacy SQL schemas are still not imported automatically.
- Authenticated users record item use and lending from inventory; reviewers mark tool/device returns and compensated material payments; the Usage tracker summarizes quantities used, return durations, persisted low-stock intervals, and a UTC-grouped activity graph (given out vs returned vs reimbursed item quantities by day, ISO week, or month).
- Windows startup, firewall scope, permissions, and proxy configuration must be verified on the target server; local tests do not establish a deployed service.

See `Front-end/REQS_V2.md` and `Database/REQS.txt` for the requirements used to design the workflows. Consult the included license files before redistributing this repository.
