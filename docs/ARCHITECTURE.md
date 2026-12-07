# Architecture

Server-manager is deliberately a **single-daemon supervisor**. There is one systemd user service. Projects do
not get their own units and are not containers.

```text
server-manager.service (user systemd)
└── Server-manager daemon
    ├── Fastify API + auth
    ├── WebSocket hub
    ├── GitManager
    ├── DeploymentManager
    ├── ProcessManager
    ├── LogManager
    ├── ResourceMonitor
    └── MySQL via Drizzle
```

## Module responsibilities

| Module | Responsibility |
| --- | --- |
| `auth` | bcrypt login, MySQL session records, signed cookies, cleanup, route guard. |
| `projects` | Validation, CRUD, encrypted environment maps, path policy, DTO assembly. |
| `git` | Repository URL validation, clone/fetch/checkout/pull/status, argv-only execution. |
| `deployments` | Serialized deployment pipeline, live logs, commit metadata, history. |
| `processes` | Detached spawning, identity verification, stop/restart, adoption, auto-restart, sessions. |
| `logs` | Disk file lifecycle, tailing, ANSI stripping, secret redaction, JSONL event history, rotation. |
| `monitoring` | `/proc` process-tree CPU/RSS, host CPU/RAM, samples, overview composition. |
| `realtime` | Authenticated WebSocket clients, per-project log subscriptions, overview broadcasts. |
| `settings` | Runtime retention and supervisor defaults persisted in MySQL. |
| `lib` | AES-GCM helpers, typed events, serial queue, command parser, process identity, path safety. |

## Request and action serialization

All lifecycle mutations pass through one `SerialQueue`. It is global so that two deploys cannot
start or stop the same process at the same time, and it supports nested calls (a deployment can call
`stop` and `start` while holding the queue) using `AsyncLocalStorage`.

Read endpoints are not serialized and remain responsive while a build runs.

## Process identity and safe signalling

A PID is never considered proof of ownership. For every process Server-manager records:

- PID.
- Linux `/proc/<pid>/stat` **start time tick** (field 22).
- Process group ID (the detached child is its own group leader).
- Runtime session UUID (`SERVER_MANAGER_SESSION_ID` in the child environment).
- Project ID (`SERVER_MANAGER_PROJECT_ID`).

Before any signal, and before adoption after a daemon restart, Server-manager verifies all of them:

1. `kill(pid, 0)` confirms liveness.
2. `/proc/<pid>/stat` is parsed for state, start tick, and process group.
3. Start tick must equal the stored tick (defends against PID reuse).
4. The process group ID must still equal the PID.
5. `/proc/<pid>/environ` must contain the expected session UUID, project ID, and
   `SERVER_MANAGER_MANAGED=1`.

If any check fails, no signal is sent. The UI surfaces a `crashed`/lost state rather than pretending
the process was stopped. If an unverifiable process is still alive during boot, Server-manager refuses to
start a duplicate for that project.

On Linux, signals go to the **process group** (`-pid`) so application subprocesses are included.
On non-Linux dev machines Server-manager can manage processes it spawned through the direct child handle, but
it does not adopt processes after a daemon restart.

## Detached applications and adoption

Applications are spawned with:

- `detached: true` → own process group/session, not tied to the daemon's terminal.
- `stdio: ['ignore', stdoutFd, stderrFd]` → append-only log files, not pipes.
- identity variables in the environment.
- `unref()` so the daemon can exit without waiting for applications.

Because stdout/stderr are files rather than pipes, an application can keep writing after the daemon
exits. Because it is in a separate process group, a daemon shutdown does not send it terminal
signals.

### Boot recovery

1. Connect to MySQL and apply migrations.
2. Load projects and all sessions marked `starting|running|stopping`.
3. For each session, verify identity against `/proc`.
4. If verified and the project `desired_state=running`, adopt it: restore the in-memory runtime,
   start tailing the existing log files from the current end, and resume metric collection.
