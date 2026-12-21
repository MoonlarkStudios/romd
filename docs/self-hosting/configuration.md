# Configuration

ROMD uses the standard .NET configuration hierarchy: tracked `appsettings.json`,
ignored local `appsettings.Development.json`, environment variables, and
command-line arguments (later providers override earlier ones).

In environment variables, replace each `:` with `__` (and use `__0`, `__1` for
arrays):

```sh
export Romd__DataDirectory=/var/lib/romd
export Romd__Auth__AdminSpa__RedirectUris__0=https://admin.example.com/auth/callback
```

This reference covers operator-configurable settings. Tracked enrichment
defaults live in `src/Romd.Admin.Host/appsettings.json`; local development
overrides belong under each host project root (project-local files are never
shared across hosts). Container deployments supply installation and secret
settings via `compose.yaml` and `.env`.

For supported deployment topology and credentials, see
[production deployment](production-deployment.md). For local development
credentials, see [development sign-in](../development/getting-started.md#development-sign-in).

## Database and installation boundary

ROMD requires **PostgreSQL 18**. The worker provisions the application and
Hangfire schemas. The application baseline is
`20261031050000_FreshMediaBaseline`. Before migrating, the worker rejects
unknown migration IDs and existing schemas with an empty or missing history.
Keep the migration history alongside its database when restoring.

Use the target release's notes to decide whether you can upgrade in place.
Backups record the installed versions in `romdSchemaVersion` and
`hangfireSchemaVersion` in `manifest.json`. See the
[upgrade procedure](production-deployment.md#upgrade).

Compose populates database connection strings from role passwords; directly
hosted processes must supply them explicitly (no defaults):

| JSON path | Environment variable | Owning host | Purpose |
| --- | --- | --- | --- |
| `ConnectionStrings:Romd` | `ConnectionStrings__Romd` | All three hosts | Application database, using that host's runtime role |
| `ConnectionStrings:Hangfire` | `ConnectionStrings__Hangfire` | All three hosts | Shared Hangfire database, using that host's runtime role |
| `ConnectionStrings:RomdProvisioning` | `ConnectionStrings__RomdProvisioning` | Worker only | Application schema provisioning credential |
| `ConnectionStrings:HangfireProvisioning` | `ConnectionStrings__HangfireProvisioning` | Worker only | Hangfire schema provisioning credential |

API hosts must never receive provisioning credentials. See
[host ownership](../architecture/split-host-topology.md).

## Core settings

| JSON path | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `Romd:DataDirectory` | `Romd__DataDirectory` | Platform user-data directory | Shared root for CAS content, media, logs, Data Protection keys, and the OpenIddict signing key. Every host in an instance must share this directory. |
| `Romd:JwtSecret` | `Romd__JwtSecret` | Insecure development value | Token-encryption key material. Set a unique value of at least 32 characters outside local development. |
| `Romd:DefaultAdminEmail` | `Romd__DefaultAdminEmail` | `admin@localhost` | Email for the initial administrator account. |
| `Romd:DefaultAdminPassword` | `Romd__DefaultAdminPassword` | `ChangeMe123!` in Development (`LocalDev123` in dev containers) | Initial administrator password. Required outside Development while creating the first human account; ignored afterward. Remove it after bootstrap. |
| `Romd:MaxUploadBytes` | `Romd__MaxUploadBytes` | `68719476736` (64 GiB) | Maximum ROM upload file size in bytes (must not exceed `Romd:Storage:MaxContentSize`). Requests allow +2 MiB for multipart overhead; DAT/artwork routes allow 34 MiB; other routes use ASP.NET Core's ~28.6 MiB default. |
| `Romd:Storage:WritePolicy` | `Romd__Storage__WritePolicy` | `SeekableZstandard` | New CAS object format: `SeekableZstandard` (falls back to `Raw` if savings < 5%) or `Raw`. Reads never depend on this setting. |
| `Romd:Storage:SeekableFrameSize` | `Romd__Storage__SeekableFrameSize` | `262144` (256 KiB) | Uncompressed bytes per frame for new seekable objects (`65536`–`1048576`). Existing objects keep their own frame size. |
| `Romd:Storage:SeekIndexCacheBytes` | `Romd__Storage__SeekIndexCacheBytes` | `67108864` (64 MiB) | Memory budget for seek tables shared by positional readers (`0` disables sharing). A 64 GiB object at 256 KiB frames uses a 3 MiB table. |
| `Romd:Storage:MaxContentSize` | `Romd__Storage__MaxContentSize` | `68719476736` (64 GiB) | Largest CAS object accepted on write from any source (upload, path import, or artwork). Reads never depend on this setting. |
| `Romd:ReadinessMarkerPath` | `Romd__ReadinessMarkerPath` | Unset | Optional ephemeral marker written after worker startup services complete, used by production Compose readiness checks. |

## Host and authentication settings

| JSON path | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `Romd:AdminHost:JwtAudience` | `Romd__AdminHost__JwtAudience` | `romd-admin` | JWT audience accepted by the admin API. |
| `Romd:ConsumerHost:JwtAudience` | `Romd__ConsumerHost__JwtAudience` | `romd-consumer` | JWT audience accepted by the consumer API. |
| `Romd:AdminHost:PublicUrl` | `Romd__AdminHost__PublicUrl` | Request origin | Exact public HTTPS origin/issuer when behind a reverse proxy. |
| `Romd:ConsumerHost:PublicUrl` | `Romd__ConsumerHost__PublicUrl` | Request origin | Exact public HTTPS origin/issuer when behind a reverse proxy. |
| `Romd:AdminHost:CorsOrigins` | `Romd__AdminHost__CorsOrigins__0`, … | Dev Vite origins in Development; empty otherwise | Allowed admin browser origins. |
| `Romd:ConsumerHost:CorsOrigins` | `Romd__ConsumerHost__CorsOrigins__0`, … | Dev Vite origins in Development; empty otherwise | Allowed consumer browser origins. |
| `Romd:AdminHost:AllowCorsCredentials` | `Romd__AdminHost__AllowCorsCredentials` | `true` | Whether the admin CORS policy permits credentials. |
| `Romd:ConsumerHost:AllowCorsCredentials` | `Romd__ConsumerHost__AllowCorsCredentials` | `true` | Whether the consumer CORS policy permits credentials. |
| `Romd:Auth:AdminSpa:RedirectUris` | `Romd__Auth__AdminSpa__RedirectUris__0`, … | `http://localhost:5137/auth/callback` | Registered admin SPA authorization-code callback URIs. |
| `Romd:Auth:AdminSpa:PostLogoutRedirectUris` | `Romd__Auth__AdminSpa__PostLogoutRedirectUris__0`, … | `http://localhost:5137` | Registered admin SPA post-logout origins. |
| `Romd:Auth:ConsumerSpa:RedirectUris` | `Romd__Auth__ConsumerSpa__RedirectUris__0`, … | `http://localhost:5174/auth/callback` | Registered consumer SPA authorization-code callback URIs. |
| `Romd:Auth:ConsumerSpa:PostLogoutRedirectUris` | `Romd__Auth__ConsumerSpa__PostLogoutRedirectUris__0`, … | `http://localhost:5174` | Registered consumer SPA post-logout origins. |
| `Romd:Auth:Attempts:IpLimit` | `Romd__Auth__Attempts__IpLimit` | `30` | Login/device-verify attempts per client IP per window, per API process (IPv6 shares a `/64` bucket). |
| `Romd:Auth:Attempts:AccountLimit` | `Romd__Auth__Attempts__AccountLimit` | `10` | Attempts per resolved account per window, per API process (username/email aliases and casing share a bucket; unknown logins are hashed). |
| `Romd:Auth:Attempts:WindowSeconds` | `Romd__Auth__Attempts__WindowSeconds` | `60` | Attempt window in seconds from the first admitted attempt (rejected requests do not extend it). |
| `Romd:Auth:Attempts:MaxIpKeys` | `Romd__Auth__Attempts__MaxIpKeys` | `4096` | Maximum live IP throttle buckets per process. |
| `Romd:Auth:Attempts:MaxAccountKeys` | `Romd__Auth__Attempts__MaxAccountKeys` | `8192` | Maximum live account throttle buckets per process. |
| `Romd:Auth:Attempts:MaxConcurrentVerifications` | `Romd__Auth__Attempts__MaxConcurrentVerifications` | `2` | Concurrent account lookups and password verifications per process; excess attempts return `429` immediately. |

### Authentication behavior and limits

- **Rate limiting:** Enforced on both API hosts before password hashing (IP gate
  first), counting every submitted attempt including successes. Exhausted
  budgets return HTTP `429` with `Retry-After` without setting account lockout
  fields or revoking sessions. Full bucket maps reject new keys until the
  oldest live key expires.
- **Per-process budgets:** Budgets are ephemeral and independent per API process
  (so the default single-admin + single-consumer topology allows up to 60/IP and
  20/account across both hosts). Configure both hosts consistently, and add
  ingress throttling before running extra replicas.
- **Client IP trust:** IPs come strictly from the connection after
  [trusted-proxy processing](../architecture/split-host-topology.md), never
  untrusted `X-Forwarded-For` headers. Without forwarding enabled, clients behind
  a proxy share its IP budget.
- **Bootstrap admin:** Runs only when the database has zero human accounts; the
  account and role commit in one transaction (invalid credentials fail worker
  startup). Renaming/deleting the admin or editing bootstrap variables does not
  create a replacement—use the
  [administrator recovery command](production-deployment.md#administrator-recovery).
- **Forms and password rules:** Interactive `POST /connect/login` and
  `POST /connect/verify` require the antiforgery cookie and form token from
  their `GET` pages (OAuth token/device/revocation and bearer APIs do not). Login
  forms accept up to 64 KiB, login names up to 320 characters, and passwords up
  to 4096 UTF-16 code units. Successful sign-in upgrades legacy password hashes
  when needed without disrupting sessions or concurrent resets.

## Consumer delivery

| JSON path | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `Romd:ConsumerDelivery:SigningKeyId` | `Romd__ConsumerDelivery__SigningKeyId` | Empty | Identifier included in signed content grants. |
| `Romd:ConsumerDelivery:SigningSecret` | `Romd__ConsumerDelivery__SigningSecret` | Empty | Secret used to sign consumer download URLs (use at least 32 bytes). |
| `Romd:ConsumerDelivery:SignedUrlTtlMinutes` | `Romd__ConsumerDelivery__SignedUrlTtlMinutes` | `10` | Lifetime of a signed content URL in minutes. |

## Media processing

Inspection and encoding (`Romd:Media`) belong to the worker; decoded read limits
(`Romd:MediaRead`) apply per delivering host; native CHD binary paths
(`Romd:Native`) are configured in the server images. Invalid values stop host
startup. See [media processing](media-processing.md) for operations and
[the media pipeline decision](../decisions/media-pipeline.md#isolation-and-resource-bounds)
for policy rules.

| JSON path | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `Romd:Media:MaxConcurrent` | `Romd__Media__MaxConcurrent` | `2` | Concurrent inspections, encodings, and `media`-queue reconciliation jobs across workers sharing `DataDirectory` (`1`–`16`). Live or unresolved runs block conflicting changes. |
| `Romd:Media:AdmissionTimeoutSeconds` | `Romd__Media__AdmissionTimeoutSeconds` | `5` | Maximum wait for a media slot or recovery accounting lock (`1`–`60` s). |
| `Romd:Media:WallTimeoutSeconds` | `Romd__Media__WallTimeoutSeconds` | `600` | Wall deadline for one inspection, extraction, or RVZ encode (`1`–`14400` s). |
| `Romd:Media:CpuTimeoutSeconds` | `Romd__Media__CpuTimeoutSeconds` | `600` | Child CPU budget (`1`–`14400` s; Linux enforces via `prlimit`). |
| `Romd:Media:ChdEncodeCpuTimeoutSeconds` | `Romd__Media__ChdEncodeCpuTimeoutSeconds` | `1200` | CHD encode-only CPU budget (`1`–`14400` s; inherited by `chdman`). Keep identical on admin and worker. |
| `Romd:Media:ChdEncodeWallTimeoutSeconds` | `Romd__Media__ChdEncodeWallTimeoutSeconds` | `1200` | CHD encode-only wall deadline (`1`–`14400` s). Forms part of the durable budget key; keep identical on admin and worker. |
| `Romd:Media:MaxArtifactBytes` | `Romd__Media__MaxArtifactBytes` | `10737418240` (10 GiB) | Largest media input or encoded output accepted by the child (up to 16 GiB). |
| `Romd:Media:MaxLogicalBytes` | `Romd__Media__MaxLogicalBytes` | `10737418240` (10 GiB) | Largest reconstructed logical size or recognized Nintendo ISO inspected (up to 16 GiB). |
| `Romd:Media:WorkerPath` | `Romd__Media__WorkerPath` | `<worker-dir>/media-worker/Romd.Media.Worker.dll` | Absolute child DLL path. Missing or incompatible binaries stop worker startup. |
| `Romd:Media:DotnetPath` | `Romd__Media__DotnetPath` | Current runtime `.dotnet` host | Absolute trusted `dotnet` executable (the child runs with a cleared `PATH`). |
| `Romd:Media:MemoryBytes` | `Romd__Media__MemoryBytes` | `536870912` (512 MiB) | Child .NET GC heap hard limit (64 MiB–8 GiB) across all platforms. |
| `Romd:Media:LinuxDataBytes` | `Romd__Media__LinuxDataBytes` | `1073741824` (1 GiB) | Linux writable/data allocation limit (at least `MemoryBytes`, up to 16 GiB). |
| `Romd:Media:LinuxAddressSpaceBytes` | `Romd__Media__LinuxAddressSpaceBytes` | `34359738368` (32 GiB) | Linux virtual-address-space limit including CLR reservations (`LinuxDataBytes`–64 GiB; not an RSS cap). |
| `Romd:MediaRead:MaxConcurrent` | `Romd__MediaRead__MaxConcurrent` | `4` | Concurrently open RVZ/CHD decoded readers per host (`1`–`16`). |
| `Romd:MediaRead:InteractiveReserve` | `Romd__MediaRead__InteractiveReserve` | Consumer: `1` (`0` if `MaxConcurrent=1`); admin/worker: `0` | Decoded-reader slots reserved for interactive reads (`0` to `MaxConcurrent - 1`). |
| `Romd:MediaRead:MaxQueued` | `Romd__MediaRead__MaxQueued` | `8` | Queued artifact snapshots in *each* of the interactive and bulk queues (`0`–`128`; `0` disables waiting). |
| `Romd:MediaRead:AdmissionTimeoutMilliseconds` | `Romd__MediaRead__AdmissionTimeoutMilliseconds` | `5000` | Default reader admission wait (`0`–`300000` ms; `0` fails fast). Exports override this to 30 s. |
| `Romd:MediaRead:MaxIdle` | `Romd__MediaRead__MaxIdle` | `2` | Idle decoded readers kept open for reuse (at most `MaxConcurrent`). CHD readers are never pooled. |
| `Romd:MediaRead:CacheBytes` | `Romd__MediaRead__CacheBytes` | `67108864` (64 MiB) | Shared decoded media block cache per host (up to 4 GiB; `0` disables caching). |
| `Romd:Native:LibchdrDirectory` | `Romd__Native__LibchdrDirectory` | `/app/native/libchdr` (Linux images) | Directory containing `build-manifest.json` and `native/libmoonlark_chdr.so`. Blank or relative values refuse startup; no opt-out on server images. |
| `Romd:Native:ChdmanDirectory` | `Romd__Native__ChdmanDirectory` | `/app/native/chdman` (worker image; unset on APIs) | Worker-only directory containing `build-manifest.json` and `native/chdman`. Requires `LibchdrDirectory`. |

### How read admission and staging work

- **Interactive vs. bulk lanes:** Bulk transfers (whole-file downloads, content
  grants, full-file VFS `GET`s, ZIP exports, and worker reconciliation) can use
  at most `MaxConcurrent - InteractiveReserve` slots. Bounded VFS range reads
  (such as rclone 128 MiB chunks or `bytes=N-` resumes with `N > 0`) stay
  interactive and can use every slot, including the reserve. Note that macOS
  Finder WebDAV mounts often fetch whole files and share the bulk lane.
- **Fairness and timeouts:** Within each lane, waiters are FIFO; returned slots
  go to waiting interactive reads before bulk transfers. Admission has no
  per-account isolation (one user can fill bulk slots). Exhausting `MaxQueued`
  or the admission wait returns `503` with `Retry-After: 15`. Explicit caller
  timeouts (such as 30 s for exports) also apply to native-handle admission, so
  an explicit override can wait twice.
- **Persistent media directories:** Keep `temp/media-runs-v1` and
  `temp/staging-v1` under `Romd:DataDirectory` across restarts and never replace
  admission lease files or delete run records to reclaim capacity. See
  [temporary staging](../architecture/temporary-staging.md#ownership-and-recovery)
  and [durable convergence](media-processing.md#durable-convergence).
- **Native CHD binaries:** Server images verify `libchdr` (and `chdman` on the
  worker) against `build-manifest.json` at startup (`native-media` readiness
  check on APIs). Native recipe-2 qualification is per RID; ARM64 rerun remains
  pending. See [CHD media binaries](production-deployment.md#chd-media-binaries).

## Metadata enrichment

Non-secret defaults come from `src/Romd.Admin.Host/appsettings.json`.

| JSON path | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `Enrichment:GlobalSourcePriority` | `Enrichment__GlobalSourcePriority__0`, … | `["igdb"]` | Provider priority for metadata and primary media. |
| `Enrichment:MinimumAutoEnrichConfidence` | `Enrichment__MinimumAutoEnrichConfidence` | `0.6` | Minimum confidence (`0.0`–`1.0`) for automatic application. |
| `Enrichment:DownloadMedia` | `Enrichment__DownloadMedia` | `true` | Download selected provider media into local storage. |
| `Enrichment:MediaTypesToDownload` | `Enrichment__MediaTypesToDownload__0`, … | `Cover`, `Screenshot`, `Background` | Media types retained during enrichment. |
| `Enrichment:MaxMediaDownloadConcurrency` | `Enrichment__MaxMediaDownloadConcurrency` | `8` | Maximum concurrent media downloads. |
| `Enrichment:PersistenceBatchSize` | `Enrichment__PersistenceBatchSize` | `25` | Titles persisted per bulk-enrichment batch. |
| `Enrichment:RegionPriority` | `Enrichment__RegionPriority__0`, … | `USA`, `WORLD`, `EUROPE`, `JAPAN` | Preferred regions when selecting a representative release. |
| `Enrichment:Providers:<id>:Enabled` | `Enrichment__Providers__<id>__Enabled` | `true` | Enable or disable a provider (for IGDB, applies only with deployment overrides). |
| `Enrichment:Providers:<id>:RateLimit` | `Enrichment__Providers__<id>__RateLimit` | `4` | Provider requests per second. |
| `Providers:Igdb:ClientId` | `Providers__Igdb__ClientId` | Empty | Deployment override for Twitch/IGDB Client ID. |
| `Providers:Igdb:ClientSecret` | `Providers__Igdb__ClientSecret` | Empty | Deployment override for Twitch/IGDB Client Secret. |

### IGDB credential management

- **Recommended (Admin UI):** Configure Twitch Client ID and Client Secret under
  **Integrations → IGDB**, save, and click **Test connection** (do not paste an
  OAuth access token into Client Secret). Secrets are write-only, encrypted via
  the shared Data Protection keyring in `Romd:DataDirectory/dp-keys` (which
  admin and worker must share, and which backups include).
- **Optional deployment overrides:** Set `Providers__Igdb__ClientId` and
  `Providers__Igdb__ClientSecret` identically on **both admin and worker**
  (`IGDB_CLIENT_ID` / `IGDB_CLIENT_SECRET` in `.env` for Compose). Setting
  either variable locks UI editing; setting only one is a configuration error.
  Remove both and restart both hosts to return to UI management.

## Path import

Server-side imports require at least one allowed root. Choose a workflow
based on what should happen to the source files.

| Goal | Workflow | Source files |
| --- | --- | --- |
| Import an existing library | [Read-only library overlay and one-off API request](#copy-from-an-existing-library) | Kept in place |
| Process files as they arrive | [Drop folder](#drop-folder-behavior), started in the Admin UI or on a schedule | Removed after successful storage |
| Run a custom one-off import | [Path import API](#one-off-path-import-api) | Kept by default. Move mode requires write access. |

| JSON path | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `Romd:AllowedImportPaths` | `Romd__AllowedImportPaths__0`, `__1`, … | Empty (disabled) | Absolute roots that server-side imports may read from (symlinks rejected anywhere on the path). |
| `Romd:ServerImportDirectory` | `Romd__ServerImportDirectory` | Empty | Absolute drop folder under an allowed root and outside `Romd:DataDirectory`. |
| `Romd:ServerImportIntervalMinutes` | `Romd__ServerImportIntervalMinutes` | Empty (manual only) | Worker poll interval aligned to UTC clock boundaries (`5`, `15`, `30`, or `60`). Requires a drop folder. |

### Copy from an existing library

1. In the release directory, set `ROMD_LIBRARY_PATH` to the absolute host
   path of your existing library. Add the library overlay to `COMPOSE_FILE`
   in `.env`, keeping any ingress overlay you already use.

   ```dotenv
   ROMD_LIBRARY_PATH=/srv/roms
   COMPOSE_FILE=compose.yaml:deploy/examples/library/compose.yaml
   ```

2. Apply the overlay from the release directory.

   ```bash
   scripts/deployment/validate.sh &&
     scripts/deployment/compose.sh up -d --wait --wait-timeout 240
   ```

3. From a first-party Admin API client signed in as a Manager, submit a
   [one-off path import](#one-off-path-import-api) with `"path": "/library"`
   (or a folder under it) and `"move": false`. The overlay mounts the same
   read-only path on admin and worker. Follow the returned job in **Jobs**.
   In the Admin UI, use **Upload** for device files or **Server folder**
   for the configured move-mode drop folder.

### Drop-folder behavior

- **Enable the tab:** Set `Romd__ServerImportDirectory` on both admin and
  worker to the same absolute directory under an allowed root. Managers can
  then open **Server folder** on the import page.
- **Identical mounts:** Mount each allowed root at the exact same container
  path on **both admin and worker** (admin needs read access; worker needs
  read-write access on the drop folder to remove moved files).
- **Atomic file publishing:** Write files outside the drop folder and rename
  them in on the same filesystem (or use a hidden staging directory on the same
  mount). ROMD skips hidden files, waits until nonempty files have been
  unmodified for at least 1 minute, and defers temporary extensions like
  `.partial`. Publish changed files with a fresh modification time.
- **Move and retry semantics:** Both manual and scheduled drop-folder checks
  move stored files into ROMD (deleting originals—including `.zip`/`.7z`
  archives once all extracted files store—while leaving failed, changed, or
  unmatched files and empty folders in place). Inspect receipts or choose
  **Retry remaining files** in **Jobs**.
- **Split-host execution:** Admin validates the request and returns
  `202 Accepted` for queued work. The worker copies files during the
  **Copying** phase and performs move-mode deletion.

### One-off path import API

Call `POST /api/upload/from-path` with an absolute path as seen by the admin
and worker containers. The response is `202 Accepted` with a job ID and
`Location` header. To retry acceptance after a timeout, supply a `requestId`
UUID on the first request and resend the same body. Use a new UUID for a new
import. `GET /api/upload/from-path/folders` lists allowed roots. Pass
`?path=…` to list a directory's children.

```json
{
  "path": "/library",
  "move": false,
  "requestId": "17876d4e-9598-4464-9838-5ea37c3def51"
}
```

Set `"allowUnidentified": true` to keep unmatched files,
`"archiveOnly": true` to store matching ROMs without tracking titles, or
`"trackedOnly": true` to limit intake to tracked titles. A move import
(`"move": true`) requires worker write access. See
[archive import cleanup](../features/archive-imports.md#recovery-and-move-mode).

Operational rules for copy mode (`"move": false`, default):

- **Files read in place:** Only archives copy into the job workspace; all other
  files are read in place, so keep the source mounted and untouched until the
  job finishes. Any change to bytes or metadata (`chmod`, Finder/NAS extended
  attributes, deduplication hard links) fails that item.
- **Unmounted sources:** If the mount disappears (or looks empty before staging
  records file identities), the job defers within the upload retry budget
  (1 day or 8 deferrals without progress) and resumes if remounted in time.
- **Mount-specific inode matching:** SMB/CIFS (`noserverino`), FUSE without
  `use_ino` (`rclone`, `sshfs`), Linux FAT/exFAT, and macOS WebDAV/macFUSE can
  renumber inodes across cache evictions, so ROMD matches files there by size,
  mtime, and ctime without inode. On all other filesystems, an inode change
  fails the item.

## Temporary staging

All hosts sharing `DataDirectory` must use identical `Romd:TempStorage` limits.
See [temporary staging](../architecture/temporary-staging.md) for accounting and
recovery.

| JSON path | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `Romd:TempStorage:MaximumFiles` | `Romd__TempStorage__MaximumFiles` | `64` | Concurrent staging reservations (`1`–`256`). |
| `Romd:TempStorage:MaximumBytes` | `Romd__TempStorage__MaximumBytes` | `137438953472` (128 GiB) | Aggregate reserved bytes (at least max admitted file size, up to 16 TiB). |
| `Romd:TempStorage:MinimumFreeBytes` | `Romd__TempStorage__MinimumFreeBytes` | `1073741824` (1 GiB) | Free-space reserve (`0`–16 TiB). |
| `Romd:TempStorage:AdmissionTimeoutSeconds` | `Romd__TempStorage__AdmissionTimeoutSeconds` | `5` | Wait for capacity/accounting (`1`–`60` s). |
| `Romd:TempStorage:CopyTimeoutSeconds` | `Romd__TempStorage__CopyTimeoutSeconds` | `3600` | Copy deadline (`1`–`86400` s). |

## SteamGridDB

Configure under **Integrations → SteamGridDB** in the Admin UI (artwork rules
live under **Settings**). Secrets encrypt with the shared Data Protection
keyring.

For intentional deployment overrides, supply `Providers__SteamGridDb__ApiKey`
and `Providers__SteamGridDb__Enabled` (default `true`) on **both admin and
worker** via a Compose overlay (`.env` alone does not forward them). Setting
`ApiKey`—even blank—locks Admin UI editing; omit it to manage in the UI.
Consumer hosts never receive provider credentials. See
[artwork architecture](../architecture/artwork-pipeline.md).

## DAT subscriptions

Configure identically on admin and worker (consumer does not run the reader).
Source builds default to disabled; catalog-enabled images supply:

| JSON path | Environment variable | Image default | Description |
| --- | --- | --- | --- |
| `DatSubscriptions:Enabled` | `DatSubscriptions__Enabled` | `true` | Enable signed DAT catalog reader. |
| `DatSubscriptions:ReaderPath` | `DatSubscriptions__ReaderPath` | `/app/catalog-reader` | Path to the verified Go/TUF reader binary. |
| `DatSubscriptions:RootPath` | `DatSubscriptions__RootPath` | `/app/catalog-trust/1.root.json` | Independently supplied TUF trust root. |
| `DatSubscriptions:Site` | `DatSubscriptions__Site` | `https://moonlarkstudios.github.io/romd-dat-data` | Signed DAT mirror URL (mutually exclusive with `BundlePath`). |
| `DatSubscriptions:BundlePath` | `DatSubscriptions__BundlePath` | Unset | Local signed `distribution stage` bundle path instead of `Site`. |

Keep the persistent verification cache (`Romd:DataDirectory/dat-subscriptions`).
See [DAT subscriptions](../features/dat-subscriptions.md#trust-and-deployment)
for trust, monitoring, and local-bundle procedures.

## Browser playback

The consumer host binds `Romd:BrowserPlayback` (the player must be a separate
origin on the same site as the consumer portal; Compose populates one pair from
`ROMD_CONSUMER_PUBLIC_URL` and `ROMD_PLAYER_PUBLIC_URL`):

| JSON path | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `Romd:BrowserPlayback:PlayerOrigins` | `Romd__BrowserPlayback__PlayerOrigins__0__Parent`, `__Player` | Empty | Exact `Parent` / `Player` origin pairs. |
| `Romd:BrowserPlayback:DefaultPlayerOrigin` | `Romd__BrowserPlayback__DefaultPlayerOrigin` | Unset | Fallback player origin when no parent mapping matches. |

The dedicated player container (`romd-player`) accepts:

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `ROMD_PLAYER_ALLOWED_PARENTS` | Required | Comma-separated exact parent origins allowed to embed the player. |
| `ROMD_PLAYER_EMULATORJS_SOURCE` | `cdn` | Only accepted mode (`bundled` is deferred). |
| `ROMD_PLAYER_EMULATORJS_DATA_PATH` | Pinned EmulatorJS CDN | Compatible HTTP(S) or root-relative mirror directory ending in `/`. |
| `ROMD_PLAYER_CORES` | Pinned core list | Comma-separated subset of the shipped pinned cores. |
| `ROMD_PLAYER_GAMECUBE_ENABLED` | `true` | Set to `false` to remove GameCube from browser playback. At least one allowed core must remain. |
| `ROMD_PLAYER_DOLPHIN_RUST_ENABLED` | `true` | Set to `false` to keep GameCube playback on the C++ compiler. |

The production player image requires the verified Dolphin Libretro package
and includes `dolphin` by default. Neither switch overrides `ROMD_PLAYER_CORES`
or installs a package. Use lowercase `true` or `false`, recreate the player
container and launch a new game for changes to take effect. Existing saves
keep their identity across compiler settings. GameCube assets always come
from the player image, even when other cores use a CDN mirror.
Preserve the consumer and player cross-origin isolation headers at your proxy.

See [playback compatibility](../features/playback-compatibility.md) and
[browser-player architecture](../architecture/browser-player.md).

## WebDAV / VFS

The consumer host binds `Romd:Vfs`. Production Compose exposes
`ROMD_VFS_ENABLED`, `ROMD_VFS_MAX_REQUESTS`, `ROMD_VFS_MAX_REQUESTS_PER_USER`,
and `ROMD_VFS_MAX_DIRECTORY_ENTRIES` in `.env`; other keys require a consumer
overlay. Effective per-user/per-connection limits cannot exceed enclosing limits.

| JSON path | Environment variable | Default | Allowed range / notes |
| --- | --- | --- | --- |
| `Romd:Vfs:Enabled` | `Romd__Vfs__Enabled` | `false` | Enables read-only `/vfs/` WebDAV endpoints. |
| `Romd:Vfs:AllowDevelopmentBearer` | `Romd__Vfs__AllowDevelopmentBearer` | `false` | Development-only helper; production connections use app passwords. |
| `Romd:Vfs:MaximumConcurrentMetadataRequests` | `Romd__Vfs__MaximumConcurrentMetadataRequests` | `2` | `1`–`32`. |
| `Romd:Vfs:MaximumConcurrentRequests` | `Romd__Vfs__MaximumConcurrentRequests` | `8` | `1`–`128`. |
| `Romd:Vfs:MaximumConcurrentRequestsPerUser` | `Romd__Vfs__MaximumConcurrentRequestsPerUser` | `4` | `1`–`128`. |
| `Romd:Vfs:MaximumConcurrentRequestsPerConnection` | `Romd__Vfs__MaximumConcurrentRequestsPerConnection` | `4` | `1`–`128`. |
| `Romd:Vfs:MaximumQueuedRequests` | `Romd__Vfs__MaximumQueuedRequests` | `128` | `1`–`4096`. |
| `Romd:Vfs:MaximumQueuedRequestsPerUser` | `Romd__Vfs__MaximumQueuedRequestsPerUser` | `32` | `1`–`4096`. |
| `Romd:Vfs:MaximumQueuedRequestsPerConnection` | `Romd__Vfs__MaximumQueuedRequestsPerConnection` | `16` | `1`–`4096`. |
| `Romd:Vfs:MaximumQueueWaitMilliseconds` | `Romd__Vfs__MaximumQueueWaitMilliseconds` | `10000` | `1`–`60000` ms. |
| `Romd:Vfs:MaximumDirectoryEntries` | `Romd__Vfs__MaximumDirectoryEntries` | `20000` | `1`–`100000`. |

See [VFS architecture](../architecture/vfs.md) for authentication, admission,
connection exports, and supported clients.

## Reverse proxies

Forwarded headers are disabled by default so clients cannot spoof scheme or
host; proxied deployments must supply a trusted allowlist.

| JSON path | Environment variable | Default | Description |
| --- | --- | --- | --- |
| `Romd:ForwardedHeaders:Enabled` | `Romd__ForwardedHeaders__Enabled` | `false` | Process `X-Forwarded-*` headers. |
| `Romd:ForwardedHeaders:KnownProxies` | `Romd__ForwardedHeaders__KnownProxies__0`, … | Empty | Trusted proxy IP addresses. |
| `Romd:ForwardedHeaders:KnownNetworks` | `Romd__ForwardedHeaders__KnownNetworks__0`, … | Empty | Trusted proxy CIDRs. |
| `Romd:ForwardedHeaders:ForwardLimit` | `Romd__ForwardedHeaders__ForwardLimit` | `1` | Maximum trusted proxy hops. |
| `Romd:ForwardedHeaders:TrustAllProxies` | `Romd__ForwardedHeaders__TrustAllProxies` | `false` | Trust any immediate peer (only when direct host access is impossible). |
| `Romd:IngressListener:NetworkAlias` | `Romd__IngressListener__NetworkAlias` | Empty | Container DNS alias on the ingress network; binds listener to that IP + loopback and trusts that network unless `KnownProxies`/`KnownNetworks` is set. Refuses startup if resolution is not unique. Do not combine with `ASPNETCORE_URLS`. |
| `Romd:IngressListener:Port` | `Romd__IngressListener__Port` | `8080` | Port for the ingress listener. |

See [production deployment](production-deployment.md) for nginx and Cloudflare
Tunnel topologies.

## Secret handling

Never commit real credentials to tracked `appsettings.json` or `.env`. Use
environment variables, ignored `appsettings.Development.json`, or ignored
`.env` (copy from `.env.example`). If a secret ever enters Git history, rotate it
at the issuer.

### Generated secrets and certificates

The worker image initializes installation secrets and TLS certificates
idempotently on every start (`romd-init` in Compose):

```bash
Romd.Worker.Host --init-deployment /absolute/directory [dns-name-or-ip ...]
```

Existing secrets are never overwritten, empty secret files fail fast, and output
logs created filenames only (never contents):

| Path | Contents | Mounted by |
| --- | --- | --- |
| `postgres/<role>` | Per-role passwords (`bootstrap`, `provisioner`, `worker`, `admin`, `consumer`) | PostgreSQL |
| `worker/`, `admin/`, `consumer/` | `pgpass` files for each host's database role | Respective host only |
| `data/secrets/` | Shared `Romd__JwtSecret` and `Romd__ConsumerDelivery__SigningSecret` | Every host (via `ROMD_SECRETS_DIRECTORY` inside `DataDirectory`) |
| `ca/` | Private certificate authority and key | Initialization and backup only |
| `tls/` | `fullchain.pem`, `privkey.pem`, and `ca.crt` | Ingress |

Point directly hosted connection strings to their password file via
`Passfile=<directory>/pgpass` instead of `Password=`. If
`ROMD_SECRETS_DIRECTORY` is configured, the directory must exist before the
host starts.

#### TLS certificate renewal

Compose issues a certificate for `ROMD_HOST` by default. If you set
`ROMD_CERTIFICATE_NAMES`, supply the full space-separated list, including
`ROMD_HOST`. The CA is constrained to those DNS names and their subdomains
or the configured IP addresses. Only initialization and backup tooling mount
the CA key.

For a generated certificate on an always-on server, check its expiry.
Replace `nas.local` and the port with your admin hostname and port.

```bash
openssl s_client -connect nas.local:7664 -servername nas.local </dev/null |
  openssl x509 -noout -enddate
```

With 30 days or less remaining, run the initializer from the release
directory. The bundled ingress watches for file changes and reloads a valid
replacement. Run the expiry check again to confirm what clients are seeing.

```bash
scripts/deployment/compose.sh run --rm --no-deps romd-init
```

Changing the certificate name list or replacing an expiring CA issues a new
CA. Export the new `ca.crt` and trust it on each device. If `ca/` contains
an incomplete or unreadable pair, restore it from backup. If you supply
your own `tls/fullchain.pem` and `tls/privkey.pem`, maintain that pair
through your certificate provider.
