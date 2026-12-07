# Server-manager HTTP & WebSocket API

Base URL: `http://127.0.0.1:8787`

All `/api/*` responses are JSON except the log download endpoint. Every API route requires the
`server-manager_session` cookie created by `POST /api/auth/login` except `POST /api/auth/login`,
`GET /api/health`, and `GET /api/ping`. Mutating requests with a cross-host `Origin` header are
rejected with `403`.

API routes are rate limited. The default is 300 requests per minute per IP. Login allows 8 attempts
per minute; uptime check and settings writes, uptime analytics, history, and log downloads have
stricter per-route limits. Exceeding a limit returns `429` with code `rate_limited`.

Errors use one shape:

```json
{
  "error": {
    "code": "git_dirty_worktree",
    "message": "The working tree has local changes. …",
    "details": { "files": [" M server.js"] }
  }
}
```

Common status codes: `400` validation, `401` no/expired session, `403` cross-origin,
`404` not found, `409` conflict/dirty tree/identity issue, `429` login rate limit,
`500` internal/deployment failure.

---

## Authentication

### `POST /api/auth/login`

Rate limited to 8 attempts/minute/IP.

```json
{ "username": "admin", "password": "your-password" }
```

Sets an httpOnly, SameSite=Strict, signed session cookie. Returns:

```json
{ "user": { "username": "admin" } }
```

### `GET /api/auth/me`

Requires auth. Returns the current operator.

### `POST /api/auth/logout`

Deletes the server-side session and clears the cookie.

Example:

```bash
curl -c cookies.txt -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"…"}' \
  http://127.0.0.1:8787/api/auth/login

curl -b cookies.txt http://127.0.0.1:8787/api/overview
```

---

## Overview and daemon

### `GET /api/health`

Public liveness probe.

```json
{ "status": "ok", "name": "Server-manager", "version": "0.1.0", "uptimeSeconds": 42 }
```

### `GET /api/overview`

Returns `OverviewResponse`:

```json
{
  "stats": {
    "totalProjects": 3,
    "runningProjects": 2,
    "stoppedProjects": 1,
    "crashedProjects": 0,
    "totalCpuPercent": 4.2,
    "totalMemoryBytes": 148832256,
    "memoryPercent": 33.1,
    "systemUptimeSeconds": 235123,
    "daemonUptimeSeconds": 621
  },
  "system": {
    "cpuUsagePercent": 12.4,
    "cpuCores": 8,
    "memoryUsedBytes": 5210000000,
    "memoryTotalBytes": 16700000000,
    "memoryPercent": 31.2,
    "loadAverage": [0.42, 0.31, 0.28],
    "uptimeSeconds": 235123,
    "platform": "Linux 6.12.1-arch1-1",
    "arch": "x64",
    "nodeVersion": "v22.12.0"
  },
  "daemon": {
    "status": "online",
    "pid": 1234,
    "version": "0.1.0",
    "startedAt": "2026-01-01T00:00:00.000Z",
    "uptimeSeconds": 621,
    "shutdownMode": "preserve",
    "host": "127.0.0.1",
    "port": 8787,
    "cpuPercent": 0.8,
    "memoryBytes": 96468992
  },
  "projects": [Project],
  "recentDeployments": [Deployment]
}
```

### `GET /api/daemon`

Returns the daemon object shown above.

### `GET /api/system`

Requires auth and is rate limited to 120 requests/minute. Returns the live System Monitor payload:
per-core CPU usage, CPU model and temperatures, memory statistics and RAM temperature sensors,
connected disks with usage and drive temperatures, local time/timezone, uptime, load average, and
DMI hardware identity.

---

## Projects

### `GET /api/projects`

Returns an array of `Project` objects in the user-defined display order (`sortOrder`, ties broken by
name).

