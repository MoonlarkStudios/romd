# Browser player

The browser player is a quick, low-ceremony way to play ROMD-hosted ROMs in a
browser. EmulatorJS runs on a **dedicated player origin**, isolated from ROMD:
it can never read tokens, call authenticated APIs, or see signed content URLs.

Status: implemented and validated in Chrome (handshake, CDN core boot,
ROMD-controlled shutdown with save persistence across browser restart, and
save-state import/export). The Firefox/Safari matrix remains outstanding.

Design goals:

- Serve upstream cores from the versioned EmulatorJS CDN or a configured
  mirror. Serve the matched GameCube runtime from the player origin.
- The same player can embed in the consumer portal now and the admin portal
  later, unchanged.
- In-browser saves persist across sessions, scoped to the authenticated account,
  server installation and stable content identity.

## Architecture

```
consumer portal (romd origin)                 romd-player (dedicated origin)
┌────────────────────────────────┐            ┌────────────────────────────────┐
│ manifest → signed grant →      │            │ player.html + bridge           │
│ cache or fetch → verify bytes  │            │ reads /player-config.json      │
│ (browserMedia.ts)              │            │                                │
│                                │  iframe    │ EJS_pathtodata =               │
│ playerBridge.ts ───────────────┼───────────►│  cdn:     https://cdn.emulator │
│  init(port, targetOrigin=      │  Message   │           js.org/<ver>/data/   │
│       playerOrigin)            │  Channel   │  bundled: /vendor/emulatorjs/  │
│  load{core, displayName,       │            │           <ver>/data/         │
│    contentSha256, saveId,     │            │                                │
│    rom, bios?, disc?} ────────►│            │ saves: native EmulatorJS       │
│  ◄── hello{protocol, version,  │            │ IndexedDB on player origin,    │
│       source, cores}           │            │ storage identity derived from  │
│  ◄── ready/started/exit/error/ │            │ account/instance/content saveId│
│       save-updated             │            │                                │
└────────────────────────────────┘            └────────────────────────────────┘
```

### Origin invariants

- **Cross-origin, same-site.** The player origin must differ from the
  portal origin (isolation) but share its registrable domain/site
  (e.g. `play.romd.example` under `romd.example`, or the same LAN host on
  a different port). Cross-*site* embedding gets partitioned — and in
  WebKit ephemeral — iframe storage, which would silently break save
  persistence. Same-site placement avoids state partitioning entirely
  while keeping origin-scoped isolation of tokens and storage.
- **The bridge refuses to launch when
  `new URL(playerOrigin).origin === window.location.origin`.** A
  same-origin player combined with `allow-scripts allow-same-origin`
  would eliminate the boundary. It also warns (telemetry/console) when
  the player host is not a suffix match of the portal site, as a
  best-effort cross-site misconfiguration signal.
- Iframe definition (fixed, not configurable):

  ```html
  <iframe
    sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-downloads"
    allow="autoplay; gamepad; fullscreen; screen-wake-lock"
    referrerPolicy="no-referrer"
  />
  ```

  `allow-same-origin` keeps the *player's* origin (already not ROMD's) and
  is required for persistent saves. Do not remove it "to harden" — that
  recreates opaque-origin save loss.

### Trust boundaries

- Tokens and signed grant URLs never cross into the player. The parent
  checks the size and SHA-256 of each game file and any selected server BIOS
  before transferring the verified bytes as Blobs.
- Isolation comes from the cross-origin boundary; the sandbox attribute is
  defense in depth. Code running in the player can see the ROM, selected
  firmware and browser saves. It cannot read the portal's ROMD credentials.
- The player document carries a CSP allowing `'self'`, the configured
  asset origin, and required `blob:` script/worker sources
  (`wasm-unsafe-eval` for WebAssembly and `unsafe-eval` for EmulatorJS
  4.2.3's Emscripten `cwrap` runtime, confined to the credential-free
  player origin); `connect-src` limited to
  `'self'`, the asset origin, and `blob:`/`data:` as empirically required.
  `frame-ancestors` restricted to the configured parent origins.

### Game file cache

Every launch requires a fresh authorized manifest and the usual compatibility
and availability checks. The consumer portal can then reuse verified game files
from its own IndexedDB database, `romd-browser-game-cache`. A key combines the
installation and user digest used for controls with the selected file's SHA-256.
The cache holds Blobs and an ordered size index. It stores no grant URLs,
filenames, credentials, firmware or saves. Ordinary downloads bypass it.
The delivery transport and responses retain `no-store`.

The portal checks each cached Blob against the manifest length and SHA-256
before use, including each CUE and BIN and the selected GameCube representation.
A missing, corrupt or unreadable entry falls back to the current download grant.
Only verified downloads enter the cache. Playback allows five seconds for
each index or file lookup and fifteen seconds to store a verified file.
On timeout the portal skips optional storage for the rest of this launch.
It still requires a verified file before handing off to the player. These
deadlines do not limit media transfers or digest checks. Save identity
still follows the logical game.

One per-origin budget defaults to 2 GiB. The portal skips games larger than
the limit. Each hit refreshes the file's position in the index. Writes and
limit reductions evict the least recently used files in the same transaction.
Clearing or changing the limit increments a generation so pending downloads
cannot write through an earlier setting. Turning caching off clears the files.
If the size index is unreadable, playback skips the cache. Opening cache
settings resets the damaged cache and leaves it off until a new limit is set.
The [account menu](../features/browsing-and-playing.md#game-cache) manages
this storage independently of the player origin.

## Runtime player-origin discovery

The consumer discovers its player origin at runtime, so a released web build
can be configured without recompilation. Production Compose supplies one
canonical consumer/player pair through `ROMD_CONSUMER_PUBLIC_URL` and
`ROMD_PLAYER_PUBLIC_URL`. Additional origins need an operator overlay with
matching authentication, CORS and parent/player mappings. Discovery uses a
small anonymous consumer-host endpoint:

```
GET /api/playback/config        (consumer host, anonymous, no-store)
→ { "playerOrigin": "https://play.romd.example" }   // or null
```

Resolution: the request's origin (Host/forwarded headers, already
proxy-aware) is matched against a configured parent→player map, falling
back to a single default:

