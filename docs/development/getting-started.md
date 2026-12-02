# Source development

This is the canonical guide for local source setup and daily development.
Production operators use [release bundles](../self-hosting/production-deployment.md).
Manual process startup lives in the
[split-host runbook](../architecture/split-host-topology.md); frontend-only
work lives in [web development](../../web/docs/development.md).

**Shortest path to a running stack:**

```sh
mise trust
mise install
# Create .mise.local.toml selecting "docker" or "podman" (see step 2)
mise run bootstrap
mise run doctor --tests
mise run containers:smoke
mise run dev
```

Once ready, open the admin portal at `http://localhost:5137` and use the
[development sign-in](#development-sign-in).

## 1. Install host prerequisites

Install Git, Python 3.11+, and [mise](https://mise.jdx.dev/getting-started.html)
under the same user account as your checkout and container engine. Managed
commands use POSIX process groups (`Linux` or `macOS`; on Windows, use
[WSL2](https://learn.microsoft.com/en-us/windows/wsl/install) with a Linux
checkout). Flutter has separate
[native target prerequisites](../../clients/romd_console/docs/development.md#native-target-prerequisites).

Choose one container engine:

| Environment | Setup |
| --- | --- |
| Fedora / native Linux (Podman) | Rootless Podman + user Unix socket (baseline: Fedora 44, Podman 5.8.7) |
| Linux (Docker) | Docker Engine with Buildx, accessible to the dev user |
| macOS | [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/) or Rancher Desktop (Docker/Moby) with active CLI context |
| WSL2 | Rootless Linux Podman with systemd, or Docker Desktop WSL integration |

> [!NOTE]
> Podman Machine, rootful Podman, and remote Podman sockets are not supported.
> Production packaging, release checks, `e2e:chd`, and fuzzing still require
> Docker. Linux media tests also require a host `clang` (`gcc` alone is not
> enough).

<details>
<summary>Fedora Podman & Docker setup notes</summary>

For Fedora rootless Podman:

```sh
sudo dnf install git python3 podman clang
systemctl --user enable --now podman.socket
podman info
```

Keep SELinux enforcing and avoid exposing the socket over unauthenticated TCP.
See [Podman rootless setup](https://github.com/containers/podman/blob/main/docs/tutorials/rootless_tutorial.md)
if rootless ID mapping is unconfigured.

For Docker, follow [Docker Engine install](https://docs.docker.com/engine/install/)
or your desktop app's setup and confirm `docker info` succeeds as your dev user.

</details>

## 2. Restore pinned tools and select the engine

From the repository root:

```sh
mise trust
mise install
```

Use `mise run <task>` (or `mise exec -- <cmd>`); plain `dotnet`, `pnpm`, or
`flutter` commands require mise on your shell `PATH`. ROMD pins the Docker
Compose client for both Docker and Podman—do **not** use `podman-compose`
(`1.6.0` lacks Compose JSON support) or alias `docker=podman`.

Create `.mise.local.toml` (gitignored and excluded from Docker contexts) in
each checkout to select your engine (`"podman"` or `"docker"`):

```toml
[env]
ROMD_CONTAINER_ENGINE = "podman"
```

When only one engine CLI is installed it is auto-detected; if both or neither
exist, commands ask for `.mise.local.toml` (a failed engine never silently falls
back).

Then restore dependencies and verify the host:

```sh
mise run bootstrap
mise run doctor --tests
mise run containers:smoke
```

- **`bootstrap`:** Restores mise tools, .NET packages, and `web/pnpm-lock.yaml`
  without resetting databases or local settings. Add `--console` for Flutter.
- **`doctor`:** Read-only preflight checking tool versions, `web/node_modules`
  lockfile sync, `.config/dotnet-tools.json`, engine/Compose JSON support, free
  ports, and data paths. (`--tests` also checks host `clang`; `--mode containers`
  checks container image pins.)
- **`containers:smoke`:** Verifies disposable image context exclusions,
  PostgreSQL startup, DNS, loopback ports, and volume persistence, then cleans
  up its own fixtures without touching your dev stack.

## 3. Start the application

| Mode | Command | Best for |
| --- | --- | --- |
| Source mode (default) | `mise run dev` (or `dev:source`) | Backend, full-stack, and agent work (local .NET hosts + containerized PostgreSQL) |
| Container mode | `mise run doctor --mode containers && mise run dev:containers` | Frontend work against a stable backend, Dockerfile changes, or container debugging |

*(Note: `dev:docker` is a compatibility alias for `dev:containers`.)*

Default ports for an ordinary checkout (linked worktrees automatically receive
dedicated ports; see [Ports, state, and shutdown](#ports-state-and-shutdown)):

| Surface | Browser origin | Container API origin | Source API origin |
| --- | --- | --- | --- |
| Admin | `http://localhost:5137` | `http://localhost:11337` | `http://localhost:5000` |
| Consumer | `http://localhost:5174` | `http://localhost:11338` | `http://localhost:5002` |
| Player | `http://localhost:5175` | Static container | Vite server |

### How managed startup behaves

- **Worker-first reload (source mode):** Backend edits (C#/JSON or
  presentation assets under `reference-data/assets`) trigger a restart-based
  rebuild of worker, admin, and consumer in worker-first order (avoiding the
  pinned SDK's [watch graph regression](https://github.com/dotnet/sdk/issues/54552)),
  while keeping the Vite servers and shared TS package watchers running.
- **Failure states:** Compile errors enter `reload-failed` and print initial
  `error CS…`/`error MSB…` lines while waiting for the next edit. If a backend
  host exits after readiness, the runner stops sibling backend hosts, prints log
  tails, and enters `backend-exited`—fix and edit a file or run
  `mise run dev:restart`.
- **Frontend builds:** Shared workspace packages compile once per checkout into
  a watched `web-dependencies` group before Vite starts (bounded to 5 minutes;
  log at `build-web-dependencies.log`). Standalone `pnpm dev*` scripts manage
  their own watchers.
- **Separate data stores:** Source mode uses shared dev PostgreSQL (a per-checkout
  DB derived from canonical path) and `.data/romd` (or an explicit consistent
  `Romd__DataDirectory`). Container mode uses checkout-owned volumes and ignores
  host-local `appsettings` overrides. Switching modes or engines does not copy
  accounts or data.
- **Demo data:** For repeatable test libraries, follow
  [development demo data](demo-data.md) (`dev:demo:prepare`, `dev:demo:serve`,
  `dev:demo --wait`).
- **First-run library:** A fresh database auto-assigns the **All Titles** draft
  to the initial admin. Review and publish it under **Libraries** before opening
  the consumer portal (see [Your first library](../features/first-library.md)).

### Development sign-in

| Managed mode | Email | Password |
| --- | --- | --- |
| `mise run dev` / `dev:source` | `admin@localhost` | `ChangeMe123!` |
| `mise run dev:containers` | `admin@localhost` | `LocalDev123` |

Override on a fresh DB via `Romd__DefaultAdminEmail` /
`Romd__DefaultAdminPassword` (source mode) or `ROMD_DEFAULT_ADMIN_EMAIL` /
`ROMD_DEFAULT_ADMIN_PASSWORD` (container mode). Existing accounts keep their
passwords; use [administrator recovery](../self-hosting/production-deployment.md#administrator-recovery)
if locked out. Local defaults only—never reuse in production.

## Ports, state, and shutdown

Linked worktrees automatically derive five consecutive ports in `20000`–`59999`
from their canonical checkout path. Override with `ROMD_DEV_PORT_BASE` (5-port
block: admin API, consumer API, admin web, consumer web, player) or individual
`ROMD_DEV_ADMIN_PORT`, `ROMD_DEV_CONSUMER_PORT`, `ROMD_DEV_ADMIN_WEB_PORT`,
`ROMD_DEV_CONSUMER_WEB_PORT`, and `ROMD_DEV_PLAYER_PORT` variables (keep the same
values for `doctor` and `dev`).

### Worktree placement

Use one disk-backed worktree per concurrent task (avoid `tmpfs` mounts on Linux,
checked with `findmnt -T <parent>`, so builds do not compete with RAM):

```sh
mkdir -p ../romd-worktrees
git worktree add -b codex/example-task ../romd-worktrees/example-task HEAD
```

`.worktrees/` inside the checkout also works (already gitignored and excluded
from Docker contexts). If using nested worktrees (such as `.claude/worktrees/`),
run `mise config ls` to inspect inherited `.mise.toml`/`.mise.local.toml`
overrides before starting a stack.

In each new worktree:

1. Select the container engine in `.mise.local.toml` and run `mise run bootstrap`.
2. Ensure shared dev PostgreSQL is running (`mise run db:up`) before starting
   concurrent source sessions. Each worktree gets its own derived database and
   `.data/romd` directory—do not copy absolute `DataDirectory` paths across
   checkouts. *(Note: shared dev PostgreSQL is a local convenience, not a
   security boundary between agents.)*

### Discover and stop a session

Check endpoints, state, PIDs, and log paths as JSON (`schemaVersion` `2`):

```sh
mise run dev:status
```

- **States:** `not-started`, `starting`, `ready`, `reloading`, `reload-failed`,
  `backend-exited`, `stopping`, `stopped`, `failed`, or `interrupted`. Error
  states populate `error`, `failedComponent`, and `log`. Use `/health/ready`
  for a live health probe.
- **Shutdown:** `Ctrl-C` stops only the current checkout's managed processes and
  leaves shared PostgreSQL running (never runs `db:down`, `db:reset`, or global
  pruning).
- **Private logs/state:** Session manifest is at `.data/dev/session.json`; logs
  and rendered configs live under `.data/dev/runs/` (may contain dev secrets—do
  not commit).
- **Image cleanup:** Container mode uses stable per-checkout image tags
  (`localhost/romd-dev-<checkout id>-<service>:local`). Reclaim untagged or
  legacy per-run images safely with:

  ```sh
  mise run dev:clean-images --dry-run
  mise run dev:clean-images        # add --all to drop current cached images too
  ```

## Tests and manual container commands

See [contributing](../../CONTRIBUTING.md) for surface validation commands.
`mise run test` and `mise run test:integration` route through
`scripts/validation/run.py` and `scripts/validation/checks.json`, supplying the
selected engine's Testcontainers socket with Ryuk enabled.

Run individual registered checks rather than hand-writing `dotnet test` lines:

```sh
python3 scripts/validation/run.py --list --group backend
mise exec -- python3 scripts/validation/run.py --id backend.storage
mise exec -- python3 scripts/validation/run.py --group backend --keep-going
```

- **Validation artifacts:** Runs write `results.json` and per-check logs to
  `.artifacts/validation/<UTC>-<selector>-<random>/`, recording `revision`,
  `dirty` state, per-check statuses (`passed`, `failed`, `setup-failed`,
  `interrupted`, `not-run`), and `treeChangedDuringRun`. Commit before running
  if generating clean PR evidence.
- **Ad hoc commands:** Wrap manual `dotnet test --filter` or IDE runs so
  Podman's `DOCKER_HOST` and `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE` stay scoped
  to the child process (never export them globally in your shell):

  ```sh
  mise exec -- python3 scripts/containers/runtime.py test dotnet test tests/Romd.Hosting.IntegrationTests
  mise exec -- python3 scripts/containers/runtime.py engine ps
  mise exec -- python3 scripts/containers/runtime.py compose -f compose.dev.yaml config --quiet
  ```

  *(Podman children use `DOCKER_BUILDKIT=0` with the pinned Compose classic
  builder; prefer the mise-pinned Compose client over setting
  `ROMD_COMPOSE_PROVIDER`.)*
- **Runner changes:** Changing dev/container helpers requires `mise run dev:check`,
  `mise run agents:check`, and `mise run containers:smoke` per available engine.
  Search [known issues](known-issues.md) before retrying unexpected failures.

## Source workflow qualification

After changing source-runner or checkout-isolation code, run the opt-in smoke
suite against **committed HEAD** (refuses dirty tracked or non-ignored files):

```sh
mise run dev:smoke
mise run dev:smoke --parallel
```

- **What it tests:** Creates disposable linked worktrees beside the checkout (or
  under `--worktree-parent PATH`) and a dedicated PostgreSQL server; verifies
  worker-first readiness, OIDC PKCE login on all five endpoints, shared TS
  package watch reload, backend rebuild/error diagnostics/recovery, `backend-exited`
  + `dev:restart`, and clean shutdown. `--parallel` runs two concurrent stacks
  and verifies cross-checkout isolation.
- **Resource & privacy notes:** Bound phases with `--timeout SECONDS` (default
  `900`); `--parallel` needs extra RAM/disk and several minutes. Diagnostics
  save privately under `.artifacts/dev-smoke/` (`--evidence-parent PATH`). On
  failure, fixtures stay preserved for inspection rather than force-killed.
- **Scope:** Qualifies process, DB, and origin isolation on the tested
  platform/engine only—not UI, media playback, or release gates.
