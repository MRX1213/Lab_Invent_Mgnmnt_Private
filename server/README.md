# Built-in Node backend

Requires Node 24+ with `node:sqlite`; no npm dependencies or install step.

## Run (bash)

```sh
ADMIN_EMAIL='you@example.edu' ADMIN_PASSWORD='a-unique-password-at-least-12-chars' npm start
```

Bootstrap credentials are required **only for a database with no users**. They are not reset on restart and are never logged. Avoid putting real credentials into shell history; inject environment variables from your deployment's secret manager instead.

Environment:

- `HOST`: `127.0.0.1` by default.
- `PORT`: `8080` by default; `0` chooses an ephemeral port.
- `DB_PATH`: `data/inventory.db` relative to working directory by default.
- `ADMIN_EMAIL`, `ADMIN_PASSWORD`: first-run account; passwords 12–128 characters.
- `SECURE_COOKIES=true`: required for HTTPS deployments. Behind TLS termination, set this explicitly; forwarded headers are not trusted.
- `ALLOWED_ORIGINS`: optional comma-separated exact externally configured origins. No wildcard matching or permissive CORS responses.

The server serves only supported assets under `web/`, never the repository root. `npm start` must be launched from the repository root (or supply an absolute database path). Web assets are resolved relative to the server module.

## Test

Set `TMPDIR` to a dedicated scratch directory, not the operating system temp directory, then run:

```sh
TMPDIR='C:/Users/andre/AppData/Local/hermes/cache/scratch' node --test tests/api.test.js
```

Tests use real HTTP sockets and isolated SQLite files and remove their fixtures. The CLI test launches a child Node process and exercises login. The static-asset test reads the actual `web/index.html` and `web/styles.css`.

## Application lifecycle and API

```js
import {createApp} from './server/app.js';
const {server, close} = createApp({dbPath, adminEmail, adminPassword});
server.listen(8080, '127.0.0.1');
// At shutdown:
await close();
```

`close()` first stops HTTP and drains active requests, then closes SQLite; it is safe to call after `server.close()` or repeatedly. Call it rather than closing only the HTTP server.

Login and `GET /api/auth/me` return `{user, csrfToken}`. Send the session cookie and `X-CSRF-Token` on every authenticated mutation. An Origin header, when present, must exactly match the request host/scheme or a configured origin. Public user objects never contain password data.

Primary endpoints:

- `GET /api/health`: unauthenticated readiness check; returns only `{ok:true}`.
- `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`.
- `POST /api/auth/password-reset`: always 503; email/SMS delivery is not implemented.
- `GET /api/bootstrap`: current user, seeded spaces/locations/groups, items, scoped requests, usage records, usage tracker aggregates (rankings, return history, low-stock intervals, scoped `activityEvents` with UTC metadata for charts), logs, dashboard; users included only for Admin.
- `POST /api/items`, `PUT /api/items/:id`, `DELETE /api/items/:id` with JSON `{version}` for stale-delete protection.
- `POST /api/items/:id/quantity`: `{delta, version, notes?}`. Item PUT also requires current `version`; stale writes return 409. Every successful item mutation is audited transactionally.
- `POST /api/locations`, `PUT /api/locations/:id`, `DELETE /api/locations/:id`.
- `POST /api/groups`, `PUT /api/groups/:id`, `DELETE /api/groups/:id`. Parents cannot be deleted while populated; cycles rejected.
- `POST /api/requests`: `{itemId, qty, reason}` or `{newItemName, qty, reason}`.
- `PATCH /api/requests/:id/decision`: `{status: 'Approved'|'Rejected', decisionNotes?}`. Admin/full-time only; pending requests only. Approval does not silently change stock.
- `POST /api/usage`: `{itemId, qty, usageType: 'material'|'tool'|'device', givenAt, expectedReturnAt?, compensation: 'Yes'|'No'|'N/A', compensationAmount?}`. All authenticated users submit on their own behalf; stock is decremented atomically with audit logging. Optional `Idempotency-Key` header replays the first successful response. Tools/devices require `expectedReturnAt`; materials require compensation (amount required when `Yes`). Timestamps are ISO 8601 in storage.
- `PATCH /api/usage/:id/return`: `{actualReturnAt}`. Admin/full-time only; open tool/device loans only; restocks once.
- `PATCH /api/usage/:id/paid`: `{}`. Admin/full-time only; open compensated material uses only.
- Admin-only `GET/POST /api/users`, `PUT/DELETE /api/users/:id`. PUT may reset `password`; delete deactivates, preserves audit and reserves email. Last active Admin cannot be disabled/demoted/deleted.
- `PUT /api/profile`: firstName, lastName, email, phone only.
- `POST /api/profile/password`: `{currentPassword, newPassword}`; revokes all sessions, including the caller's.

All authenticated roles can mutate inventory, locations and groups, as required. Students see only their requests, usage records, and corresponding dashboard counts. Requests snapshot an existing item's name so deletion does not erase its identity. Inventory logs retain user attribution; deleted item foreign keys become null. The web UI displays timestamps as `dd/mm/yyyy HH:mm` while the API stores ISO 8601 strings.

Numbers must be JSON integers, not numeric strings; quantities are bounded to 0–1,000,000,000. Unknown body fields are rejected. Errors are JSON `{error}` with no stack trace or SQL text. Bodies are limited to 64 KiB.

## Deployment limits

Use HTTPS outside localhost, protect database files and backups, and run one application process per database. SQLite WAL and transactions provide durability and optimistic write protection. Login throttling is process-local: 10 failures per IP/email and 30 per IP in 15 minutes; use a shared edge limiter before scaling horizontally. Scrypt is deliberately synchronous in this dependency-free, small-lab server; put request/concurrency limits at the reverse proxy for internet exposure. Sessions expire after eight hours. Existing SQLite files opened by this server receive idempotent startup migrations for the current app schema (for example `groups.spaceId` and seeded label updates). There is no import path from unrelated legacy SQL Server schemas. Self-service password delivery and notifications remain explicitly unconfigured.