```json
{
  "id": "uuid",
  "name": "My API",
  "slug": "my-api",
  "sourceType": "git",
  "repositoryUrl": "https://github.com/user/my-api.git",
  "branch": "main",
  "installDirectory": "/home/user/Server/my-api",
  "executions": [
    { "id": "uuid", "label": "Install", "command": "npm install", "runner": false },
    { "id": "uuid", "label": "Build", "command": "npm run build", "runner": false },
    { "id": "uuid", "label": "Start", "command": "npm start", "runner": true }
  ],
  "environmentVariables": { "API_KEY": "••••••••" },
  "port": 3000,
  "desiredState": "running",
  "restartPolicy": "on-failure",
  "maxRestarts": 5,
  "restartDelayMs": 2000,
  "stopTimeoutMs": 10000,
  "sortOrder": 0,
  "lastCommitHash": "abc123…",
  "lastCommitMessage": "feat: …",
  "lastDeployedAt": "2026-01-01T00:00:00.000Z",
  "createdAt": "…",
  "updatedAt": "…",
  "runtime": {
    "status": "running",
    "pid": 4321,
    "sessionId": "uuid",
    "startedAt": "…",
    "uptimeSeconds": 300,
    "cpuPercent": 1.4,
    "memoryBytes": 45000000,
    "processCount": 1,
    "restartCount": 0,
    "lastExitCode": null,
    "lastExitSignal": null,
    "autoRestartScheduled": false
  }
}
```

Environment values are **always masked**. Submit `••••••••` for an existing key to preserve its
stored value.

`executions` is the ordered deploy pipeline. During a deployment every entry with `runner: false`
runs once, top to bottom. The single entry with `runner: true` is the long-lived main process:
Server-manager starts it after all one-shot executions finish and supervises it (start/restart only
launch the runner; they do not rerun one-shot executions). Exactly one runner is required per
project. `workingDirectory` is optional and relative to the project root (for example `packages/api`);
the project root is used when omitted. Absolute paths and `..` traversal are rejected.

### `PUT /api/projects/order`

Persists the manual project order used by the Projects view (cards and table) and the Overview tab.
The body must list every project exactly once:

```json
{ "ids": ["uuid-1", "uuid-2", "uuid-3"] }
```

Returns the reordered array of `Project` objects. A list that no longer matches the server's project
set returns `409` so stale clients cannot drop or duplicate rows.

### `POST /api/projects`

```json
{
  "name": "My API",
  "sourceType": "git",
  "repositoryUrl": "https://github.com/user/my-api.git",
  "branch": "main",
  "installDirectory": "$HOME/Server/my-api",
  "executions": [
    { "label": "Install", "command": "npm install", "runner": false },
    { "label": "Build", "command": "npm run build", "workingDirectory": "packages/api", "runner": false },
    { "label": "Start", "command": "npm start", "workingDirectory": "packages/api", "runner": true }
  ],
  "environmentVariables": { "PORT": "3000" },
  "port": 3000,
  "restartPolicy": "on-failure",
  "maxRestarts": 5,
  "restartDelayMs": 2000,
  "stopTimeoutMs": 10000
}
```

`sourceType` is `git` (default) or `local`. For `git`, `repositoryUrl` and `branch` are required. The
install directory must be inside `SERVER_MANAGER_PROJECTS_ROOT`; when `installDirectory` is omitted,
a folder named after the repository is allocated there automatically (with a numeric suffix if
needed). For `local`, `installDirectory` is required and must point at an existing absolute directory
inside the daemon user's home; Git fields are ignored. `executions` requires at least one entry and
exactly one runner; ids are generated when omitted. Returns `201` with the project.

### `GET /api/projects/directories`

Returns directory suggestions for a project path field.

Query params:

