# Server-manager

**Every service. One manager.**

Server-manager is a self-hosted application and process manager for a single Linux machine. It combines a
Git-native deployment runner, a real process supervisor, live logs, and a dark dashboard — without
Docker and without creating a systemd unit for every application.

One user-level systemd service runs one daemon. That daemon clones, builds, starts, supervises,
stops, and restores all of your applications as managed child processes.

- **No Docker.**
- **No per-application systemd units.**
- **Real MySQL state, real Git operations, real processes, real logs.**
- **PID-reuse-safe supervision** using Linux `/proc` start times, process groups, and per-session
  identity markers.
- **Detached-process adoption** so a daemon restart can reclaim applications that are still running.
- **Loopback-first security** with a single bcrypt-hashed operator account, encrypted environment
  variables, and same-origin-only mutations.

---

## Architecture

```text
systemd --user: server-manager.service
│
└── Server-manager daemon (single Node.js process)
    ├── Fastify API
    ├── WebSocket hub
    ├── Git manager
    ├── Deployment manager
    ├── Process supervisor
    ├── Log manager + disk rotation
    ├── Resource monitor (/proc)
    └── MySQL (Drizzle ORM)
         │
         └── Detached application processes
             ├── Project A (PID, process group, session UUID)
             ├── Project B
             └── Project C
```

Applications write stdout/stderr directly to append-only files owned by the supervisor. The daemon
tails those files, redacts configured secrets, writes structured log events to disk, and broadcasts
live lines over WebSocket. Logs therefore survive the daemon and remain available after adoption.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the recovery model, process identity checks, and
deployment pipeline.

---

## Features

### Dashboard

- Real project counts, running/stopped/crashed states, system CPU/RAM, system uptime, daemon
  status and its own CPU/RSS, per-project PID, CPU, memory, and last deployment.
- Live updates over one authenticated WebSocket.
- Quick start, stop, restart, deploy, logs, and settings actions.

### System Monitor

- Live 2-second view of overall and per-core CPU usage, CPU thermal sensors, total and per-core
  count, CPU model, and current clock speed.
- Memory usage, available, cached, buffers, swap, RAM thermal sensors, and installed capacity.
- Every connected disk and mounted filesystem with model, device, mount point, filesystem, usage,
  and drive temperature when exposed by Linux.
- Server-local time and timezone, hostname, OS, kernel, uptime, load average, system model,
  motherboard model, BIOS identity, architecture, and Node version.
- Temperatures and hardware details come from Linux `hwmon`, thermal zones, DMI, `/proc`, and
  `lsblk`; missing hardware sensors show as unavailable instead of fabricated values.

### Database backup

- Settings includes a **Download SQL backup** action.
- It runs `mysqldump` (or `mariadb-dump`) for the configured database and downloads the generated
  SQL file to the browser.
- Each click creates a new dump under the project `.tmp/backups/` directory with user-only
  permissions. Files remain available until the midnight maintenance job removes every SQL backup.
- The dump is authenticated and limited to two preparations per minute.

### Projects

- Register a **Git repository** or an **existing local folder** with an ordered list of executions,
  environment variables, port, and restart policy.
- Each project has a README tab and a password-protected `.env` editor that unlocks per project for
  five minutes and locks again when you leave the tab. The `.env` endpoints require HTTPS (loopback
  HTTP is allowed); behind a TLS proxy set `SERVER_MANAGER_TRUST_PROXY=true`.
- Each project defines its own execution pipeline: commands run top to bottom during deployment, and
  exactly one execution is the **runner** — the long-lived main process. All other executions run once
  and exit. Every execution can optionally run from a subdirectory of the project root.
- Git projects clone and pull into `SERVER_MANAGER_PROJECTS_ROOT`. Local projects use an existing
  directory inside the daemon user's home; deployments run the execution pipeline there without
  cloning, fetching, or pulling.
- Git projects refuse non-empty non-Git directories and origin mismatches.
- Commands are executed with `spawn()` argument arrays, never through a shell. Shell metacharacters
  are rejected.

### Deployments

