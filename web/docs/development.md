# Web development

Complete the [development environment setup](../../docs/development/getting-started.md) first. For the
integrated stack run `mise run dev` from the root; use `dev:containers` for a
stable containerized backend. These commands configure the portals' proxies and
origins, including linked-worktree ports reported by `mise run dev:status`.

For manual frontend startup, run the following from `web/`. The example uses
ordinary-checkout source API ports; set API origins and browser ports explicitly
when connecting to another stack. Avoid starting duplicate Vite servers on a
managed session's ports. `mise exec` selects the pinned toolchain without shell
activation:

```bash
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm dev
VITE_ROMD_CONSUMER_API_ORIGIN=http://localhost:5002 mise exec -- pnpm dev:consumer
mise exec -- pnpm dev:player
```

Run each development command in its own terminal. The admin portal listens on
`http://localhost:5137`, the consumer portal on `http://localhost:5174`, and the
isolated player on `http://localhost:5175`. Use the
[split-host runbook](../../docs/architecture/split-host-topology.md) for worker-first provisioning,
backend startup, and authentication configuration. The commands above prepare
the frontend from a clean checkout; sign-in and data still require its API.
The player requires its configured allowed portal origin and runtime assets
before it can start a game; see [browser playback](../../docs/architecture/consumer-delivery.md).

Each command compiles its workspace dependencies in dependency order before
starting Vite. This includes the appropriate API client and shared presentation
packages. Compilation uses checked-in generated TypeScript; it does not require
a running API or regenerate schemas. Dependency compilers then stay in watch
mode so edits to shared TypeScript reach the consuming app through Vite.
Shared CSS is served directly from source. Stop the command with Ctrl-C to
stop its compiler watchers and Vite together. A failed initial compilation
blocks startup; a compiler process exit shuts down its app as well.

After backend contract changes, run `pnpm api:update` to regenerate schemas and
API clients following the [API client workflow](../../.agents/skills/romd-web-api-client/SKILL.md).
For web changes, run `pnpm lint`, `pnpm test`, and `pnpm build`. The test command
also checks development startup ordering, failure handling, and shutdown.

## Use a deployed consumer API

Run a local consumer in your normal browser by supplying the public HTTPS
origin of the ROMD consumer server. The portal opens at
`https://localhost:5174`. Sign-in takes place on the selected server and returns
to localhost. Library, artwork and signed delivery requests go directly to
the server. By default, the portal discovers and embeds its deployed player.

### One-time certificate setup