5. If verified but `desired_state=stopped`, stop it with the safe signal path.
6. Mark unverifiable dead sessions `lost`.
7. For every desired-running project that was not adopted, start it.
8. Start resource sampling and WebSocket broadcasting.

Adopted processes have no direct child handle, so a lightweight poller verifies liveness every two
seconds. If an adopted process exits, the session is marked lost and the auto-restart policy applies.

### Shutdown modes

- **`preserve`** (default): stop log tailers, flush log files, leave applications running, exit. The
  next daemon adopts them with zero downtime. Requires `KillMode=process` in the unit file.
- **`stop`**: graceful SIGTERM/SIGKILL for every managed app while keeping `desired_state=running`;
  the next boot starts them again.

The systemd unit intentionally does not use `KillMode=control-group`, which would kill all detached
children as part of a service restart.

## Project sources

A project has a source type:

- **git** — Corral owns the checkout. The installation directory must be inside
  `SERVER_MANAGER_PROJECTS_ROOT`; deploy verifies the origin, fetches, checks out a branch or
  historical commit, and fast-forwards.
- **local** — Corral points at an existing absolute directory inside the daemon user's home. It validates the
  folder, runs the execution pipeline in place, then starts the runner. It never clones, fetches,
  pulls, checks out, or overwrites files. If the folder is itself a Git repository, the current
  commit is recorded as read-only metadata.

## Executions

Each project stores an ordered JSON array of executions. An execution has a label, a command, an
optional `workingDirectory` relative to the project root, and a `runner` flag. Exactly one execution
per project is the runner.

- During **deploy**, every non-runner execution runs once, in array order. If one fails, the
  deployment fails before the old process is stopped.
- The runner is the long-lived process supervised by the process manager. It is started after all
  one-shot executions finish.
- **Start**, **Restart**, crash recovery, and auto-restart launch only the runner; they do not rerun
  one-shot executions.
- Startup adopts existing runner processes after a daemon restart exactly as before.

## Deployment pipeline

Git projects:

```text
validate project and decrypt env
  → create deployment record
  → clone if needed / verify origin
  → fetch
  → refuse dirty tree unless force
  → checkout branch or historical commit
  → fast-forward pull
  → run each non-runner execution in order
  → stop current process
  → set desired running and start the runner
  → persist commit hash/message/time and deployment logs
```

Local projects:

```text
validate project, source directory, and decrypt env
  → create deployment record
  → validate existing local folder
  → (optional) read current Git commit as metadata only
  → run each non-runner execution in order
  → stop current process
  → set desired running and start the runner
  → persist deployment time and logs
```

Any failure updates the deployment to `failed` and stores sanitized logs. If failure happens before
the stop step, the old application keeps running. If it happens after stopping, the project remains
in a truthful stopped/crashed state and can be redeployed.

Deployment logs are broadcast live only to authenticated WebSocket clients subscribed to that
project, streamed line-by-line, redacted, and capped at 2 MiB in MySQL.

## Logs

- `stdout`, `stderr`, and supervisor/system events are separate streams.
- Disk paths: `$SERVER_MANAGER_DATA_DIR/logs/<project>/<session>.<stream>.log`.
- The manager tails files with incremental reads; partial lines are flushed after inactivity.
- Lines are ANSI-stripped, environment-secret-redacted, and capped at 16 KiB.
- Structured events are appended to `<session>.events.jsonl` (or `project.events.jsonl` for
  session-less system messages). The history API reads those files; there is no database log table.
- Rotation is copy-truncate: copy the active file to `.1`, shift older archives, truncate the active
  file. Child file descriptors are opened with append semantics, so writes continue at the start.
- Log files are pruned according to the runtime retention setting.
- **Clear display** in the UI only clears the browser buffer; it never deletes stored logs.

## Resource metrics

`ResourceMonitor` samples every two seconds:

- Enumerates `/proc`, builds a parent/child tree, and sums descendant CPU ticks and RSS for each
  managed PID.