- Clone if needed, fetch, checkout, fast-forward pull, run every one-shot execution in order, stop the
  old process, start the runner, and record the commit.
- Deployment logs stream over WebSocket and are stored with the deployment.
- Historical commits can be redeployed for rollback.
- A dirty working tree is never overwritten without explicitly enabling **Force checkout**.

### Process supervision

- Every application is launched detached in its own process group.
- Tracks PID, Linux process start-time tick, process-group ID, runtime session UUID, command,
  start/stop time, exit code, and exit signal.
- Graceful `SIGTERM`, configurable timeout, then `SIGKILL` — always after re-verifying identity.
- Duplicate instances prevented and lifecycle actions serialized.
- Configurable automatic restart (`always`, `on-failure`, `never`) with limits and delay.
- Detects unexpected exits, records crash state, and retries safely.
- Daemon startup either adopts verified running processes or starts desired-running projects.

### Logs

- Live terminal viewer with search, stdout/stderr/system filters, follow/pause, clear display,
  older-page loading, and download.
- Per-session disk files with copy-truncate rotation.
- File-based log history with configurable retention.
- Environment values are redacted before logs hit disk or the browser.

### Uptime

- A background heartbeat checks the server and network every 60 seconds by default.
- Server availability and network reachability stay separate: a running check still counts as server
  uptime when the network probe fails.
- The ping endpoint is configurable and should be a public HTTPS URL that returns exactly `OK`.
  Server-manager exposes `GET /api/ping` and `GET /ping` for this purpose.
- Every check stores the interval that was active at that moment. If the interval changes, old checks
  keep their original weight, so uptime percentages, gaps, and incidents remain accurate.
- The Uptime page includes range filters, a timeline, latency percentiles, network incidents,
  unobserved gaps, interval segments, and on-demand paginated history.
- The dashboard reads at most 365 days. `uptime_checks` keeps only that hot window.
- A built-in midnight job moves older checks in batches into `uptime_checks_archive`. The archive is
  never read by the dashboard and can be queried directly if older data is needed.
- Configure the endpoint from **Uptime > settings**. For a true network check, use the public HTTPS
  URL of `GET /api/ping`, for example `https://your-domain.example/api/ping`.

### Security

- Binds to `127.0.0.1` by default.
- Single-administrator bcrypt login, random server-side sessions in MySQL, signed httpOnly cookies,
  `SameSite=Strict`.
- Every API route requires a session except login, health, and ping. Logout is also authenticated.
- API-wide rate limit of 300 requests per minute per IP; login is limited to 8 per minute, while
  uptime analytics and log downloads have tighter route limits.
- WebSocket messages are capped at 120 per 10 seconds per connection; connections require a valid
  session and same-host Origin.
- Mutating requests are rejected when the Origin host is not the API host.
- Environment variables are encrypted with AES-256-GCM and returned masked.
- Project file operations are restricted to the configured projects root.
- No manual command execution endpoint; only project-defined executions run.

---

## Requirements

- Linux with systemd user services (Arch Linux instructions below).
- Node.js **20.19+** and npm.
- MySQL **8.0+** or MariaDB **10.11+**.
- Git.
- A non-root account. Server-manager is designed to run entirely as your user.

The dashboard is built with React 19, TypeScript, Tailwind CSS, shadcn-style Radix components,
Lucide icons, React Query, and Recharts. The server is Fastify, Drizzle ORM, mysql2, Zod, and ws.

---

## Install on Arch Linux

### 1. Install system packages

```bash
sudo pacman -Syu --needed nodejs npm git mariadb
sudo systemctl enable --now mariadb
sudo mariadb-secure-installation
```

### 2. Create the database

```bash
sudo mariadb
```

```sql
CREATE DATABASE server_manager CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'server_manager'@'127.0.0.1' IDENTIFIED BY 'replace-with-a-strong-db-password';
GRANT ALL PRIVILEGES ON server_manager.* TO 'server_manager'@'127.0.0.1';
FLUSH PRIVILEGES;
EXIT;
```

### 3. Clone and build Server-manager

