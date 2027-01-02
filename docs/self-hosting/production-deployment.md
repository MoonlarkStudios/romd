# Production deployment

Run ROMD on one Linux server with Docker Compose: PostgreSQL 18, one worker,
the admin and consumer portals, and an isolated browser player. The release
bundle uses digest-pinned images and needs no source checkout or SDK. You provide
local storage, HTTPS ingress, and backups.

Install the latest stable release on **Linux amd64**. See
[which release to install](README.md#which-release-to-install) for release
selection and [source development](../development/getting-started.md) for
running from a checkout. Ottercade native builds remain experimental.

- **New server:** Start with the [quick start](#quick-start).
- **Existing server:** Jump to [upgrade](#upgrade),
  [administrator recovery](#administrator-recovery), or
  [backup and restore](#backup-and-restore).

## Quick start

Serve ROMD over HTTPS on your local network. You need a Linux amd64 server with
Docker and Compose v2.25 or newer; no domain or third-party account is needed.

Pick one hostname or fixed IP address for `ROMD_HOST` and check that client
devices can reach it. Every device uses that same name or address and trusts
the installation's certificate authority in step 4.

1. Download the bundle and its `.sha256` file from
   [Releases](https://github.com/MoonlarkStudios/romd/releases). Replace
   `vX.Y.Z` with the release tag and run this from the download directory.

   ```bash
   tag=vX.Y.Z
   sha256sum --check "romd-$tag-deployment.tar.gz.sha256" &&
     tar -xzf "romd-$tag-deployment.tar.gz" &&
     cd "romd-$tag"
   ```

   To verify build provenance, see [release artifacts](#release-artifacts).
2. Create a private `.env` with the server name and first administrator. Replace
   the password placeholder before starting ROMD. Use at least 12 characters
   with uppercase, lowercase, and a digit. See `.env.example` for optional
   settings.

   ```bash
   (umask 077; cat > .env <<'EOF'
   ROMD_HOST=nas.local
   ROMD_DEFAULT_ADMIN_EMAIL=you@example.com
   ROMD_DEFAULT_ADMIN_PASSWORD='REPLACE_WITH_YOUR_OWN_PASSWORD'
   EOF
   )
   ```

3. Start ROMD (creates database passwords, signing secrets, and the TLS cert):

   ```bash
   docker compose up -d --wait --wait-timeout 240
   ```

4. Export ROMD's CA certificate and install it as a trusted root certificate on
   each client device (phones and consoles included):

   ```bash
   docker compose cp ingress:/etc/romd/tls/ca.crt romd-ca.crt
   ```

   ROMD's generated CA is constrained to its configured DNS names and their
   subdomains, or the configured IP addresses. To use your own certificate
   or proxy, see [Choose ingress](#choose-ingress).
5. Open the admin portal at `https://nas.local:7664`, sign in, and follow
   [your first library](../features/first-library.md). The consumer portal runs
   on `:7663` and the player on `:7665`.

After signing in, remove `ROMD_DEFAULT_ADMIN_PASSWORD` from `.env`. If you
used a temporary bootstrap password, change it in the admin portal.

To keep an existing library intact, follow
[Copy from an existing library](configuration.md#copy-from-an-existing-library).
For a folder where ROMD removes successfully imported files, configure a
[drop folder](configuration.md#drop-folder-behavior).

## Prerequisites and configuration

- **Host tools:** Docker with Compose v2.25+, Bash, Python 3, OpenSSL, and
  `shasum` / `sha256sum`.
- **Storage & network:** Keep PostgreSQL and ROMD data on local `ext4`/`btrfs`
  storage (never SMB/NFS mounts). Allow outbound HTTPS for DAT subscriptions and
  metadata providers.
- **Origins:** Admin, consumer, and player require exact HTTPS origins with no
  trailing slash. Consumer and player must be separate origins on the same
  site (sibling subdomains or separate ports work). Do not disable issuer or
  proxy validation.
- **Configuration & `.env`:** Unpack `romd-<version>-deployment.tar.gz` into its
  own directory, copy `.env.example` to `.env` (`chmod 600 .env`), and keep
  plaintext secrets out of Git. Record `COMPOSE_FILE` (relative to the release
  directory) and `COMPOSE_PROJECT_NAME` in `.env` so operational scripts pick
  them up automatically.
- **Generated secrets:** On every start, `romd-init`
  [generates database passwords and signing secrets](configuration.md#generated-secrets-and-certificates)
  once without overwriting existing ones. If an overlay replaces `romd-data`
  with a bind mount, mount the same directory on `romd-init` at `/init/data`.
  Never delete `romd-secrets-*` volumes without also replacing the database
  volume (PostgreSQL keeps the initialized passwords).
- **Uploads & temp buffers:** ROM uploads stream up to `Romd__MaxUploadBytes`
  (default 64 GiB); keep roughly 2× the largest file size free in the data
  volume for in-flight workspace + CAS staging. Admin exclusively locks
  `ASPNETCORE_TEMP` (if configured) to clean abandoned `ASPNETCORE_*.tmp` files;
  never delete `.romd-request-buffers.lock`, and stop older pre-lease admin
  containers before starting a new release.
- **Optional integrations:** Leave IGDB credentials empty in `.env` to manage
  them through **Integrations** in the UI. For
  [path imports](configuration.md#path-import), mount the source at the exact
  same container path on admin and worker (`Romd__AllowedImportPaths__*`), with
  read-write access on the worker for drop-folder moves.

## Release artifacts

Each release on [Releases](https://github.com/MoonlarkStudios/romd/releases)
ships immutable, digest-pinned Linux amd64 artifacts (ignore `sha-<commit>`
staging tags; there is no `latest` tag):

- `compose.yaml` & `images.env`: production topology and exact image digests
- `manifest.json` & `.env.example`: release metadata and configuration template
- `deploy/postgres/init/` & `deploy/examples/`: DB init and ingress overlays
- `scripts/backup/` & `scripts/deployment/`: backup/restore, validation, and verify tools
- `docs/`: this runbook, [configuration](configuration.md), and [media processing](media-processing.md)
- `mame0289.tar.gz` & `romd-vX.Y.Z-attestations.jsonl`: corresponding MAME source and signed SBOM/provenance attestations

Verify integrity and build provenance with the
[GitHub CLI](https://cli.github.com/) (no login required):

```bash
sha256sum --check romd-vX.Y.Z-deployment.tar.gz.sha256
gh attestation verify romd-vX.Y.Z-deployment.tar.gz \
  --bundle romd-vX.Y.Z-attestations.jsonl --repo MoonlarkStudios/romd
```

The verified bundle records the exact image digests. To verify the images
individually, see
[verify a release](../maintainers/release-metadata.md#verify-a-release).

Keep the release files together and store installation-specific settings in
your infrastructure repository. Run matching worker and API images from
the same release, with the temporary exception described in
[CHD decoder upgrades](#chd-decoder-upgrades).

## Choose ingress

Keep `COMPOSE_PROJECT_NAME` stable across upgrades so Docker reuses the same
database and data volumes.

### Network boundaries

Compose creates four project-scoped networks automatically:

| Network | Members | Carries |
| --- | --- | --- |
| `backend` | PostgreSQL, worker, admin, consumer | Database connections and outbound provider requests |
| `ingress-admin` | ingress, admin | Admin portal and API |
| `ingress-consumer` | ingress, consumer | Consumer portal and API |
| `ingress-player` | ingress, player | Browser player |

Each API binds HTTP only on its dedicated ingress network address (discovered via
a unique Compose DNS alias) plus loopback for health checks, and accepts
forwarded headers from its ingress network alone. As a result, admin, consumer,
and player cannot reach each other's listeners directly, and stale container IPs
fail with `502` rather than reaching another surface.

> [!NOTE]
> Network isolation is not full process isolation: admin, consumer, and worker
> still share the data volume (including token and delivery signing keys). Each
> service keeps a distinct PostgreSQL role.

**Worker PID-1 requirement:** Any custom overlay must preserve `init: false`, a
private PID namespace, and the image entrypoint on `romd-worker`. The worker
must run as PID 1 in its own namespace so container recreation cleanly
extinguishes child processes and recovers media leases without querying foreign
PIDs. Deployment validation rejects `init: true` or shared PID namespaces. Fatal
startup failures exit with status `1`. (Runs recorded under historical `init: true`
workers retain their custody records and require
[media recovery](media-processing.md#recovery).)

Run `docker compose` directly from the release directory, or use
`scripts/deployment/compose.sh` from anywhere (`ROMD_ENV_FILE` selects an
alternate env file).

### Built-in ingress

The default nginx ingress serves HTTPS on one `ROMD_HOST` across three ports:
consumer (`7663` / `ROMD_CONSUMER_PORT`), admin (`7664` / `ROMD_ADMIN_PORT`),
and player (`7665` / `ROMD_PLAYER_PORT`), bound to `ROMD_BIND`. Plain HTTP on
those ports redirects to HTTPS.

- `ROMD_HOST` must be **lowercase** and match what clients use (DNS name or IP).
  The ingress rejects unrecognized host headers.
- **Generated cert (default).** `romd-init` checks the certificate when the
  stack starts. It reissues the 825-day leaf certificate when it has 30 days
  or less remaining. For an always-on stack, see
  [renewal and CA replacement](configuration.md#tls-certificate-renewal).
- **Your own cert:** Set `ROMD_TLS_DIRECTORY` to an absolute directory holding
  `fullchain.pem` and `privkey.pem` valid for `ROMD_HOST`. ROMD will not
  overwrite them.

To replace the built-in port-based listeners, add one overlay from
`deploy/examples/` to `COMPOSE_FILE` in `.env` and set all three
`ROMD_*_PUBLIC_URL` variables:

| Overlay | Use it for |
| --- | --- |
| `deploy/examples/https/compose.yaml` | Three hostnames on one HTTPS port with your own certificate |
| `deploy/examples/cloudflare/compose.yaml` | Cloudflare Tunnel, with no published ports |
| `deploy/examples/proxy/compose.yaml` | Your own reverse proxy; removes the built-in ingress |

### Existing reverse proxy

Add `deploy/examples/proxy/compose.yaml` to remove the built-in ingress. Both
APIs and the player listen on port `8080`; keep PostgreSQL and `romd-worker`
unpublished.

**Containerized proxy on the same host:** Join the three `ingress-*` networks
(start ROMD first so they exist) and proxy to `romd-admin:8080`,
`romd-consumer:8080`, and `romd-player:8080` using request-time DNS resolution
so recreated containers are picked up automatically:

```yaml
services:
  proxy:
    networks: [ingress-admin, ingress-consumer, ingress-player]
networks:
  ingress-admin: {external: true, name: romd_ingress-admin}
  ingress-consumer: {external: true, name: romd_ingress-consumer}
  ingress-player: {external: true, name: romd_ingress-player}
```

**External or host-network proxy:** Publish `8080` on loopback/private IPs via
a custom overlay and restore wildcard binding plus the exact trusted proxy IP
(usually the Docker network gateway):

```yaml
services:
  romd-admin:
    ports: ["127.0.0.1:8081:8080"]
    environment:
      Romd__IngressListener__NetworkAlias: ""
      ASPNETCORE_URLS: http://+:8080
      Romd__ForwardedHeaders__KnownProxies__0: 172.20.0.1
  romd-consumer:
    ports: ["127.0.0.1:8082:8080"]
    environment:
      Romd__IngressListener__NetworkAlias: ""
      ASPNETCORE_URLS: http://+:8080
      Romd__ForwardedHeaders__KnownProxies__0: 172.20.0.1
  romd-player:
    ports: ["127.0.0.1:8083:8080"]
```

Proxy requirements:

- **Headers & TLS:** Serve all three origins over HTTPS, reject unknown `Host`
  headers, overwrite incoming `X-Forwarded-*` headers, and never expose a
  plaintext listener that allows untrusted clients to claim HTTPS.
- **WebSockets & body limits:** Enable WebSocket upgrades on admin `/hubs/*`.
  Allow `Romd__MaxUploadBytes + 2 MiB` on ROM upload routes, 34 MiB on DAT and
  artwork routes, and ~28.6 MiB elsewhere. Preserve escaped request URIs
  (spaces, `%`, `#`).
- **Streaming & compression:** Disable proxy response buffering for `/vfs/`,
  `/delivery/`, `/api/download-tickets/`, and
  `/api/releases/{releaseId}/cd-archive`. Leave proxy gzip disabled on API
  responses so ETags and byte ranges stay intact.
- **WebDAV (optional):** To enable VFS in Compose, set `ROMD_VFS_ENABLED=true`
  in `.env` (optional: `ROMD_VFS_MAX_REQUESTS` default `8`,
  `ROMD_VFS_MAX_REQUESTS_PER_USER` default `4`, `ROMD_VFS_MAX_DIRECTORY_ENTRIES`
  default `20000`). Verify authenticated `PROPFIND`, `HEAD`, and ranged `GET`
  under `/vfs/`, preserving `Authorization`, `Range`, `ETag`, and
  `Content-Range`.

### Ingress diagnostics and credentials

> [!CAUTION]
> Download capability tokens appear in URL paths, and OAuth, device-flow, and
> SignalR credentials can appear in query strings. Never retain raw request
> lines, URLs, query strings, `Authorization`/`Cookie` headers, or unsanitized
> upstream errors in proxy, tunnel, or access logs.

The bundled nginx examples emit sanitized JSON `ingress_request` logs (surface,
generated request ID, status, bytes, timings) and discard request-level error
URIs. Do not enable nginx debug logging on credential-bearing traffic, and apply
the same rule to external reverse proxies and Cloudflare logs.

### HTTPS nginx example

Provide `fullchain.pem` and `privkey.pem` covering all three hostnames in
`ROMD_TLS_DIRECTORY`, and set all three `ROMD_*_HOST` variables (uses the same
networks as the built-in ingress; binds loopback by default—set
`ROMD_HTTPS_BIND` and `ROMD_HTTPS_PORT`):

```bash
export COMPOSE_PROJECT_NAME=romd
export COMPOSE_FILE=compose.yaml:deploy/examples/https/compose.yaml
```

Serve the public HTTPS listener on port `443` (templates forward the hostname
without a port, so non-default ports can break OAuth issuer/callback URLs). To
override the pinned nginx image, set `ROMD_NGINX_IMAGE` to a digest-pinned
reference.

### Cloudflare Tunnel example

Set all three `ROMD_*_HOST` variables plus your tunnel token (override pins with
digest-pinned `ROMD_NGINX_IMAGE` / `ROMD_CLOUDFLARED_IMAGE`):

```bash
export COMPOSE_PROJECT_NAME=romd
export COMPOSE_FILE=compose.yaml:deploy/examples/cloudflare/compose.yaml
```

In Cloudflare, route all three public HTTPS hostnames to `http://ingress:80`
(the overlay isolates the connector and ingress on a dedicated `tunnel` network
with no published ports; `validate.sh` rejects publishing port 80 or connector
ports).

- **Visitor IP integrity:** Keep Cloudflare Pseudo IPv4 **Off** or **Add
  Header** (never **Overwrite Headers**), disable **Remove visitor IP headers**,
  and do not place a same-zone Worker in front of these routes. nginx extracts
  `CF-Connecting-IP` from the tunnel peer and passes one trusted hop to ROMD
  (missing or malformed headers return `400`).
- **Proxy rules:** Disable caching and interactive bot/WAF challenges for
  authentication, discovery, and API routes. Note that Cloudflare Free/Pro
  plans cap request bodies at ~100 MB, so large ROM uploads require a direct LAN
  HTTPS route or [path import](configuration.md#path-import).

## Fresh installation

Run from the extracted release directory after configuring `.env`:

```bash
scripts/deployment/validate.sh &&
  scripts/deployment/compose.sh pull &&
  scripts/deployment/compose.sh up -d --wait --wait-timeout 240 &&
  scripts/deployment/verify.sh
```

(`linux/arm64` builds images locally instead of pulling; see
[CHD media binaries](#chd-media-binaries).)

On first boot, PostgreSQL initializes roles; `romd-worker` migrates schemas,
verifies its [media child](media-processing.md), runs seeders, and writes its
startup marker before APIs become ready (`/health/ready`). Verify discovery,
both portals, admin login, player config, and a small test import/download
through your actual ingress. Monitor admin readiness details for degraded
worker heartbeat, outbox, or disk checks (degraded readiness still returns
`200`).

## Administrator recovery

If no administrator can sign in, an operator on the Docker host can issue a
one-hour, single-use recovery URL for an **existing active administrator**
(use the account's current email):

```bash
scripts/deployment/compose.sh exec -T romd-worker dotnet /app/romd-worker.dll --recover-admin owner@example.com
```

> [!WARNING]
> Treat the JSON `recoveryUrl` output as a secret credential—keep it out of
> logs, tickets, and transcripts.

- Issuance immediately revokes that account's sessions, OAuth tokens, and prior
  recovery links, rotates its security stamp, and logs a system audit event.
- The command never creates accounts, grants roles, unsuspends accounts, or
  migrates schemas (and refuses suspended/pending accounts).
- Source-checkout equivalent (using the installation's DB connection and portal
  origin): `dotnet run --project src/Romd.Worker.Host -- --recover-admin owner@example.com`.

## Upgrade

Check the target release's notes for the exact stable version qualified as
an in-place upgrade starting point. For any other starting version, including
the retired migration chain, use new database and data volumes. Keep the
previous installation and its matching backups for recovery.

The worker checks the migration history before applying pending migrations
and publishes schema readiness before the APIs start. If it refuses an
existing database, recover the database and its migration history together
from a matching backup. See the
[database and installation boundary](configuration.md#database-and-installation-boundary)
and the [schema workflow](../development/dotnet-development.md#postgresql-schema).

> [!IMPORTANT]
> Installations that still use continuous Zstandard (`.zst`) content objects
> require a fresh install. Releases from `2026-09-27` onward cannot read that
> content after an upgrade or restore.

1. Stage and verify the new release bundle in a **separate directory**, keeping
   the old bundle and `.env` intact.
2. With the same `COMPOSE_PROJECT_NAME`, configuration, and mounts, run
   `validate.sh` and `compose.sh pull` from the new directory before interrupting
   the live stack (`linux/arm64` builds images instead).
3. Take a [full backup](#backup-and-restore) with the **currently running
   release's** scripts. Keep its `manifest.json` with the backup artifacts.
4. From the old release directory, stop admin, consumer, and worker before
   starting the new worker. The backup script restarts these services on
   completion.

   ```bash
   scripts/deployment/compose.sh stop romd-admin romd-consumer romd-worker
   ```
5. If the release changes the CHD decoder, continue with
   [CHD decoder upgrades](#chd-decoder-upgrades). For retained RVZ discs,
   plan for [RVZ decoder re-verification](media-processing.md#rvz-decoder-re-verification)
   when the managed build changes or its identity is unknown. The same
   retained verification pass covers both formats. For an RVZ-only change,
   start PostgreSQL, the worker and admin as in step 2 of the decoder
   upgrade, keep the old consumer stopped, verify the discs, then start
   the full stack and verify it as in step 4.

   For upgrades requiring neither procedure, start PostgreSQL and the
   worker first from the new release directory, then start the rest of
   the stack.

   ```bash
   scripts/deployment/compose.sh up -d --wait --wait-timeout 240 postgres romd-worker &&
     scripts/deployment/compose.sh up -d --wait --wait-timeout 240 &&
     scripts/deployment/verify.sh
   ```

6. Verify login, discovery, and **Settings → Server** (**Version** shows the
   bundle tag; **Build** shows the compiled tag/commit—stable releases reuse
   their RC image tag; `GET /api/server/info` exposes both).
7. When upgrading from single-library accounts, check **Users → Access**
   for an existing test account. Its assigned library should be marked
   **Starting**. Accounts without an assignment should still have no
   access. Existing WebDAV connections stay with their original library.
   Verify a known file before and after switching libraries in the web
   portal. Keep the worker, both APIs and both portals on matching builds.
8. After an upgrade or rollback, open the consumer portal in an existing
   test profile. Check a saved game's preview, Resume and a new launch.
   An earlier release may have left an old page in the browser cache.
   If the player requests scripts from the previous version, close other
   ROMD tabs and reload the portal while bypassing the HTTP cache. Keep
   site data and browser storage intact to protect local saves. Check
   that the proxy preserves the origins and the cache policy on HTML
   and `/player-config.json`.

Plan PostgreSQL major upgrades separately. After a ROMD schema change,
roll back by restoring the pre-upgrade backup into empty volumes with the
previous release.

### Upgrading from a release with the `edge` network

Upgrading from `v0.1.0-rc.8` or earlier automatically moves services from the
shared `edge` network onto [per-surface networks](#network-boundaries) while
keeping volumes, secrets, CA, and `.env` intact:

- **Remove deprecated `.env` keys:** `ROMD_EDGE_SUBNET`,
  `ROMD_EDGE_DYNAMIC_RANGE`, `ROMD_TRUSTED_PROXY`, `ROMD_ADMIN_EDGE_IP`,
  `ROMD_CONSUMER_EDGE_IP`, `ROMD_PLAYER_EDGE_IP`, and `ROMD_CLOUDFLARED_EDGE_IP`
  have no effect; `scripts/deployment/compose.sh logs romd-init` lists any
  still present.
- **Delete the unused network** once verified: `docker network rm romd_edge`
  (substitute your `COMPOSE_PROJECT_NAME`).
- **Update custom overlays:** Remove `edge` network attachments and fixed IPs
  (attach custom proxies to the three `ingress-*` networks as shown in
  [existing reverse proxy](#existing-reverse-proxy)). For Cloudflare Tunnel,
  `up -d` recreates ingress and connector together.

*(Exercised with Compose v2.25.0, v5.5.1, and v5.7.0.)*

### Returning to a worker without the media or interactive enrichment queue

Before downgrading to a worker release that lacks the `media` or
`enrichment_interactive` Hangfire queues, stop the worker and requeue pending
deliveries back to `default` / `enrichment`:

```bash
scripts/deployment/compose.sh stop romd-worker
scripts/deployment/compose.sh exec -T postgres psql -v ON_ERROR_STOP=1 -U romd_bootstrap -d romd \
  -c "UPDATE hangfire.jobqueue SET queue = CASE queue WHEN 'media' THEN 'default' ELSE 'enrichment' END WHERE queue IN ('media', 'enrichment_interactive')"
```

Then start the older worker (still subject to the general schema rollback
rules above).

### Returning to a worker without import manifest version 3

Let running path/server-folder imports finish before starting an older worker
that only understands manifest v2 (otherwise move-mode originals remain on disk
and copy-mode jobs only finish archives).

## Backup and restore

A backup set captures PostgreSQL schemas and roles, the ROMD data directory
including content and keys, and the generated CA when present. Treat the set
as secret material. Keep it off-host with a secure copy of `.env` and the
matching release bundle.

```bash
scripts/backup/backup.sh /absolute/backup/destination
```

`backup.sh` briefly stops the three ROMD hosts (keeping PostgreSQL running),
captures the set with root-owned one-shot helpers to preserve file ownership,
writes `manifest.json` with SHA-256 digests and schema versions, and restarts
the hosts. Each new backup set is created in a private directory owned by the
account that ran the backup.

### Restore into an empty project

1. Keep the original installation offline during recovery. If you are
   restoring on the same host, stop the original ingress or release its
   listeners before starting the restored ingress.
2. Unpack the matching release into a separate directory and copy the saved
   installation settings. Set `COMPOSE_PROJECT_NAME=romd-restore` in the
   target `.env`, or choose another unused name. Both bundles default to
   `romd`, so changing directories alone selects the same project on the
   same engine. Make sure any shell override agrees with the target name.
3. Use empty destination volumes. If an overlay uses explicit volume names
   or host bind mounts for PostgreSQL, ROMD data, or generated TLS state,
   assign separate names or directories before running Compose.
4. Run the restore from the target release directory.

   ```bash
   scripts/deployment/compose.sh up -d --wait postgres &&
     scripts/deployment/compose.sh create --no-recreate romd-worker &&
     scripts/backup/restore.sh /absolute/path/to/backup-set &&
     scripts/deployment/compose.sh up -d --wait --wait-timeout 240 postgres romd-worker &&
     scripts/deployment/compose.sh up -d --wait --wait-timeout 240 &&
     scripts/deployment/verify.sh
   ```

`restore.sh` checks the target is empty and validates the manifest and roles.
It restores Hangfire jobs and schedules while omitting transient lock records
owned by processes from the source installation.
After start, verify that the restored server has the expected instance ID,
that you can sign in, and that a known library download matches its expected
hash.

*(For non-Compose setups, `ROMD_BACKUP_MODE=local`, `ROMD_BACKUP_PG_EXEC`, and
`ROMD_BACKUP_DATA_DIR` are supported with all writers stopped;
`ROMD_BACKUP_COMPOSE` overrides the Compose command.)*

## CHD media binaries

Server images include pinned native CHD binaries built from source (`libchdr` at
`/app/native/libchdr/` on admin, consumer, and worker; `chdman` at
`/app/native/chdman/` on worker only), verified against `build-manifest.json` at
startup (`native-media` readiness check). There is no opt-out on server images.

- **ARM64 source builds:** Prebuilt releases are `linux/amd64` only. On
  `linux/arm64`, build from a clean release-tag checkout and replace the four
  `ROMD_*_IMAGE` entries in `images.env` (keep `ROMD_POSTGRES_IMAGE`, and use
  fresh tags rather than rebuilding a tag in place):

  ```bash
  version="$(git describe --tags --exact-match)"
  revision="$(git rev-parse HEAD)"
  for service in admin consumer worker player; do
    docker build --platform linux/arm64 --target "romd-$service" \
      --build-arg "ROMD_RELEASE_TAG=$version" --build-arg "ROMD_SOURCE_REVISION=$revision" \
      --tag "romd-$service:$version" .
  done
  ```

  After editing `images.env` in the extracted bundle, run Compose through
  `scripts/deployment/compose.sh` so it uses the locally built images.
  To pre-pull dependencies before a fresh install or upgrade, run
  `scripts/deployment/compose.sh pull postgres`. For a fresh install, use
  `scripts/deployment/compose.sh up -d --wait --wait-timeout 240` as the
  Quick Start command. For an upgrade, follow the [worker-first procedure](#upgrade).

- **CHD encode timeouts:** Default to `1200` s CPU/wall (`600` s for RVZ and
  inspection). Keep `Romd:Media:ChdEncodeCpuTimeoutSeconds` and
  `Romd:Media:ChdEncodeWallTimeoutSeconds` identical on admin and worker; see
  [configuration](configuration.md#media-processing) and
  [media processing](media-processing.md#known-limitations).
- **MAME GPL-2.0 notice:** `chdman` is built from MAME (`mame0289.tar.gz`,
  SHA-256 `0929cc749afabcef892900e10dd90bd8b05f94a7dde8f367ac6a5d2082589f84`),
  attached to each GitHub release with notices inside the worker image at
  `/usr/share/doc/romd/native/chdman/notices/`. Redistributing the worker image
  requires providing that source archive.

See [media status](../architecture/media-status.md#qualification-status) for
per-architecture qualification status.

### CHD decoder upgrades

ROMD serves a stored CHD (or reconstructs an original from one) only if it has
verification evidence under the running host's exact decoder tuple:
`(RID, libchdr upstream pin, NativePolicy.BuildRecipeVersion)`. Because ROMD does
not keep the original ISO alongside a verified CHD, changing any field of the
decoder tuple (such as Native Build Recipe 1 → 2) makes existing CHDs
unavailable in both `chd` and `original` form until re-verified.

Use this sequence for a decoder change within a supported upgrade. If you
need access to critical CHDs during the rollout, export them beforehand with
`GET /api/roms/{romId}/download?format=chd`.

1. Complete [Upgrade](#upgrade) steps 1–4. Use the old release to take the
   full backup and stop all three ROMD hosts.
2. From the new release directory, start PostgreSQL and the new worker first.
   Then start the new admin with the same decoder settings.

   ```bash
   scripts/deployment/compose.sh up -d --wait --wait-timeout 240 postgres romd-worker &&
     scripts/deployment/compose.sh up -d --wait --wait-timeout 240 --no-deps romd-admin
   ```

   To serve existing CHDs during re-verification, compare the following
   values to `romdSchemaVersion` and `hangfireSchemaVersion` in the backup's
   `manifest.json`.

   ```bash
   scripts/deployment/compose.sh exec -T postgres psql -v ON_ERROR_STOP=1 -qtA -U romd_bootstrap -d romd \
     -c 'SELECT version FROM romd.romd_schema WHERE singleton' \
     -c 'SELECT version FROM hangfire.romd_schema WHERE singleton'
   ```

   If both versions match, run the following from the **old** release
   directory and check that its consumer is healthy.

   ```bash
   scripts/deployment/compose.sh up -d --wait --wait-timeout 240 --no-deps romd-consumer
   ```

   If the versions differ or the old consumer stays unready, start the new
   consumer instead. CHDs that lack evidence for the new decoder will become
   available as step 3 re-verifies them.
3. **Re-verify retained CHDs.** Follow
   [CHD decoder re-verification](media-processing.md#chd-decoder-re-verification)
   to cover the entire retained library and check the results in **Jobs**
   before switching consumers. Pause new PS1/PS2 imports and exports during
   this window. If you switch early, any CHDs still awaiting verification
   will remain unavailable on the new consumer.
4. From the new release directory, start the full stack and verify it.
   Confirm sign-in, discovery, and the installed version as in step 6 under
   [Upgrade](#upgrade). After cutover, check the formats you retain.
   Open a known CHD through the consumer. For RVZ, request a fresh manifest
   and download a verified disc through the consumer. For GameCube, also
   test a fresh launch and, where available, restore a previous save with
   the same account, profile and player origin.

   ```bash
   scripts/deployment/compose.sh up -d --wait --wait-timeout 240 &&
     scripts/deployment/verify.sh
   ```

**Operational caveats:**

- **Pre-upgrade download links & VFS:** Previously issued delivery targets fail
  after a decoder change (request a fresh target). VFS still lists unverified
  CHD members, returning `503` (`Consumer.Vfs.InconsistentProjection`) until
  re-verified.
- **Runtime re-verification failure:** A failed native check during a read marks
  `native-media` unready on admin/consumer (or silently stops CHD work on the
  worker) until the container is restarted.
- **Rollback:** Roll admin/consumer back to an image whose tuple still has
  evidence (if schema version still matches), or re-upload the exact CHD
  (re-uploading an ISO does not replace a higher-ranked CHD).

#### Platform qualification before activation

Published releases remain `linux/amd64` only. Activating or qualifying another
RID or native build recipe requires maintainers to record private evidence for:

1. Native build checks, decoder regressions, and the 1,800 s/target
   `mise run fuzz:libchdr:gate` run (sanitizer canaries + parity).
2. Real-disc DVD-5/DVD-9 `mise run e2e:chd -- --checkpoint encoding` runs
   (reproducibility, hashes, active-encode recovery, malformed isolation).
3. Retained-CHD upgrade drill (`scripts/e2e/chd_cd_upgrade.py`) on real discs
   from the previous decoder tuple.
4. Stock-image `--image-defaults` CHD drill, source Compose smoke, and
   downloaded-bundle qualification on the native target (never inferred from
   emulation or another recipe).

See [media status](../architecture/media-status.md#qualification-status) and
[release readiness](../maintainers/release-readiness.md).

## Release validation

See
[packaged release qualification](../maintainers/packaged-release-qualification.md)
for maintainer bundle gates. Operators should install and upgrade strictly
within the scope stated in each release's notes.

## Maintainer release candidates

See
[versions and promotion](../maintainers/release-readiness.md#versions-and-promotion)
and
[immutable publication](../maintainers/release-metadata.md#immutable-publication).