From the repository root, generate a browser-trusted certificate for localhost
with [mkcert](https://github.com/FiloSottile/mkcert), or use an existing trusted
localhost certificate. Keep the private key in the ignored `.data/` directory.

```sh
mkdir -p .data/dev/localhost-tls
chmod 700 .data/dev/localhost-tls
mkcert -install
mkcert -cert-file .data/dev/localhost-tls/cert.pem \
  -key-file .data/dev/localhost-tls/key.pem localhost
```

### Allow the local portal on your server

An operator can add these entries to the installation's Compose overlay. Keep
the canonical consumer's existing entries at index 0. The worker reconciles
the built-in SPA registration on startup. The player uses its parent list for
both the iframe handshake and its `frame-ancestors` policy.

```yaml
services:
  romd-worker:
    environment:
      Romd__Auth__ConsumerSpa__RedirectUris__1: https://localhost:5174/auth/callback
      Romd__Auth__ConsumerSpa__PostLogoutRedirectUris__1: https://localhost:5174
  romd-consumer:
    environment:
      Romd__ConsumerHost__CorsOrigins__1: https://localhost:5174
      Romd__Auth__ConsumerSpa__RedirectUris__1: https://localhost:5174/auth/callback
      Romd__Auth__ConsumerSpa__PostLogoutRedirectUris__1: https://localhost:5174
  romd-player:
    environment:
      ROMD_PLAYER_ALLOWED_PARENTS: ${ROMD_CONSUMER_PUBLIC_URL:?set ROMD_CONSUMER_PUBLIC_URL},https://localhost:5174
```

Recreate the worker, then the consumer and player. Preserve any other existing
origins when extending these settings. Localhost is an explicitly trusted
first-party portal for that installation.

### Start a session

From `web/`, run one of the following commands.

```sh
pnpm dev:consumer --server https://consumer.example.test
pnpm dev:consumer --server https://consumer.example.test --local-player
```

The second command serves the player at `https://localhost:5175` for player
or bridge changes. The local player uses the deployed runtime settings and
the checkout's matching EmulatorJS pin. A deployed player framed by localhost
is cross-site. Browsers may partition saves by the top-level site, so verify
save persistence in the browser you use.

Pass `--no-browser` to leave the tab unopened, or `--cert` and `--key` with
absolute paths to use alternate TLS files. Stop the session with Ctrl-C.
Use a test member for authenticated work because playback writes play history
to the selected server.

Third-party clients use the normal deployed API address. Register a web app
with its exact HTTPS origin and callback, or pair a native client using the
device flow. See [third-party authentication](../../docs/self-hosting/third-party-consumer-authentication.md)
and the [consumer API stability policy](../../docs/decisions/consumer-api-stability.md).

## GameCube player package

Use desktop Chromium with hardware WebGPU, WebGL 2, OffscreenCanvas,
WebAssembly JSPI, shared memory and gzip `DecompressionStream` support.
The consumer and player require
HTTPS or loopback and separate origins. A proxy must preserve both
documents' isolation headers.

The player build reads `web/tools/emulatorjs/pin.json`. By default it
fetches the exact Dolphin Web release archive. For a local rehearsal,
put the matching `dolphin-web-<version>.tar.gz` in the ignored
`web/tools/emulatorjs/artifacts/` directory. A mismatched local archive
stops the build. Keep media, saves
and compiler workspaces outside the player tree. Run from `web/` before
starting Vite.

```sh
pnpm dolphin:acquire
```

The installer checks the archive and manifest SHA-256, source commit,
compiler interfaces and each asset. It copies only
listed files into the ignored `web/tools/emulatorjs/dolphin/` directory.
A locally rebuilt package must match the approved digest. For a new
release, verify the build and save compatibility, then update the package
version and digest together. Keep the save format ID stable while the
serialization format remains compatible. Repeating
the install with identical bytes is safe. For a separate local build,
`ROMD_DOLPHIN_PACKAGE` can point Vite directly at the package directory.
Only stage trusted packages. For an unpacked
matching build use `pnpm dolphin:stage /absolute/path/to/package`.
Production image builds always verify the archive independently.

For the matching sources and build instructions, download
`dolphin.sourceUrl` and verify `sourceBytes` and `sourceSha256`. From the
ROMD root, `python3 scripts/release/dolphin_source.py` checks availability
and the exact source bytes without retaining the download. The player
image serves the compiled files directly from its own origin.

For a private rebuild, use the reviewed tools in Dolphin Web's
`release/README.md`. Verify the source kit digest independently and
pass the absolute path of the ROMD pin to `release/rebuild.sh`. The
source kit includes Git metadata and third-party material. Keep it
outside the image build context. Check both output digests before
copying the verified archive into a clean ROMD checkout.

To reproduce the package from Git, check out `dolphin.sourceCommit` in a clean
Dolphin Web checkout and follow its pinned Linux linked-player workflow,
including its upstream source rebuild. With those inputs in place, run
the following from that checkout. Use a new bundle directory on every run.

```sh
npm run build:emulatorjs
npm run inspect:libretro
npm run test:emulatorjs-build
mkdir -p test-results
npm run bundle:emulatorjs -- "$PWD/test-results/player"
npm run archive:emulatorjs -- "$PWD/test-results/player" "$PWD/test-results"
```

Compare both digests with the ROMD pin and repeat with an independent
checkout. With the archive in place and web dependencies installed,
run `mise exec -- python3 scripts/validation/run.py --group web.publication`
from the ROMD root to acquire, build and verify the actual player output.

When building the `romd-player` image, pass the full ROMD commit as
`--build-arg ROMD_SOURCE_REVISION="$(git rev-parse HEAD)"` from a clean
checkout. Compare the image revision and the Dolphin manifest digest
with the local diagnostics download. Development servers leave the
revision empty. The Dolphin Web `test/romd/README.md` describes the
separate packaged checks. Supply the expected image revision as
`ROMD_IMAGE_REVISION` for lifecycle runs. Keep the resolver override,
execution markers and performance probes out of deployment.

Start the [managed stack](../../docs/development/getting-started.md#3-start-the-application)
with `mise run dev` from the root. For a
[connected session](#start-a-session), use the same player revision and
installed core set as the server. If configuring a core subset, include
`dolphin` for GameCube. Restart Vite after changing packages. The player
advertises Dolphin automatically when installed.

### Compare a local Dolphin backend

Use a dedicated source session, a test library you control and a fresh
browser profile. The development player can run code built outside ROMD.
Treat both the local build and its issuer as trusted. Keep this server on
loopback. Never expose the lab on a shared or production player.

1. Stage the approved package as above. In the private Dolphin Web checkout,
   follow `test/qualification/README.md` to publish both development
   snapshots to one private directory outside the web workspace.
2. From the ROMD root, set the selection before starting the source stack.

```sh
export ROMD_DOLPHIN_LAB=/absolute/path/to/dolphin-web/test-results/lab
pnpm --dir web dolphin:select "$ROMD_DOLPHIN_LAB" release
mise run dev
```

3. Sign in through the consumer portal. Run the steps below to save a
   checkpoint. Use the same test profile for both arms. In another shell
   with the same lab path select `baseline` for the local C++ control or
   `rust` for its matching five-pass compiler worker.

```sh
pnpm --dir web dolphin:select "$ROMD_DOLPHIN_LAB" baseline --diagnostics
pnpm --dir web dolphin:select "$ROMD_DOLPHIN_LAB" rust --diagnostics
pnpm --dir web dolphin:select "$ROMD_DOLPHIN_LAB" release
```

Run one command per change. A package built with `--isolate-assembly`
also exposes `rust-inline` to compare the same compiler on the player
thread with `rust` running in a dedicated worker. Leave the game
normally and launch again.
The next player document receives the variant, package version,
SHA-256 manifest identity and diagnostics flag in the `romd-dolphin`
meta tag. Its dynamic imports use that same address. Verify the manifest
against the CLI output, restore the same slot, and check region readiness.
A running page keeps its selection. Only four local snapshots stay
resident. An evicted page can fail on a late request and must be relaunched.
Use the optional diagnostic events for observation. Omit the flag for CPU
comparisons.

The Vite development plugin reads only the explicit local selection.
It requires the approved release and checks both development manifests,
the shared core and frontend, the worker interface and save envelope.
It rejects a simultaneous package override, preview or build. Rebuilding
a worker publishes a new snapshot. Run the selection command again to
activate it. No player URL, portal input, grant, media verifier, save key
or release pin changes. Do not use personal saves to test compatibility.
Return to `release`, then start a normal session without the lab variable
to remove the selector. Never publish the development folder or browser
profile.

### Verify GameCube launch and resume

1. Sign in with a test profile and open a complete single-disc GameCube
   release in the library. Use an original RVZ, ISO or GCM file with a
   verified manifest. If the server offers a smaller stored RVZ for Dolphin,
   the portal downloads and verifies it with the RVZ grant. Check the
   response size in the browser network panel. Keep grant URLs private.
   A full ISO can use several gigabytes during download, verification and
   relaunch. Use a disk-backed browser profile with enough free space.
2. Choose **Play Now**, then **Start game** in the frame. Check visible
   gameplay, sound and input. Open **Controls** for the current bindings.
   Inspect `EJS_emulator.Module.dolphinRegions()` in the frame. After
   preparation, check for `state` equal to `ready`, installed modules and
   an advancing `chained` count. Repeat after Resume. A successful boot
   alone can use the ordinary interpreter.
3. Use the ROMD menu's save slots or **Quit game** and **Save & quit**.
   In-game memory cards are unavailable. Reload the title, select **Resume**
   under the same account and verify position, input and sound again.
   Check that Resume does not play the boot sequence over the save. Load
   a slot from the paused menu and verify the game stays silent until
   play resumes. Repeat with mute enabled and check that it stays muted.
   With a freshly built package, inspect the player iframe's
   `EJS_emulator.Module.presentation.stats` after loading a slot.
   `epoch` must advance and `appliedEpoch` must match it, even while
   paused. This confirms the worker reset its queue. A visible frame
   and audible output still need separate checks.
4. When both representations are available, check that a save made on
   the original still resumes after the portal switches to the stored RVZ.
   Use the same user, browser profile and player origin throughout.
5. Check that another account has no resume point. Set
   `ROMD_PLAYER_DOLPHIN_RUST_ENABLED=false` and recreate the player. Verify
   the same slot on C++ and again after re-enabling Rust. Then use
   `ROMD_PLAYER_GAMECUBE_ENABLED=false` to confirm that the player omits
   Dolphin while the standard cores remain available. Reset both controls
   after the test. A missing package must fail the release build.

If a rebuild leaves both original and stored RVZ formats unsupported,
check the [decoder verification evidence](../../docs/architecture/game-media.md)
for the current backend. In a dedicated demo instance, use **Storage** →
**Media reconciliation** → **Verify retained representations** with a
limit appropriate for the demo data. Wait for the job to finish and reload
the title. This verifies stored content without requesting conversion.
The portal still needs an available format with a valid delivery grant.

See [the browser player architecture](../../docs/architecture/browser-player.md#gamecube-playback)
for the package, media and save contracts.

## Browser save regression

The opt-in source runner uses the production portal/player bridges, pinned
EmulatorJS CDN assets, an original synthetic battery-backed NES ROM and a
disposable browser profile. It checks two concurrent accounts, save/state
namespaces, explicit older-save recovery, exact backup downloads, protection of
existing progress and a browser-process restart. It needs loopback sockets,
outbound CDN access and Playwright's Chromium. From the repository root:

```sh
mise exec -- pnpm --dir web test:prepare
mise exec -- npm ci --prefix scripts/release/browser
mise exec -- npm --prefix scripts/release/browser exec -- playwright install chromium
mise exec -- node scripts/release/browser/save-isolation.mjs
```

To use an already installed Chrome, set `ROMD_TEST_BROWSER_CHANNEL=chrome` for
the final command. The runner owns its ephemeral ports and temporary profile
and removes them on exit. It does not use personal browser data or a running
ROMD server. This source-level check does not qualify a downloaded release or
replace authenticated packaged-browser qualification.