- CPU percentage is computed from tick deltas and wall-clock elapsed time.
- Host CPU is computed from `os.cpus()` deltas; host memory from `os.totalmem/freemem`.
- Disk inventory comes from `lsblk` and is refreshed every 15 seconds. Mounted filesystems use
  `statfsSync` for used and free bytes; unmounted physical disks are listed without a usage bar.
  If `lsblk` is unavailable, mounted `/dev/*` entries from `/proc/mounts` are used instead.
- `/api/system` computes per-core CPU deltas, reads memory statistics from `/proc/meminfo`, and
  collects CPU/RAM temperatures from `/sys/class/hwmon` and thermal zones. Disk temperatures are
  read from the block device's `hwmon` sysfs path when available. DMI supplies system, board, and
  BIOS models. The page polls every two seconds and is rate limited per authenticated IP.
- Persists samples roughly every 16 seconds to `resource_samples` for history charts.

On non-Linux hosts, process-tree metrics intentionally report zero rather than fabricated values.

## Uptime monitoring

- `UptimeMonitor` runs an aligned timer using the persisted interval (60 seconds by default).
- Each cycle records `checked_at`, the network result, latency, error text, and the interval active at
  that time in `uptime_checks`.
- A cycle always proves server/daemon uptime; the network result is stored separately. Missing cycles
  become unobserved gaps, not automatic network downtime.
- The network probe requires HTTP 200 and an exact `OK` body. `/api/ping` and `/ping` are public
  endpoints that satisfy this, so an external HTTPS route can round-trip through the network.
- Settings are stored in the `settings` table under the `uptime` key. Interval changes reschedule the
  timer without rewriting rows, and analytics weight every historical check by its own
  `interval_seconds`.
- Gap thresholds use the larger of the two adjacent intervals, preventing a deliberate interval
  increase from appearing as an outage.
- Stats and timeline bucketing are computed in `uptime-analytics.ts`; no cache needs invalidation
  when settings change.
- `UptimeArchiver` runs at local midnight and once at startup. It moves checks older than 365 days
  from `uptime_checks` to `uptime_checks_archive` in 2,000-row transactions. Each batch inserts with
  duplicate protection and then deletes the same ids from the hot table.
- The dashboard and API read only `uptime_checks`, whose range is capped at 365 days. Archived rows
  preserve ids, timestamps, latency, errors, and interval weights for direct SQL access.

## Database

Eight tables (see `apps/server/src/db/schema.ts` and `apps/server/drizzle/`):

- `projects` — desired state and configuration; environment variables are AES-GCM ciphertext.
- `process_sessions` — durable PID identity and lifecycle history.
- `deployments` — commit, status, logs, trigger, timing.
- `auth_sessions` — hashed session tokens, expiry, last seen.
- `settings` — runtime manager configuration as JSON.
- `resource_samples` — CPU/RSS/process count history.
- `uptime_checks` — 365-day hot server/network heartbeat, latency, error, and recorded interval.
- `uptime_checks_archive` — older heartbeat rows moved out nightly for direct database reads.

Foreign keys cascade from projects. Indexes cover deployment history, session status, auth expiry,
and resource history. Project application logs live only on disk.

## Security boundaries

- The API binds to loopback by default.
- Authentication is a single env-configured bcrypt credential; sessions are random 256-bit tokens
  stored only as SHA-256 hashes.
- Cookie is signed, httpOnly, SameSite=Strict, and Secure when configured.
- Mutating requests and WebSockets check the Origin host.
- Repository URL protocols are allowlisted; embedded HTTP credentials are rejected.
- Commands are argv arrays. Shell metacharacters are rejected, so users cannot smuggle a shell.
- Git child environments are allowlisted and never include the manager's secrets.
- Application/spawn environments are allowlisted plus the project's own decrypted variables.
- Installation directories are confined to `SERVER_MANAGER_PROJECTS_ROOT`, symlink escapes are rejected,
  and deletion requires typed confirmation.
- Arbitrary authenticated operators can still define commands that run as their Unix user — this is
  a personal single-user manager, not a sandbox for untrusted tenants.