```
Romd__BrowserPlayback__PlayerOrigins__0__Parent: https://romd.example
Romd__BrowserPlayback__PlayerOrigins__0__Player: https://play.romd.example
Romd__BrowserPlayback__PlayerOrigins__1__Parent: http://romd.lan
Romd__BrowserPlayback__PlayerOrigins__1__Player: http://romd.lan:8091
Romd__BrowserPlayback__DefaultPlayerOrigin: ""        # optional
```

`null` (no match, no default) ⇒ portal shows playback as unavailable with
a clear reason; downloads unaffected. Dev: `appsettings.Development`
defaults to `http://localhost:5175`.

The launch page allows 15 seconds for its account-specific title request
including any remaining pages of media and releases. Discovery has a
separate 15-second deadline covering the consumer response, player
configuration and JSON decoding. Each playback
manifest request, including a replacement grant for an expired track,
has its own 15-second deadline. These deadlines exclude media transfer,
hashing and player startup. A timeout cancels the request and ends the
wait even if a blocked body reader ignores cancellation. Playback sends
each grant request directly for the active account, without queuing
an offline mutation.

Game details can repeat failed discovery with **Check playability**.
A manual disc check keeps only the decision for the current account and
selection. Launch still needs its own grant. On the launch page **Try
again** starts discovery and requests a fresh manifest in the same
document. It keeps the original Resume intent subject to the normal
account and verified-content checks. Leaving the page or changing accounts
invalidates outstanding work. An old response cannot start the player.

## Declarative player configuration

`web/tools/emulatorjs/pin.json` is the declarative selection the player
build consumes: a schema version, the pinned EmulatorJS version, and the
supported core list.

Operator-facing env on the `romd-player` service, rendered into
`/player-config.json` and nginx security headers by the container
entrypoint (fail-fast on invalid combinations):

```yaml
ROMD_PLAYER_EMULATORJS_SOURCE: cdn        # cdn (bundled is planned)
ROMD_PLAYER_EMULATORJS_DATA_PATH: ""      # optional mirror override
ROMD_PLAYER_CORES: ""                     # optional subset of pin cores
ROMD_PLAYER_ALLOWED_PARENTS: https://romd.example,http://romd.lan
```

Current derivation: explicit `DATA_PATH` override → versioned CDN path (`https://cdn.emulatorjs.org/<ver>/data/`;
never `stable`/`latest` — upgrades stay intentional via the pin).

`player-config.json` is served with `Access-Control-Allow-Origin: *`
(public capability data only; embedding is controlled by
`frame-ancestors` and bridge origin validation). Portals fetch it to gate
Play buttons. This is **capability advertisement**, not proof of asset
reachability: in `cdn` mode a launch can still fail if the CDN is down,
and the bridge must surface that as a bounded loader timeout with a clear
asset-loading error. The entrypoint currently accepts only `cdn`; `bundled`
is deferred. The advertised core subset must come from the image's pinned list.
A custom data path must actually host compatible assets; advertisement alone
cannot establish that they are present.

### Player document freshness

The image build hashes the final player `index.html`, which selects the
JavaScript bundle and its version of Dolphin. The public, uncached
`player-config.json` advertises this value as `entrySha256`. The consumer
uses it as the `v` query parameter on the player and save preview frames.
The origin, bridge checks, application paths and browser save keys stay
unchanged. The value is a cache key. Package verification separately
checks the playing frame URL and the served HTML against the digest.

An older player or development server can omit this field. The consumer
then uses the original frame URL. A malformed digest blocks launch.
Production hosts send `Cache-Control: no-store` on the consumer and player
HTML so a later upgrade can replace those entry points. Versioned assets
retain their normal caching policy.

### Cartridge selection

The consumer's `browserPlaybackPlatforms` maps each stable catalog key to a
concrete core and its accepted cartridge extensions. See the
[compatibility table](../features/playback-compatibility.md) for the choices.
The consumer checks the original ROM metadata when available, then checks the
manifest's system, release, single original file, size and advertised core at
launch. The item must have the `rom` role. A `disk` item can share a cartridge
extension such as `.bin`. The pin and the registry must contain the same set of cores.

The player keeps the original Blob URL behavior for FCEUmm, Snes9x, Gambatte
and mGBA to preserve their save identities. Other cores get a `File` named with
the opaque save identity and lowercase extension. PicoDrive needs explicit
32X controls because the pinned runtime first associates it with Master System.
melonDS uses absolute touch input with mouse lock disabled.

The player sets `EJS_disableCue` to `true` for every launch. ROMD supplies
the verified launch file, including a CUE when needed. Explicitly setting
the flag to `false` makes EmulatorJS 4.2.3 generate a CUE for cartridges on
cores such as Genesis Plus GX. RetroArch can then open its main menu even
though the cartridge is present and the player reported `game-started`.

### Disc selection and verification

The protocol's `DISC_SYSTEMS` defines the media extensions, controls and
firmware for each supported CD platform. The consumer registry binds those
entries to catalog keys. A shared core on its own cannot identify a disc.
For example, `genesis_plus_gx` uses separate controls and firmware for Sega CD,
Genesis and Game Gear. Before issuing a playback manifest, the portal
requires both the core and `discMedia: true` in `player-config.json`. Older
players that omit the flag can still launch cartridges. The iframe must
also advertise `disc-media` during the handshake.

The consumer checks the declared `direct_files` launch target, advertised
core, release ID, system key and delivery completeness. It accepts one
original image or one CUE with 1–99 sibling BIN files. The only derived
file allowed is a ROMD-supplied CUE on a delivery-complete release. The
descriptor is limited to 128 KiB and the entire CD to 832 MiB. Playback
uses the original item grants even when alternate formats exist.
For an incomplete disc release without original ROM metadata, title details
offer **Check playability**. Only that action requests a manifest to check
whether ROMD can supply the missing descriptor. A launch always requests a
fresh manifest and checks the layout again.

The portal verifies the sheet, checks all its FILE references against the
manifest, then loads and verifies the tracks sequentially in sheet order.
If a track grant returns HTTP 401, the portal requests a fresh manifest and
retries that track once. It retains verified tracks and uses the new grants
for the remaining files only if the installation, title, release, system,
launch target, completeness and file identities still match. A second 401
on that track, a changed manifest or a failed integrity check stops launch.

Both peers require consecutive indexes including INDEX 01 on each track.
Offsets must increase within a FILE, even across tracks. A new FILE resets
the offset. PREGAP precedes indexes and POSTGAP follows them.
The player repeats the sheet parse, discards metadata and rebuilds a sheet
with fixed track names. The player mounts anonymous track Blobs alongside
firmware through `EJS_externalFiles`. All files stay outside the save mount.