```bash
git clone <your-server-manager-repository> ~/server-manager
cd ~/server-manager
npm ci
npm run hash-password
openssl rand -base64 48   # SERVER_MANAGER_SESSION_SECRET
openssl rand -hex 32      # SERVER_MANAGER_ENCRYPTION_KEY
cp .env.example .env
${EDITOR:-nano} .env
```

`.env` is gitignored. `.env.example` is a tracked reference containing placeholders. Fill in the real values on the server. Use the following keys as the baseline:

```dotenv
NODE_ENV=production
SERVER_MANAGER_DATABASE_URL=mysql://server_manager:replace-with-a-strong-db-password@127.0.0.1:3306/server_manager
SERVER_MANAGER_ADMIN_USERNAME=admin
SERVER_MANAGER_ADMIN_PASSWORD_HASH=$2b$12$...from-npm-run-hash-password...
SERVER_MANAGER_SESSION_SECRET=...from-openssl...
SERVER_MANAGER_ENCRYPTION_KEY=...from-openssl...
SERVER_MANAGER_PROJECTS_ROOT=$HOME/Server
SERVER_MANAGER_DATA_DIR=$HOME/.local/share/server-manager
SERVER_MANAGER_SHUTDOWN_MODE=preserve
```

Build and apply migrations:

```bash
npm run build
npm run db:migrate
```

Migrations are also applied automatically on daemon startup when
`SERVER_MANAGER_AUTO_MIGRATE=true` (the default).

> The first deploy runs the project's execution pipeline. Add any project-specific system packages
> (for example `python`, `bun`, or a compiler) yourself.

### 4. Install the user service

```bash
mkdir -p ~/.config/systemd/user
cp deploy/server-manager.service ~/.config/systemd/user/server-manager.service
systemctl --user daemon-reload
systemctl --user enable --now server-manager.service
loginctl enable-linger "$USER"
journalctl --user -u server-manager.service -f
```

Open **http://127.0.0.1:8787** and sign in with the configured admin account.

Verify:

```bash
systemctl --user status server-manager.service
curl -fsS http://127.0.0.1:8787/api/health
```

### 5. Remote access (optional)

Keep Server-manager bound to loopback and put an authenticated HTTPS reverse proxy in front of it. Example
with Caddy:

