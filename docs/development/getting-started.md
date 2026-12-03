# Source development

Start with [host prerequisites](#1-install-host-prerequisites) on a new
machine. From a bootstrapped checkout, run `mise run dev`, then open the admin
URL printed by the runner and use the [development sign-in](#development-sign-in).

- [Find URLs, check logs, or stop](#discover-and-stop-a-session)
- [Run the checks for your change](#tests-and-manual-container-commands)
- [Run a second stack in a worktree](#worktree-placement)
- [Frontend-only development](../../web/docs/development.md) or
  [manual host startup](../architecture/split-host-topology.md)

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

For Fedora rootless Podman, enable your user socket.

```sh
sudo dnf install git python3 podman clang
systemctl --user enable --now podman.socket
podman info
```

Keep SELinux enforcing and use the Unix socket. See
[Podman rootless setup](https://github.com/containers/podman/blob/main/docs/tutorials/rootless_tutorial.md)
for user ID mapping. For Docker, follow the
[Docker Engine install guide](https://docs.docker.com/engine/install/) or
your desktop app's setup. Confirm `docker info` works as your development user.

## 2. Restore pinned tools and select the engine

ROMD detects the engine when exactly one CLI is installed. To choose
explicitly, add this setting to the checkout's ignored `.mise.local.toml`.
Use `"docker"` for Docker.

```toml
[env]
ROMD_CONTAINER_ENGINE = "podman"
```

From the repository root, trust the mise configuration, restore dependencies,
and run the startup preflight.

```sh
mise trust
mise run bootstrap
mise run doctor
```

`bootstrap` installs the pinned tools and restores .NET and web dependencies
from the repository's lockfiles and manifests. Add `--console` for Flutter
work. `doctor` checks the tools, dependencies, container engine, ports, and
data paths. Use `mise run` for tasks and `mise exec --` for individual tool
commands. Both engines use the Docker Compose client pinned by mise.

After setting up or changing engines, `mise run containers:smoke` checks
PostgreSQL startup, networking, build-context exclusions, and volume
persistence using disposable fixtures. Before backend tests, use
`mise run doctor --tests` to check for extra prerequisites such as Linux
`clang`.

## 3. Start the application

| Mode | Command | Best for |
| --- | --- | --- |
| Source mode | `mise run dev` | Backend or full-stack work. Runs .NET hosts locally and PostgreSQL in a container. |
| Container mode | `mise run dev:containers` | Work against a stable backend or debug container builds. Run `mise run doctor --mode containers` for the preflight. |

These are the defaults for an ordinary checkout. For a linked worktree, use the
URLs in [`mise run dev:status`](#discover-and-stop-a-session).

| Surface | Browser origin | Container API origin | Source API origin |
| --- | --- | --- | --- |
| Admin | `http://localhost:5137` | `http://localhost:11337` | `http://localhost:5000` |
| Consumer | `http://localhost:5174` | `http://localhost:11338` | `http://localhost:5002` |
| Player | `http://localhost:5175` | Static container | Vite server |

### How managed startup behaves

| Mode | What reloads while the stack is running |
| --- | --- |
| Source | C#, JSON, and presentation asset edits rebuild the backend and restart the worker before the APIs. Vite reloads the portals and player. |
| Containers | Vite reloads the admin and consumer portals. For backend or browser player changes, press `Ctrl-C` and rerun `mise run dev:containers` to rebuild the images. |

If the portals take a while to open, look for `build-web-dependencies.log`.
The runner builds the shared TypeScript packages before Vite starts.

Source mode uses a database per checkout on shared dev PostgreSQL and stores
content in `.data/romd` by default. Container mode uses checkout-owned
volumes and takes its configuration from Compose. Each mode and engine
maintains its own accounts and data.

### Development sign-in

| Managed mode | Email | Password |
| --- | --- | --- |
| `mise run dev` / `dev:source` | `admin@localhost` | `ChangeMe123!` |
| `mise run dev:containers` | `admin@localhost` | `LocalDev123` |

On a fresh database, set `Romd__DefaultAdminEmail` /
`Romd__DefaultAdminPassword` (source mode) or `ROMD_DEFAULT_ADMIN_EMAIL` /
`ROMD_DEFAULT_ADMIN_PASSWORD` (container mode) to choose credentials.
For an existing account, use
[administrator recovery](../self-hosting/production-deployment.md#administrator-recovery).

The initial admin gets an **All Titles** draft library. Open **Libraries** to
review and publish it for the consumer portal. For a repeatable test library,
follow [development demo data](demo-data.md).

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

Print the checkout's URLs, runner status, PIDs, and log paths.

```sh
mise run dev:status
```

| State | What to do |
| --- | --- |
| `ready` | Open the reported admin or consumer URL. For a live API probe, request `/health/ready`. |
| `reload-failed` | Read the indicated build log, fix the compile error, and save a file to trigger another build. |
| `backend-exited` | Read the failed host's log. After fixing the cause, save a file or run `mise run dev:restart`. |
| `failed` | Read `error`, `failedComponent`, and `log` in the status output. |
| `interrupted` | The recorded runner no longer holds this checkout's lock. Treat the saved PIDs as historical. For container mode, inspect the selected engine for containers from this checkout before restarting. |

Use `Ctrl-C` in the runner terminal to stop this checkout's stack. Shared
development PostgreSQL keeps running. The session manifest is
`.data/dev/session.json`. Keep the logs and rendered configuration under
`.data/dev/runs/` private.

After stopping a container-mode run, preview removal of this checkout's
untagged and legacy images with `mise run dev:clean-images --dry-run`.
Run without `--dry-run` to reclaim them. Current cached images are kept
unless you pass `--all`.

## Tests and manual container commands

Choose the gate for the surface you changed. See
[Contributing](../../CONTRIBUTING.md) for the full validation matrix.

| Change | Check |
| --- | --- |
| Documentation | `mise run agents:lint` |
| Backend | `mise run dotnet:style -- --base origin/main`, then `mise run test` |
| Host behavior or composition | Backend checks plus `mise run test:integration` |
| Development runner or container tooling | `mise run dev:check`, `mise run agents:check`, and `mise run containers:smoke` for each available engine |

The backend tasks configure Testcontainers for the selected engine, with Ryuk
enabled. The registered host integration check clears the four development
PostgreSQL and Hangfire connection strings from the test process. Fixtures
that use a database supply their own connection strings.

For a focused check during development, use the validation registry.

```sh
mise exec -- python3 scripts/validation/run.py --list --group backend
mise exec -- python3 scripts/validation/run.py --id backend.storage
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

For an unexpected failure, search [known issues](known-issues.md) by the
failing command or error text.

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