- `input` — the text typed so far. Empty lists the base directory.
- `scope` — `git` (confined to `SERVER_MANAGER_PROJECTS_ROOT`) or `local` (confined to the daemon
  user's home directory).

```json
{
  "directories": [
    { "name": "my-api", "path": "/home/user/Server/my-api" }
  ]
}
```

Only immediate subdirectories matching the last path segment are returned, sorted by name.

### `GET /api/projects/subdirectories`

Suggests subdirectories for an execution working directory. Paths in the response are relative to
the project root.

- `base` — absolute project directory.
- `input` — relative path typed so far.
- `scope` — `git` or `local`; the base must be inside the projects root or the daemon user's home,
  respectively.

```json
{
  "directories": [
    { "name": "api", "path": "packages/api" }
  ]
}
```

`..` traversal and absolute paths are rejected.

### `GET /api/projects/:id`

Returns one project. `404` if missing.

### `GET /api/projects/:id/readme`

Reads the first `README` file found at the project root (`README.md`, `.markdown`, `.mdown`, `.mkd`,
`.mdx`, `.txt`, or extensionless). Returns:

```json
{
  "exists": true,
  "fileName": "README.md",
  "content": "# My API\n…",
  "truncated": false
}
```

`content` is capped at 512 KB (`truncated` is true when the file is larger). Missing or unreadable
files return `exists: false`; symlinks and directories are ignored.

### Project `.env` editor

The project root `.env` file is protected separately from the normal session. Reads and writes
require a short-lived, project-scoped unlock token issued by re-entering the admin password. Tokens
expire after five minutes, are bound to the current auth session, and can be revoked on demand.

These endpoints require **HTTPS** so the password and file contents are encrypted in transit. Plain
HTTP is accepted only from loopback. When running behind a TLS reverse proxy, set
`SERVER_MANAGER_TRUST_PROXY=true` so Fastify honors `X-Forwarded-Proto`; otherwise requests are
rejected with `426 https_required`.

#### `POST /api/projects/:id/env/unlock`

```json
{ "password": "…" }
```

Returns `{ "token": "…", "expiresAt": "…" }`. Rate limited to five attempts per minute. Invalid
passwords return `401`.

#### `POST /api/projects/:id/env/lock`

Revokes the token supplied in the `X-Project-Env-Token` header. Returns `{ "ok": true }`.

#### `GET /api/projects/:id/env`

Requires `X-Project-Env-Token`. Returns:

```json
{
  "exists": true,
  "content": "API_KEY=…\n",
  "modifiedAt": "2026-01-01T00:00:00.000Z"
}
```

The file is capped at 256 KiB, must be a regular file (symlinks are rejected), and is written with
mode `0600`. Responses are sent with `Cache-Control: no-store`.

#### `PUT /api/projects/:id/env`

Requires `X-Project-Env-Token`. Body: `{ "content": "…" }`. Creates the file when missing and returns
the same shape as `GET`.

### `PATCH /api/projects/:id`

Any subset of the create fields except `sourceType`, which is fixed at creation. Environment values
are merged with the existing encrypted secret map. Changing `installDirectory` while the app is
running is rejected. Returns the project.

### `DELETE /api/projects/:id`

Request body:

```json
{ "deleteDirectory": false, "confirmName": "My API" }
```

`confirmName` must exactly equal the project name when `deleteDirectory` is true. Server-manager stops the
application, validates the directory is still inside the projects root, and only then removes files.
Returns `{ "ok": true }`.

---

## Lifecycle actions

| Method | Path | Result |
| --- | --- | --- |
| `POST` | `/api/projects/:id/start` | Start and persist `desired_state=running`. |
| `POST` | `/api/projects/:id/stop` | SIGTERM→SIGKILL and persist `desired_state=stopped`. |
| `POST` | `/api/projects/:id/restart` | Stop then start, preserving desired running. |
| `DELETE` | `/api/projects/:id/process` | Stop the process; keep project, repo, and logs. |

All return the updated `Project`.

Startup returns after the process has survived a short startup grace period. If the process exits
immediately, the request fails. If the process later crashes, the UI shows `crashed` and the restart
policy is applied independently.

---

## Deployments

### `POST /api/projects/:id/deploy`

```json
{
  "force": false,
  "preserveEnv": false,
  "commitHash": "optional-7-to-40-char-hex"
}
```

All fields optional. The request is synchronous and returns the final `Deployment`. Progress is
streamed over WebSocket as the deployment runs. If the working tree is dirty and `force` is false,
the endpoint returns `409 git_dirty_worktree`. Setting `commitHash` checks out that commit in
detached HEAD mode for a rollback deploy. Setting `preserveEnv` copies the project `.env` to a
private temporary file before Git checkout and restores it immediately after checkout.

Deployments run the project's non-runner executions in order, then start the runner. A project
without a runner cannot be deployed (`409 runner_missing`). For `sourceType: "local"`, Corral
validates the existing directory, runs the execution pipeline, and skips clone, fetch, checkout, and
pull entirely. `commitHash` is rejected for local projects and `force` is ignored. If the local
folder is a Git checkout, its current commit is recorded as
read-only metadata.

### `GET /api/projects/:id/deployments`

Returns the 50 most recent deployment summaries for the project.

### `GET /api/projects/:id/deployments/:deploymentId`

Returns the deployment with `logs` (text).

### `GET /api/deployments`

Returns up to 100 recent deployments across projects, with `projectName`.

### `GET /api/deployments/:id`

Returns one deployment with logs.

Deployment fields:

```json
{
  "id": "uuid",
  "projectId": "uuid",
  "projectName": "My API",
  "commitHash": "abc123…",
  "commitMessage": "Initial commit",
  "branch": "main",
  "status": "success",
  "trigger": "manual",
  "error": null,
  "startedAt": "…",
  "completedAt": "…",
  "durationMs": 1390
}
```

`status`: `queued | running | success | failed | cancelled`. `trigger`: `manual | auto | rollback`.

---

## Logs

### `GET /api/projects/:id/logs`

Query params:

- `limit` — 1–2000, default 500.
- `before` — opaque cursor from a previous response (older page).
- `types` — comma list of `stdout,stderr,system`.
- `search` — substring search, max 200 chars.

Response:

```json
{
  "logs": [
    {
      "projectId": "uuid",
      "sessionId": "uuid",
      "type": "stdout",
      "message": "listening on 3000",
      "timestamp": "2026-01-01T00:00:00.000Z"
    }
  ],
  "nextCursor": "eyJ0IjoiMjAyNi0wMS0wMVQwMDowMDowMC4wMDBaIiwiZiI6…"
}
```

`nextCursor` is an opaque cursor for the oldest line in this page when more records exist. Pass it
as `before` to load older lines.

### `GET /api/projects/:id/logs/download?types=stdout,stderr`

Downloads a `text/plain` attachment built from the latest 20,000 log events.

### `GET /api/logs`

Cross-project recent logs. Query: `limit`, `before`, `projectId`, `types`, `search`.

Log files are stored at:

```text
$SERVER_MANAGER_DATA_DIR/logs/<project-id>/<session-uuid>.{stdout,stderr,system}.log
$SERVER_MANAGER_DATA_DIR/logs/<project-id>/<session-uuid>.events.jsonl
$SERVER_MANAGER_DATA_DIR/logs/<project-id>/project.events.jsonl
```

The `.events.jsonl` files back the history API; raw streams are kept for tailing and rotation.
Rotated copies use `.1`, `.2`, etc. Rotation is copy-truncate so child file descriptors remain valid.

---

## Monitoring

### `GET /api/projects/:id/metrics?hours=6`

```json
{
  "current": { /* ProjectRuntime */ },
  "samples": [
    {
      "timestamp": "2026-01-01T00:00:00.000Z",
      "cpuPercent": 1.2,
      "memoryBytes": 48000000,
      "processCount": 2
    }
  ]
}
```

`hours` is 1–2160. Samples are persisted approximately every 16 seconds.

### `GET /api/projects/:id/sessions?limit=30`

Returns recent process sessions (PID, status, start/stop, exit code/signal, session UUID, command).
Useful for restart history.

---

## Git inspection

### `GET /api/projects/:id/git/status`

```json
{
  "isRepo": true,
  "branch": "main",
  "commitHash": "abc123…",
  "commitMessage": "Initial commit",
  "ahead": 0,
  "behind": 1,
  "dirty": false,
  "files": []
}
```

### `GET /api/projects/:id/git/branches`

Returns `[{ "name": "main", "current": true, "remote": false }]`.

---

## Settings

### `GET /api/settings`

```json
{
  "logRetentionDays": 14,
  "logMaxFileBytes": 10485760,
  "logMaxFiles": 5,
  "metricsRetentionHours": 72,
  "autoRestartEnabled": true,
  "defaultStopTimeoutMs": 10000
}
```

### `PATCH /api/settings`

Any subset. Values are validated and persisted in MySQL. When auto-restart is disabled, existing
crash timers already scheduled may still run once; the setting is checked when scheduling.

### `POST /api/settings/maintenance`

Runs the midnight maintenance immediately. Requires auth and is limited to two runs per minute.
It archives uptime checks older than 365 days and deletes old database backup files. Returns:

```json
{ "archived": 120, "deleted": 2 }
```

Returns `409 maintenance_running` if another maintenance run is already in progress.

### `POST /api/settings/database-dump`

Requires auth and is limited to two preparations per minute. Runs `mysqldump`/`mariadb-dump` for the
configured database and stores the SQL file under `.tmp/backups/`. Returns:

```json
{
  "id": "uuid",
  "fileName": "server-manager-backup-20260101-120000.sql",
  "downloadUrl": "/api/settings/database-dump/uuid"
}
```

Files remain until the midnight maintenance job deletes all SQL backups.

### `GET /api/settings/database-dump/:id`

Requires auth and downloads the prepared SQL file as an attachment. Only UUID file ids are accepted.

---

## Uptime

The uptime monitor runs on its configured interval (60 seconds by default). Every row stores
`intervalSeconds` so history remains correctly weighted after an interval change.

### `GET /api/ping` and `GET /ping`

Public liveness endpoints for the network monitor. Return `200 OK` with the body `OK` and no-cache
headers. Point `SERVER_MANAGER_UPTIME_ENDPOINT` at a public HTTPS URL that routes to `/api/ping`.

### `GET /api/uptime/status`

Returns current settings and monitor status:

```json
{
  "settings": {
    "enabled": true,
    "intervalSeconds": 60,
    "endpoint": "https://example.com/api/ping",
    "timeoutMs": 10000
  },
  "current": {
    "server": "up",
    "network": "ok",
    "schedulerActive": true,
    "lastCheckAt": "2026-01-01T00:00:00.000Z",
    "lastSuccessAt": "2026-01-01T00:00:00.000Z",
    "nextCheckAt": "2026-01-01T00:01:00.000Z",
    "totalChecks": 1440
  }
}
```

### `GET /api/uptime/stats?from=...&to=...`

Returns interval-weighted uptime, unknown gaps, network incidents, latency stats, and interval
segments. Ranges are limited to 365 days.

### `GET /api/uptime/timeline?from=...&to=...`

Returns bucketed points with `serverUptimePercent`, `networkUptimePercent`, average latency, recorded
checks, and missing checks. Bucket size is selected from the requested range.

### `GET /api/uptime/history?from=...&to=...&page=1&limit=50`

Returns paginated raw checks from the 365-day hot table. `limit` is 1-200. Older rows are moved to
`uptime_checks_archive` at midnight and are not exposed by the API.

### `PATCH /api/uptime/settings`

Accepts any subset:

```json
{
  "enabled": true,
  "intervalSeconds": 60,
  "endpoint": "https://example.com/api/ping",
  "timeoutMs": 10000
}
```

Changing the interval applies to new checks only. Existing rows retain their original interval and
analytics continue to use it.

### `POST /api/uptime/check`

Runs an immediate check and returns the recorded check. Returns `409` if a check is already running.

---

## WebSocket

### `GET /api/ws`

Requires the session cookie. Cross-host `Origin` is rejected and unauthenticated sockets close with
code `1008`.

Client messages:

```json
{ "type": "subscribe_logs", "projectId": "uuid" }
{ "type": "unsubscribe_logs", "projectId": "uuid" }
{ "type": "ping" }
```

Server messages:

| Type | Payload |
| --- | --- |
| `hello` | `DaemonInfo` |
| `overview` | Full `OverviewResponse`, sent every ~2 seconds |
| `project` | Single updated `Project` |
| `project_removed` | `{ "projectId": "uuid" }` |
| `log` | A live `LogEntry` (requires subscription) |
| `deployment` | Updated `Deployment` |
| `deployment_log` | `{ projectId, deploymentId, stream, message, timestamp }` (requires subscription) |
| `notification` | `{ level, message }` |
| `pong` | heartbeat response |

The dashboard subscribes to a project once for both application log and deployment log streams.

---

## Data conventions

- Timestamps are ISO-8601 UTC strings in JSON.
- Project files and commands are validated server-side.
- Environment variable values are masked in every API response.
- Secret values are redacted from stdout/stderr, system logs, deployment logs, and HTTP errors.
- Deleting a project cascades process sessions, deployments, and resource samples in MySQL, and
  removes the project's log directory from disk. The installation directory is deleted only with
  explicit typed confirmation.