```caddyfile
server-manager.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

Then set:

```dotenv
SERVER_MANAGER_COOKIE_SECURE=true
SERVER_MANAGER_TRUST_PROXY=true
```

Only expose the dashboard over HTTPS. Server-manager's built-in login is a single operator account, not a
multi-user RBAC system.

---

## Everyday usage

### Register a project

1. Click **New project**.
2. Choose **Git repository** or **Local folder**.
   - Git: enter the repository URL and branch. Leave the directory empty to create a folder named
     after the repository inside `SERVER_MANAGER_PROJECTS_ROOT`, or pick one from the suggestions.
   - Local: enter or pick the absolute path of an existing folder on the server.
3. Add executions; mark exactly one as the runner.
4. Add environment variables if needed.
5. Save, then click **Deploy**.

The source type is fixed after registration. A local project can point to any existing folder readable
by the daemon user, including an existing Git checkout. In local mode, Corral records Git metadata when
present but uses your external workflow for updates.

For **Git** projects, the first deploy clones the repository, pulls the configured branch, runs every
non-runner execution in order, stops any old process, starts the runner, and records the deployment.

For **Local folder** projects, Corral validates the existing directory, runs the one-shot executions,
then starts the runner. It never fetches, pulls, checks out, or overwrites Git changes; update the
folder through your own workflow first.

### Deploy vs. restart

- **Deploy** pulls a new revision for Git projects, or validates the folder for local projects, then
  runs every one-shot execution and starts the runner.
- **Restart** restarts the runner without touching Git or rerunning one-shot executions.
- **Stop** sends SIGTERM, waits, escalates to SIGKILL, and persists `desired_state = stopped`.
- **Delete process** only stops the process; configuration, repository, logs, and deployments remain.
- **Delete project** removes Server-manager's management record. Deleting the installation directory is a
  separate, typed confirmation and is irreversible.

### Restart policies

Each project has `restartPolicy` (`always`, `on-failure`, `never`), `maxRestarts`, `restartDelayMs`,
and a graceful `stopTimeoutMs`. Auto-restart attempts reset after five minutes of stable uptime.
Global auto-restart can be disabled in **Settings**.

### Daemon restarts and recovery

Server-manager's default `SERVER_MANAGER_SHUTDOWN_MODE=preserve` leaves applications running during a daemon
shutdown. On the next start Server-manager verifies each prior PID against its stored start time, process
group, project ID, session UUID, and environment markers. Verified processes are adopted without
downtime.

Set `SERVER_MANAGER_SHUTDOWN_MODE=stop` to stop all managed applications on daemon shutdown; they are then
started again from their persisted desired state on next boot. Even in `stop` mode, crash recovery
uses the same adoption path if a previous daemon dies without cleaning up.

The unit file sets `KillMode=process`, which is required for detached children to survive a
`systemctl --user restart server-manager.service`. Do not change it to `control-group` if you want adoption.

### Updating Server-manager

```bash
cd ~/server-manager
git pull
npm ci
npm run build
systemctl --user restart server-manager.service
```

With `preserve` mode, running applications are re-adopted after the restart. Database migrations run
on boot.

---

## Environment reference

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | yes | `development` | Use `production` in deployment. |
| `SERVER_MANAGER_HOST` | no | `127.0.0.1` | API bind address. |
| `SERVER_MANAGER_PORT` | no | `8787` | API port. |
| `SERVER_MANAGER_DATABASE_URL` | **yes** | — | MySQL/MariaDB URL. |
| `SERVER_MANAGER_DATABASE_SSL` | no | `false` | Enable TLS verification to MySQL. |
| `SERVER_MANAGER_ADMIN_USERNAME` | no | `admin` | Operator username. |
| `SERVER_MANAGER_ADMIN_PASSWORD_HASH` | **yes** | — | bcrypt hash from `npm run hash-password`. |
| `SERVER_MANAGER_SESSION_SECRET` | **yes** | — | ≥32 chars; signs session cookies. |
| `SERVER_MANAGER_ENCRYPTION_KEY` | **yes** | — | 64 hex chars / 32-byte base64; encrypts env vars. |
| `SERVER_MANAGER_PROJECTS_ROOT` | no | `$HOME/Server` | Git projects clone here. Local projects must be inside the daemon user's home directory. |
| `SERVER_MANAGER_DATA_DIR` | no | `$HOME/.local/share/server-manager` | Logs, temp files, runtime data. |
| `SERVER_MANAGER_SESSION_TTL_HOURS` | no | `168` | Login session lifetime. |
| `SERVER_MANAGER_COOKIE_SECURE` | no | `false` | Set true when served over HTTPS. |
| `SERVER_MANAGER_SHUTDOWN_MODE` | no | `preserve` | `preserve` or `stop` applications on daemon stop. |
| `SERVER_MANAGER_AUTO_MIGRATE` | no | `true` | Apply migrations at daemon startup. |
| `SERVER_MANAGER_ALLOW_LOCAL_REPOS` | no | `false` | Permit local absolute Git paths (development). |
| `SERVER_MANAGER_TRUST_PROXY` | no | `false` | Trust proxy headers behind a known reverse proxy. |
| `SERVER_MANAGER_LOG_LEVEL` | no | `info` | pino level. |
| `SERVER_MANAGER_GIT_TIMEOUT_MS` | no | `300000` | Git operation timeout. |
| `SERVER_MANAGER_COMMAND_TIMEOUT_MS` | no | `1800000` | Execution command timeout. |
| `SERVER_MANAGER_DEFAULT_STOP_TIMEOUT_MS` | no | `10000` | New projects' SIGTERM grace period. |
| `SERVER_MANAGER_LOG_RETENTION_DAYS` | no | `14` | Default log retention. |
| `SERVER_MANAGER_LOG_MAX_FILE_BYTES` | no | `10485760` | Rotate active log after this size. |
| `SERVER_MANAGER_LOG_MAX_FILES` | no | `5` | Rotated copies per stream. |
| `SERVER_MANAGER_METRICS_RETENTION_HOURS` | no | `72` | Resource sample retention. |
| `SERVER_MANAGER_UPTIME_ENABLED` | no | `true` | Enable the background uptime monitor. |
| `SERVER_MANAGER_UPTIME_INTERVAL_SECONDS` | no | `60` | Initial check interval. Can be changed in the Uptime settings dialog. |
| `SERVER_MANAGER_UPTIME_ENDPOINT` | no | empty | Public URL returning `OK`, normally `/api/ping` behind your HTTPS proxy. |
| `SERVER_MANAGER_UPTIME_TIMEOUT_MS` | no | `10000` | Network probe timeout. |
| `SERVER_MANAGER_WEB_DIST` | no | `apps/web/dist` | Optional built UI location. |

Operational log retention and auto-restart defaults can also be changed at runtime in **Settings**.

---

## Commands

```bash
npm run dev              # API and Vite dev server
npm run dev:server       # API only
npm run dev:web          # Vite only
npm run build            # build dashboard and server
npm start                # run the compiled daemon
npm run typecheck        # TypeScript both apps
npm test                 # server unit tests
npm run check            # typecheck + tests + production build
npm run db:generate      # generate a Drizzle migration after schema changes
npm run db:migrate       # apply migrations
npm run hash-password    # generate a bcrypt admin hash
```

The API is documented in [docs/API.md](docs/API.md).

---

## Project layout

```text
apps/server/src
├── config.ts                 environment + path policy
├── app.ts / index.ts         Fastify assembly, startup, graceful shutdown
├── db/                       Drizzle schema, client, migrations
├── modules/auth/             login, sessions, cookie auth
├── modules/projects/         project CRUD + DTOs
├── modules/git/              clone/fetch/checkout/status, no shell
├── modules/processes/        supervisor, sessions, PID identity
├── modules/deployments/      deployment pipeline
├── modules/logs/             disk tailer, rotation, event history
├── modules/monitoring/       /proc metrics, overview
├── modules/realtime/         authenticated WebSocket hub
├── modules/settings/         runtime manager settings
└── lib/                      crypto, errors, async queue, process safety