The portal verifies the exact CUE bytes against the manifest. Saves use the
system, normalized sheet and ordered track digests. Changes to titles,
comments, filenames or line endings preserve progress when the mounted
layout and track data are identical. Timing and track changes remain distinct.

For earlier saves keyed by the raw CUE digest, the portal also sends the
account-scoped `previousSaveId` for the current sheet. The player prefers an
existing normalized database. Otherwise it can reuse a matching older save
or state database and remember the association in player-origin local storage.
It never copies or overwrites either database. Discovering the older database
requires opening the original sheet once before replacing it. If local storage
is blocked, the player can only rediscover the older ID from that exact sheet.

### GameCube playback

The consumer selects the Dolphin Libretro core for GameCube. The
[versioned player package](../../web/docs/development.md#gamecube-player-package)
includes a matching EmulatorJS frontend, RetroArch worker, WebGPU presenter,
planner, compiler, notices and source references. The player serves these
assets under `/dolphin/<version>/` independently of CDN configuration.
The pin records the source commit and SHA-256 digests of the player archive,
its manifest and the corresponding source archive. Builds acquire the player
from the pinned release or an exact local copy. A playing browser never
needs GitHub for the GameCube runtime. The player files are public static
assets even when an operator disables the GameCube entry. Game media
requires a separate authorized delivery grant.
Vite and the player image share a verifier. Development without
the package omits GameCube. A production image build requires every
release component, even if the operator disables GameCube at startup.
Explicit core subsets can only narrow the installed list.

The small Rust admission policy bounds region memory in both configurations.
The optional compiler has two jobs. It rewrites eligible C++ Wasm fragments
in a batch and can compile a checked 51-instruction paired-single path
directly from PowerPC. Direct code requires a matching translator, layout,
live RAM, entry owner and source hash, fused arithmetic and the supported
floating-point mode. The original path remains available when guards fail.
The browser assembles regions in a worker and can precompile them until
the first restore. The CPU rechecks installation and invalidation. No
persistent translations or training profiles are loaded.

The local report separates policy, queued rewrites, queued direct bodies
and compiler fallback events. A queued count cannot establish that guest
execution reached the body. Only a separate instrumented check records
direct completions, helper use and original-path entries. Keep instrumented
results out of performance comparisons.

The consumer's HTML responses and the player document set COOP
`same-origin` and COEP `credentialless`. The portal delegates cross-origin
isolation to the GameCube frame. A launch requires the `dolphin` core,
disc delivery and browser support. No additional switch is needed. A
failed GPU adapter ends the attempt without selecting a different core.

Dolphin opens the mounted volume for metadata. The planner reads bounded
ranges from this volume to discover code regions in either raw or
compressed images. The worker checks the live code and mapping before
each optimized transition. The normal cached interpreter remains
available when planning cannot proceed. ROMD owns media authorization,
verification and persistence. Neither the compiler nor the player
receives ROMD credentials or content grants.

The portal accepts one original RVZ, ISO or GCM up to 1,459,978,240 bytes.
When the same manifest item offers a smaller RVZ with an explicit Dolphin
runtime claim, a single-file launch and its own digest, size and grant,
the portal selects that representation. An unavailable or incompatible
representation leaves the original selected. If the selected download
fails verification the launch stops. The portal verifies the bytes against
the selected digest and keys saves by the logical disc's original SHA-256,
so preparing or removing a stored representation preserves Resume.

No firmware, secondary tracks or disc changes are requested. Large downloads
use a browser-managed Blob and incremental SHA-256 verification in 2 MiB
chunks. The player receives only verified media. The package checks the
GameCube header and Dolphin validates the image.

ROMD keeps the existing account and content identity. State compatibility also
uses a separate serialization ID. Packages 4.2.3-1, 4.2.3-3, 4.2.3-4 and 4.2.3-5
share the 4.2.3-1 layout. The pinned RetroArch container occupies
64 MiB plus 24 bytes. Only state slots and Resume are supported. Memory cards
are unavailable. A queued restore must advance Dolphin's presentation epoch
before the player confirms success. An unconfirmed restore retires the session
to keep a late result from changing subsequent play.

On Resume, the Dolphin adapter silences the OpenAL listener before the
browser reads the state. It also silences the listener while a menu restore
temporarily runs the core. When the core accepts a state the adapter
immediately reinstates any required pause. With a package that exposes
`appliedEpoch`, the adapter waits for the WebGPU worker to acknowledge
clearing the old presentation queue before confirming the load and
restoring the listener level. This works even while paused, without
waiting for another frame. The browser host exposes reset notifications
for both steps. The adapter checks the epochs on each notification, outside
the native callback. It polls older local packages and checks only the
core's acceptance when a package lacks the worker acknowledgement.
All paths share a five-second deadline. A timeout or a superseding restore
retires the session.

Menu controls and the actual restore run in order so a pause cannot stop
RetroArch from processing a queued load. Reading a slot from IndexedDB
does not hold this queue. Shutdown cancels the restore waiter immediately,
keeps the listener muted and lets the normal filesystem flush finish.

The audio clock keeps running. EmulatorJS retains ownership of source volume
and mute settings. An unsuccessful Resume closes the player.

### Firmware selection

The consumer's `browserFirmware` service owns the runtime requirement,
matching, download verification and preference handling. The picker displays
choices and adds a distinguishing SHA-256 prefix when names and filenames
coincide. After verifying the game, the portal requests
`GET /api/systems/{systemKey}/bios` for the current account. It checks the
firmware size, grant and digest, deduplicates by SHA-256, filters known
Sega CD region mismatches and excludes 3DO font files. For Sega CD the
individual BIOS filename takes precedence over a group label. Only a
single-region group label can supply a missing region. Files on disk must
first be cataloged and available through the API. The portal uses a single
match automatically. With several matches it reuses a previously selected
digest if present in the fresh list, otherwise it asks the user. Each launch redeems the current grant without
credentials and verifies the bytes before creating the iframe. A failed
download or digest mismatch allows a fresh listing or a local file.

After an explicit choice among multiple entries verifies, the portal saves
only its SHA-256 in local storage under a key scoped to the installation,
account and system. Recognized single-region Sega CD releases also scope
the key by region. Automatic choices and local files leave this preference
unchanged. Blocked storage disables remembering choices. **Change BIOS**
before Start reopens the picker with fresh grants and reuses the verified
game.

When no matching entry is available, PlayStation and Saturn default to
emulated firmware. The user can also select that option explicitly. For
required firmware without a match or an explicit local choice, the player
replaces Start with a local file picker. Local bytes stay in the
iframe and are checked for size only. For both paths, EmulatorJS 4.2.3 reads
`EJS_externalFiles` by reference on start. The player supplies the Blob at
fixed core-specific paths, such as `/colecovision.rom` or `/syscard3.pce`.
For Sega CD the selected BIOS is mounted under all three regional aliases
so the core can open the one requested by the disc. Firmware bytes stay
in memory for the session and leave the game's save identity unchanged.

With the web dependencies and shared packages built, the browser harness
dependencies installed and Playwright Chromium available, run
`npm --prefix scripts/release/browser run test:firmware` from the repository
root to check the picker at phone and desktop widths with synthetic metadata.

## Bridge protocol (v2)

The protocol lives in the workspace package **`@romd/player-protocol`**
(consumed by both the player and the portals) exporting:

- message types;
- runtime type guards/parsers for every inbound message on both sides;
- 64 MiB ROM limit, disc and firmware bounds, and string length limits;
- the allowed event-name set;
- the protocol-version check.

Both sides parse untrusted runtime messages. Deploy the portal and player
together when required fields change. For local testing against a deployed
API, use [`--local-player`](../../web/docs/development.md#start-a-session)
to run the matching player from the checkout.

Sequence:

1. Parent loads `iframe src=<playerOrigin>/`; on iframe `load`, posts
   `init` with a transferred `MessagePort`, explicit
   `targetOrigin = playerOrigin`.
2. Player accepts **exactly one** `init`, only from `window.parent`, only
   when `event.origin` is in its configured parent allowlist; adopts the
   port; replies `hello { protocol, emulatorJs: { version, source }, cores, features }`.
3. Parent validates `hello`, then sends
   `load { core, displayName, contentSha256, saveId, relativePath, rom: Blob, bios?: Blob, disc?: PlayerDisc }`.
   The player validates `core` against its own configured core list and
   rejects media over the size ceiling. The portal requires `coleco-bios`
   for a supplied ColecoVision BIOS and `disc-media` for all discs, including
   those on cores shared with cartridges. The disc field carries the system
   key, anonymous track Blobs, an optional built-in BIOS flag and an optional
   prior save ID for CUE media. Both peers
   check firmware size and system compatibility. The player owns all paths.
4. The parent derives `saveId` as SHA-256 of a domain-separated tuple of the
   manifest's server installation ID, authenticated account ID and verified
   content hash. Only the opaque digest crosses into the player. Missing save
   identity and version-1 peers fail closed. The player uses `romd-v2-<saveId>`
   for its game name and named ROM files; `displayName` is presentation only.
   The player scopes the save database before loading the configured emulator
   assets. When the frame is ready, the portal transfers focus unless the
   user already focused another control. The frame focuses Start, Resume
   or the local firmware picker. Controller launch requires a fresh press
   after a neutral sample. Mouse and keyboard use the same button.
5. Player emits `ready`, `game-started`, `save-updated`, `exit`, `error`
   over the port. All events are schema-validated by the parent; the
   global `window.message` path is used only for the initial handshake.
6. Shutdown (see below): parent sends `shutdown`, waits for `exit`
   (bounded timeout), then removes the iframe.

### Session controls and shell

Roll out the isolated player before the consumer portal. Verify the player's
`hello.features` includes `launch-navigation` before switching the portal.
Earlier v2 players require a retired field in `load` and reject launches
from the updated portal. The updated player accepts the previous portal's
load request and ignores the retired field.

Optional features extend protocol v2 without a version change. The
player lists them in `hello.features`, the parent opts in before or during `load`, and
the player sends the matching messages only after that opt-in. A peer that
lacks a feature keeps the behavior it had before.

- **`launch-navigation`** lets the parent opt in with `launchNavigation: true`
  in `load`. Until activation, the frame forwards Escape and arrow keys as
  `launch-back`, `launch-previous` and `launch-next`. The parent handles them
  only while the ready frame owns focus. Enter and Space stay inside the
  frame so the browser sees the user's activation.
- **`session-controls`**: the parent sends `enable-controls`, then
  `control { action }` with `pause`, `resume`, `open-controls` or
  `close-controls`. The player reports `controls-ready` or
  `controls-unavailable`, and `paused` / `resumed` as the runtime changes state.
- **`session-shell`**: the parent sends `enable-shell`, then
  `shell { mode, cursorHidden }`. The player reports `shell-ready` or
  `shell-unavailable`, then `menu-requested`, `quick-save-requested`,
  `quick-load-requested`, `activity` and `controls-closed`.
  EmulatorJS frames advertise it at the pinned version only, and the player
  installs it only when session controls are available.
- **`session-bindings`** lets the consumer display **Controls** beside the
  other pause menu panes. After `enable-bindings` and successful shell setup,
  the frame sends `bindings` with the four players' actions, keyboard and
  controller mappings, browser controller slots and optional touch switch.
  It updates the report when controllers change or the consumer sends a
  `binding` change. Physical controller identifiers stay in the frame.
  Without a report the consumer opens the native panel via `open-controls`.
- **`session-layouts`** requires `session-bindings`. The consumer sends
  `enable-layouts { layout, importLegacy }` before load. The frame applies the
  layout before reporting the active controls and includes the numeric layout
  in each `bindings` report. A `set-layout` command changes it during play.
  A null layout selects the core's original controls. Each layout contains
  four player lists of unique action IDs, keyboard codes and button or signed
  axis inputs. Older peers continue to use the native per-game settings.
- **`session-sound`**: the parent sends `enable-sound`. At game start the
  player sends `sound { volume, muted }` once, with the level (0 to 1) and mute
  EmulatorJS remembered, and that report is what tells the parent sound is
  available. The parent then sends the same message to change them. The parent
  asks for it only alongside the shell, because the volume control lives in
  ROMD's menu.
- **`session-saves`**: the parent sends `enable-saves`. The player sends
  `saves { states, gameSave }` at game start, after each save request, and
  when game save availability changes. The report includes the filled slots (slot, time and a PNG thumbnail) and whether the game itself
  has saved and has an earlier copy. The first report is what tells the parent
  saves are available; a core without save states never sends one. The parent
  sends `saves-request { id, action }` with a `slot` (`save-state`,
  `load-state`, `delete-state`, `export-state`), a `file` (`import-state`,
  `insert-game-save`) or neither (`export-game-save`, `restore-game-save`), and
  the player answers each with `saves-result { id, ok }`, carrying the `file`
  and its emulator `fileName` for an export. It too is asked for only alongside
  the shell.

- **`session-resume`** adds a separate resume slot for **Save & quit**.
  The portal opts in with `resumeEnabled` on `load` alongside session saves.
  The portal remembers a per-account, per-installation release reference
  with the verified content digest and save time. For CUE games this digest
  covers the normalized layout and ordered tracks. The portal derives the
  save identity again for the signed-in account. A one-shot player frame accepts
  `resume-preview { saveId, core }` instead of a ROM load. It returns the
  newest matching slot, timestamp and optional PNG for that core and emulator
  version. No state bytes leave the player during preview. A resume launch
  verifies the game as usual and checks the resulting save identity against
  the selection. The player reads the chosen slot and timestamp atomically,
  keeps the previous game save, and restores the snapshot before reporting
  `game-started`. A changed or missing snapshot fails the launch. Normal
  play starts without a restore.
- **`session-transport`** adds the Timeline and momentary 2× fast-forward.
  After `enable-transport`, the frame reports `transport { rewind, fastForward, speeding }`
  and includes `rewindMode` when the core supports recording.
  Fast-forward uses the pinned runtime's speed methods independently of rewind.
  Hold Select and the right trigger, or use the player toolbar's fast-forward
  button: a click switches it on or off and a press held longer than 400 ms
  lasts only for the hold. A corner badge shows while the game runs fast.
  Release either chord button to return to the previous speed. The chord and
  the toolbar button hold speed independently: it lasts until both let go.
- The timeline supports FCEUmm (NES), Snes9x (SNES), Gambatte (Game Boy and
  Game Boy Color), mGBA (Game Boy Advance), and Genesis Plus GX (Genesis/Mega
  Drive and Game Gear). **Rewind recording** in the pause menu's **Settings** pane
  switches it on (`auto`) and off. The consumer remembers the choice on this browser and sends it
  when enabling transport. Off releases session history and stops capture.
- Auto aims for one checkpoint per second of active play. It samples from
  the pinned runtime's `Module.postMainLoop`, right after an emulated frame,
  and times that frame from `preMainLoop`. A runtime whose main loop does not
  report is sampled on the display refresh instead. The usual time between
  frames is learned, from 240 Hz down to 30 Hz, and capture backs off to two
  seconds after a late frame or expensive capture and skips a frame that
  emulation has mostly used. A checkpoint pairs an owned core state with the
  image that frame drew. Only one capture can be pending, and one that has not
  settled within a second is abandoned. A refresh the core did not present is
  retried on the next, up to four in a row. A failed capture backs off to two
  seconds; three in a row, or a state too large to retain, stop recording for
  the session. Previews keep the
  canvas shape at twice the core's own rows, since the canvas only scales that
  picture up, within a 960-pixel long edge and a 960 × 540 pixel budget.
  Larger frames use nearest-neighbor scaling to preserve pixel-art edges.
  A worker encodes the lossless PNG when supported, with asynchronous canvas
  encoding as the fallback. Manual saves continue
  to use the native screenshot. A second worker deflates each retained state, and
  only the one a player resumes from is inflated; a state stays as captured
  when packing is unavailable or does not shrink it. The oldest checkpoints
  expire after 30 seconds or when retained states and previews exceed 24 MiB.
  Select and the left trigger or **Rewind** in the pause menu sends
  `open-timeline`. The frame pauses and replies with `timeline { moments }`.
  Each moment contains an age and a PNG. Emulator state bytes stay in the frame.
  The D-pad or left stick steps one checkpoint at a time, repeating while
  held and faster after 1.2 seconds. The shoulders jump
  toward the nearest recorded moment five seconds away, advancing at least one
  checkpoint when there is a longer gap. The overlay is a dock under the picture with a timecode, a ruler and a
  filmstrip. Each moment's frame is as wide as the time until the next one,
  so a stretch where recording eased off shows as a wider frame, and the
  frames a rewind would discard are dimmed. A pointer can click or drag
  across the filmstrip. On a keyboard, arrows step, Page Up and
  Page Down jump, Enter resumes and Escape cancels.
- The primary action reads **Rewind N s** on a checkpoint and **Resume** at
  **Now**. It sends `finish-timeline` with the selected index. The frame
  loads the checkpoint and compares the game save on either side of the load.
  Only a save the load changed is stored as the backup, so a rewind across no
  in-game save leaves the earlier backup alone. Later history is then
  discarded. **Cancel** and resuming at **Now** send a null index and keep
  the current state. A cancel returns to the pause menu when the
  timeline was opened from it, and to the game otherwise. A failed backup reloads the state the game was in and
  leaves it paused so the player can retry or cancel. A `finish-timeline` with
  no timeline open is answered with `timeline-closed` for a null index and
  `timeline-failed` otherwise. Loading a slot or file and replacing a game save clear
  history. Closing the frame releases the session buffer.

With the shell installed, the consumer owns the pause menu, the top bar,
fullscreen and cursor hiding, and EmulatorJS only emulates:

- The frame hides the EmulatorJS toolbar and right-click menu.
- Esc and the Home button send `menu-requested` instead of reaching the game.
- The frame checks the current controller sample on each press. Select with
  the top face button sends `menu-requested`. After the first `saves`
  report, Select with the right or left shoulder sends `quick-save-requested`
  or `quick-load-requested`. A direct chord consumes Select and its action
  button and cancels that hold's hint timer. If Select arrives after the
  game already holds exactly one enabled action button, the frame releases
  that button and dispatches the shortcut. Unrelated game inputs continue.
- Holding an unused Select for 300 ms shows the shortcut reference strip and
  releases that pad's gameplay inputs. The strip sends no commands. The
  same chord handler receives subsequent presses. The frame sends
  `shortcuts-shown` when the first controller opens its hint and
  `shortcuts-hidden` when the last one releases Select or disconnects.
  Leaving `play` clears the hints and the consumer closes the strip.
- `PLAYER_PAD_SHORTCUTS` in the protocol package is the one table of those
  shortcuts: the frame detects from it and the consumer labels from it.
- An unused short tap of Select is delivered on release. Start and every other button reach the
  game at once. The layer and the Select delay apply only to a pad the browser
  reports with `mapping: "standard"`; any other pad passes straight through,
  because its button numbers don't identify Select, the shoulders or Home.
- `mode` says who owns input. In `play` the game does. In `menu` the frame
  releases every held button and sends the game nothing. The integrated
  **Controls** pane stays in `menu`. In the fallback mode `panel` the
  EmulatorJS Controls panel receives everything, so a mapping can capture any
  button, and Esc is left to an open key capture.
- The consumer puts the stage (the frame plus its own chrome) in fullscreen and,
  where the browser has Keyboard Lock, locks Esc so it opens the menu instead of
  leaving fullscreen. Every overlay shown during a session, the leave dialog
  included, renders inside the stage, because fullscreen shows nothing else.
- While its menu, timeline or leave dialog is open, the consumer polls
  `navigator.getGamepads()` itself (`useMenuGamepad`), again for standard-layout
  pads only. The D-pad and stick have independent press detection, with the
  D-pad taking priority on its axis. Inputs held when the menu opens are
  ignored until released. Gamepad presses are not user activation, so a
  fullscreen request chosen with a controller is refused and the menu says so.
- In **Controls**, the shoulders or Page Up and Page Down switch players.
  Holding Up or Down scrolls through actions. Select an action to capture
  a fresh key, button or stick direction, then confirm the preview to apply
  it. Only the assigned controller can supply the new input. Escape or a tap
  of the right face button cancels. Holding that button for 650 ms lets
  the player bind it. Back returns to the previous row before leaving the
  pane. Clearing a row, clearing all players and restoring defaults require
  confirmation. Moving a stick past 65% selects an axis direction. For the
  N64 control stick, the preview also offers to map the opposite direction.
  Turn that option off to edit one direction independently.
- Pointer movement in the frame arrives as throttled `activity` events. After
  2.5 seconds without activity the consumer hides its top bar and asks the frame
  to hide the cursor.

#### Browser control profiles

**Account → Player controls** edits systems with a predefined layout without
launching a game. For systems without a predefined layout, open **Pause →
Controls** to edit the inputs that the running core reports. Both screens
use the same editor and show which games each change affects. A system starts with its original emulator controls. Edits apply to
games on that ROMD system, including games opened later. Systems with a shared
core, such as Game Boy and Game Boy Color, have independent layouts.

**Customize this game** copies all four players' current mappings into a
game override. It stays independent until **Use system controls** removes
the override and restores inheritance from the current system layout.
**Restore defaults** resets the selected layout to the emulator defaults.
Controller assignments and the on-screen controller switch remain in the
running player. No save data, emulator options or cheats move between games.

The consumer stores mappings in its own browser's local storage
(`controls/profiles.ts`). Keys use `romd.controls.v1`, a digest of
the installation ID and authenticated account ID, and the canonical system key.
The manifest supplies the installation ID during play. Account settings
use the same ID from `getConsumerServerIdentity`. A game entry adds the
verified `saveId` and stores either its override with a display name or a
marker that it inherits system controls. These settings stay on this browser.

On a game's first negotiated launch, the frame compares its loaded mappings
with the core defaults. Only a difference triggers a one-time import as a
game override. The inheritance marker prevents a stale native settings
snapshot from reappearing after a revert.

**Player shortcuts** is a separate destination in the pause menu and in
account controls. Its editable emulator actions (IDs 24 through 29) share
one layout across all systems and game overrides for this account in this
browser. The fixed Select combinations are a reference and stay unchanged.
Clearing or resetting system or game controls leaves shortcuts alone, and
vice versa.

The editable quick-save, quick-load and slot actions (24–26) use the
emulator's temporary files for this session. Use **Saves** or the built-in
Select and shoulder shortcuts for ROMD's persistent browser slots. Native
rewind (28) only appears in a running game if EmulatorJS enabled it at
startup. Its binding is preserved even when hidden. ROMD's timeline and
Select and left trigger shortcut work independently of that setting.

The shared layout uses the same storage prefix and account digest with
`$shortcuts` in place of the system key. Older profiles can contain custom
shortcuts. Those keep working in their original scope until the first
explicit save in **Player shortcuts**. Restoring shortcut defaults writes
an explicit set so old shortcuts cannot reappear. The consumer combines
the two layouts for playback and keeps them separate when saving edits.

#### Console buttons and emulator inputs

The [shared control catalog](../../reference-data/controls/README.md) defines
button names, groups and order for each system. Both editors present the
same console actions. The controller and keyboard columns show the physical
inputs that activate each action.

The consumer's [controls directory](../../web/packages/romd-consumer-app/src/controls)
keeps the translation separate from the components and the stored layout.

- `emulatorjs/actions.ts` maps each system's action keys to numeric IDs.
  `emulatorjs/defaults.ts` supplies the initial keyboard and pad values for
  `account.ts` when editing controls outside a session.
- `editor.ts` prepares the groups for both screens. In play, only rows the
  runtime actually reports can appear. Unrecognized rows remain accessible
  under **Other controls**. Only **Player shortcuts** edits emulator hotkeys.
- `profiles.ts` saves numeric IDs and inputs. Changing a label, reordering
  groups or editing one button preserves unrelated mappings, including
  older entries that are no longer shown.

[ControllerDiagram](../../web/packages/romd-consumer-app/src/components/controls/ControllerDiagram.tsx)
uses the [shared SVGs](../../reference-data/controls/README.md#drawing-a-controller)
in both editors. Each action ID resolves to a catalog key, independent
of its display name or the input assigned to it. Hover or focus highlights
the physical control. The editor keeps that target through capture,
confirmation and clearing. The diagram adds no navigation stops. The
browser loads the SVG as a same-origin file so it can reuse the target
shape by fragment ID. A separate overlay lights just the active shapes
and leaves the base illustration and its brightness unchanged.

**Test controller** in either editor combines the keyboard with the
browser's Gamepad API. It uses the selected player's mappings and works
with the keyboard alone. In play it follows that player's assigned pad.
In account settings it follows the active pad. The game stays paused and
menu navigation stops so Enter, Tab, arrows, Start and Back can be tested.

The tester shows what each input activates or marks it unmapped. It also
lists any emulator shortcut sharing the same input without executing it.
If a key and a button activate the same target, it stays lit until both are
released. For a stick direction it uses the strongest active input. A key
supplies full travel. Held keys clear on focus loss. The tester saves nothing.
Choose **Done**, press Escape or hold Select and Start together for one
second on a standard pad to exit.

The N64 diagram moves its stick cap and shows the mapped X and Y values
and total travel. Both the tester and the frame use `axisStrength` from
the player protocol. Each binding selects one signed half of an axis.
The main stick (IDs 16–19) keeps proportional travel from 1% to full
deflection. Digital controls, including C buttons, engage above 50%.
The pinned native axis listener drives both halves of a stick regardless
of the sign chosen when mapping. For negotiated layouts the shell routes
playback through the bindings adapter after checking menu and shortcut
state. `mappedInputs.ts` combines each action's key and pad values before
calling `gameManager.simulateInput`. Releasing a key restores any remaining
stick travel or button press. The shell releases keys on blur and all inputs
when opening the menu. Native direct keyboard mode and the native mapping
popup keep their own input handlers.

EmulatorJS 4.2.3 reports generic RetroPad names for `segaMD`. The
[Genesis Plus GX input mapping](https://github.com/libretro/Genesis-Plus-GX/blob/master/libretro/libretro.c#L451-L486)
makes RetroPad Y, B, A correspond to Genesis A, B, C. L, X, R correspond to
X, Y, Z and Select corresponds to Mode. The editor omits the unused second
triggers, stick clicks and sticks. This changes presentation only. The game
and core determine whether the six-button functions are active.

When changing a core or the EmulatorJS pin, check the ID table, default
inputs and ignored rows against the runtime. Verify an edit in each
direction between account settings and a running game.

#### Sound and saves

Sound goes through a second adapter (`romd-player-app/src/sound.ts`) over the
runtime's `volume`, `muted`, `setVolume` and `saveSettings`. EmulatorJS still
stores both values, for every game, in the player origin's `ejs-settings`
localStorage entry; ROMD keeps no copy. 4.2.3's `setVolume` stores its settings
before it updates `muted`, so the adapter stores them again or a mute would not
survive a reload.

Saves go through a third adapter (`romd-player-app/src/saves.ts`) over the
runtime's `gameManager`. Two different things are kept apart:

- **Save states** are emulator snapshots. ROMD keeps a quick slot and four
  numbered slots in its own IndexedDB database on the player origin,
  `romd-browser-states-v1-<saveId>` (`stateStorage.ts`), with the state bytes,
  a thumbnail, the time, the core and the EmulatorJS version. Managed slots
  can be loaded when their recorded core and EmulatorJS version match the
  session. Exports still return the raw bytes. The adapter never writes
  to `EmulatorJS-states`; the single state the EmulatorJS toolbar stored there
  is listed in the `earlier` slot and can be loaded or exported. The 4.2.3 runtime does
  not report whether a load took, so a state loaded from a file is refused
  unless it is exactly the size of the state the running game would produce now.
- **The game save** is what the game writes itself, persisted by the IDBFS
  path described under [Shutdown and saves](#shutdown-and-saves). Export reads
  it after a flush. Opening the pause menu flushes the core if the player has
  yet to report a game save. Inserting one follows the native import (write the file,
  `loadSaveFiles()`), then restarts the game so it reads the save as a console
  reads a memory card at power-on.

Loading a state can rewind the game's save memory, and inserting a save
replaces it. Before either, the player stores the current game save as the one
backup in the states database; `restore-game-save` swaps it back and keeps the
replaced save as the new backup, so a restore can be undone.

The thumbnail is the frame on screen when the menu opened. 4.2.3 writes a
screenshot from the running game loop and waits for it without a limit, so with
saves enabled the player delays a `pause` by up to 250 ms to take it, drops a
late one, and never asks while paused. A later control message overrules the
delayed pause. A quick save made while the game runs captures the state
first and the frame after it, so the saved moment is the moment of the press
and the thumbnail may be a few frames later, or missing.

The frame-side adapter (`romd-player-app/src/shell.ts`) depends on these pinned
4.2.3 internals: the `gamepad.listeners` callbacks, `.ejs_menu_bar`,
`.ejs_context_menu` and `.ejs_popup_container`. It refuses any other version, and
the consumer then shows its header controls beside the EmulatorJS toolbar. Ship
of Harkinian frames omit the optional session features.

## Shutdown and saves

EmulatorJS 4.2.3 has no configuration-level exit API. The player uses a
pinned-version adapter (`romd-player-app/src/shutdown.ts`) that invokes the same
internal exit routine as the EmulatorJS exit button, so ROMD-initiated shutdown
flushes saves. The native routine immediately unmounts `/data/saves`, which
would let queued IDBFS persistence delete its stored files. The adapter retains
that mount for the frame lifetime and explicitly flushes after the native exit
handlers return. It acknowledges exit only after IndexedDB commits and the
native abort grace period elapses. Save errors and timeouts are failures, shown
by the consumer before navigation; they never acknowledge successful saving.
The adapter refuses to run against any other EmulatorJS version.
Do not register observational `EJS_onSaveState` / `EJS_onLoadState` callbacks:
in 4.2.3 they replace the default save-state paths rather than observe them.

Expected behavior: save in-game, stop via ROMD controls, restart the browser and
relaunch — the save is present. Two releases sharing a title but differing in
hash keep separate saves. Abrupt page closure or authentication replacement
cannot wait for the controlled shutdown acknowledgement; normal native
autosaving still applies.

### Account isolation

The pinned 4.2.3 IDBFS adapter redirects the frame's `/data/saves` database to
`romd-browser-saves-v2-<saveId>` for the entire frame lifetime, including late
native flushes. Account/game databases retain IDBFS's version-21 `FILE_DATA`
store and timestamp index. Separate backing databases prevent concurrent tabs'
whole-filesystem synchronization from overwriting another account's files.
Browser states remain in `EmulatorJS-states`, under account-scoped keys.
Review both storage mechanisms before changing the emulator pin.

The consumer waits for its authenticated profile and keys the player session by
account. Switching accounts cancels pending preparation and discards old frame
callbacks. Authentication profile requests are generation-fenced so an earlier
response cannot restore a signed-out or replaced account.

## Ship of Harkinian prototype

The consumer offers **Play with Ship of Harkinian** in the **Releases** tab
when the dedicated player advertises ShipWeb and the selected Nintendo 64
release has compatible original ROM metadata. The consumer checks the
release's checksum, size, and extension locally. Launch requests a signed
delivery manifest, rechecks compatibility, and verifies the SHA-256 of the
delivered file before passing its bytes to the frame.
ShipWeb extracts the assets in the frame and uses its own controller settings.
Its save and asset databases are scoped to the opaque browser save ID, and the
player waits for an IndexedDB flush when the user quits through ROMD.

From `web/`, run `node tools/shipweb/stage.mjs` before starting the player.
The script checks the published build against the SHA-256 pin and stages only
the runtime and extraction recipes under the ignored
`web/packages/romd-player-app/public/shipweb/` directory. Pass `--from <directory>`
to verify a local copy of the same build. If the upstream demo has moved to a
new build, use a saved copy of the pinned files or update and requalify the pin.
For container testing, mount the staged directory read-only at
`/usr/share/nginx/html/shipweb` in `romd-player` and restart that service.

To qualify gameplay, launch a compatible dump through the consumer app, use a
connected controller to advance the title screen and move Link, then make an
in-game save. Quit through ROMD, reopen the browser, and relaunch the same release
under the same account. Confirm that ShipWeb can load the saved file.

## Validation

Changes here touch web, deployment composition, and the auth/storage boundary.
Run the web checks (`pnpm lint`, `pnpm test`, `pnpm build` from `web/`), validate
the Compose overlays, and smoke-test the `romd-player` and `romd-consumer`
targets. Browser checks: the frame cannot reach parent DOM or storage, signed
URLs and tokens are never visible frame-side, hash-verification failure blocks
launch, saves survive ROMD-controlled shutdown, and a CDN failure produces a
bounded launch error.

## Future work

Future work includes threaded cores, pop-out mode, server-side save sync,
admin-portal playback, multi-disc playlists and disc switching.

### `bundled` asset source (deterministic/offline, opt-in)

Rebuild the pinned-release fetch tooling (SHA-verified, stamp-enforced,
exact core selection; the earlier implementation was superseded before it
was committed, so this is a reimplementation from this design, not a git
revert) staging into the player image at build
(`--build-arg EMULATORJS_ASSET_SOURCE=bundled`).
`ROMD_PLAYER_EMULATORJS_SOURCE` selects the mode at runtime; the
entrypoint fails fast if `bundled` is requested without staged assets and
derives advertised cores from the stamp. The path-scoped end-to-end pin
CI workflow returns with it. Portals need no changes.

Acceptance: airgapped compose deployment plays all staged cores with zero
outbound requests from the player origin.

### Research and shared surfaces

- **Admin portal embed**: same player + bridge; requires admin-side
  manifest/signed-grant endpoints and client plumbing (separate backend
  scope).
- **Threaded cores / pop-out**: open research. `COOP: same-origin`
  (required for cross-origin isolation) severs cross-origin opener
  references, so the opener-handle Blob handoff does not work. Candidate
  directions to evaluate: pre-persisting the ROM into player-origin
  storage during an embedded session before popping out; a one-time
  narrowly-scoped grant fetched by the player (weakens the no-bearer-URL
  property; needs design); `COEP: credentialless`. No mechanism is
  currently claimed.
- Optional server-side save sync via `save-updated` events.

## Known risks

- **CDN trust and availability**: versioned CDN paths are a convention,
  not content-addressed; compromise or outage affects `cdn` mode.
  Mitigations: CSP, the isolation boundary, day-one `DATA_PATH` mirror
  override, the planned `bundled` mode as the deterministic escape hatch, and explicit
  bounded-timeout launch errors. Accepted for v1.
- **Per-session privacy leak to the CDN** (IP + cores played) in `cdn`
  mode. Documented in `THIRD_PARTY_NOTICES.md`; `bundled` mode will be the
  remedy.
- **Pinned save adapters**: ROM filenames, browser-state keys and the IDBFS
  database redirect depend on the reviewed 4.2.3 runtime. The source browser
  regression covers isolation, state export and restart; a pin change needs renewed
  storage review and browser qualification.
- **Pinned shell adapter**: the session shell depends on the 4.2.3 gamepad
  listeners and the toolbar, context-menu and key-capture selectors. A pin
  change needs the adapter requalified; until then the player reports
  `shell-unavailable` and the EmulatorJS toolbar returns.
- **Pinned bindings adapter** (`romd-player-app/src/bindings.ts`) reads the
  core-specific `.ejs_control_bar` rows, `.ejs_gamepad_dropdown` assignments and
  optional `#ejs_vp` switch. EmulatorJS 4.2.3 owns `controls`, `defaultControllers`,
  `keyMap`, gamepad labels, `setupKeys`, `checkGamepadInputs` and `saveSettings`.
  Requalify those interfaces, `rewindEnabled`, `isPopupOpen`, the
  `keyboardInput` setting and `gameManager.simulateInput` when changing the
  pin. Check overlapping inputs, partial travel, axis inversion, releases
  and a saved remap after reopening a game.
- **Pinned saves adapter**: save states, thumbnails and game-save import
  depend on the 4.2.3 `gameManager` (`getState`, `loadState`, `screenshot`,
  `getSaveFile`, `getSaveFilePath`, `loadSaveFiles`, `restart` and `FS`). A
  save state is only valid for the core build that made it, so a pin or core
  change can strand stored slots; the slot records keep the core and version
  for that review. The size check on imported states assumes a core's state
  size is fixed for a game.
- **Pinned sound adapter**: volume and mute depend on the 4.2.3 runtime's
  `volume`, `muted`, `setVolume` and `saveSettings`. On any other version the
  player never reports its sound and the menu shows no volume control, while
  the shell still hides the EmulatorJS toolbar that held one.
- **Non-standard controller layouts**: when a browser doesn't recognize a
  controller's layout (seen with an 8BitDo Pro 2 in Firefox), the shell's
  controller shortcuts and menu navigation are off for that pad. Esc and the
  keyboard still reach the menu.
- **Keyboard Lock is Chromium-only**: in Firefox and Safari Esc leaves
  fullscreen, and the consumer opens its menu when that happens.
- **Safari behaviors**: same-site placement avoids ITP partitioning, but
  the browser matrix below is the arbiter.