apps/web/src
├── pages/                    overview, projects, detail tabs, deployments, logs, settings
├── components/               dashboard UI, shadcn-style primitives, log viewer, forms
├── hooks/                    auth, React Query, WebSocket subscriptions
└── styles/                   Tailwind v4 theme
```

---

## Reliability notes

- A stored PID is never trusted on its own. Before any signal Server-manager verifies the Linux process
  start-time tick, the process group leader, and both `SERVER_MANAGER_PROJECT_ID` and `SERVER_MANAGER_SESSION_ID`
  environment markers. Unverifiable processes are never signalled and are not automatically
  replaced while still alive.
- Lifecycle actions are serialized through a process-wide async queue, with nested calls allowed so
  deployments can stop and start a process atomically.
- Auto-restart has a maximum attempt count, delay, and stable-period reset.
- Log lines are capped, ANSI-stripped, and secret-redacted before leaving the daemon.
- Application secrets are never returned by the API; the editor submits the mask to preserve
  unchanged values.
- Installation directories must resolve inside `SERVER_MANAGER_PROJECTS_ROOT`; symlink escapes and
  non-empty non-Git directories are rejected.

## Current limitations

- Single administrator account. There is no teams/RBAC layer.
- Linux `/proc`-based identity verification is required for adoption. On non-Linux development
  machines processes run normally but are intentionally not adopted after a daemon restart.
- Process metrics are Linux `/proc` based. On non-Linux development hosts they report zero.
- No built-in TLS termination; use a reverse proxy.
- Only commands split into argv are supported. Server-manager deliberately rejects `&&`, `;`, pipes,
  redirects, command substitution, and newlines. Put setup/build/start work into separate executions
  or a script invoked without shell syntax.

## License

MIT.
