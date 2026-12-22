# Where you can play

ROMD can store and deliver more systems than its browser player or Ottercade
can launch. A successful import establishes file ownership and verification;
the chosen client still needs a compatible runtime and any required firmware.

## Browser player

The current browser player maps these systems to its pinned EmulatorJS cores:

| System | Accepted original-file extensions | Core |
| --- | --- | --- |
| NES / Famicom | `.nes`, `.fds` | FCEUmm |
| SNES / Super Famicom | `.sfc`, `.smc`, `.fig`, `.swc` | Snes9x |
| Nintendo 64 | `.z64`, `.n64`, `.v64` | Mupen64Plus-Next |
| Game Boy / Game Boy Color | `.gb`, `.gbc` | Gambatte |
| Game Boy Advance | `.gba` | mGBA |
| Nintendo DS | `.nds` | melonDS |
| Virtual Boy | `.vb`, `.vboy`, `.bin` | Beetle VB |
| Genesis / Mega Drive | `.md`, `.gen`, `.bin`, `.smd` | Genesis Plus GX |
| Master System | `.sms` | SMS Plus |
| Game Gear | `.gg` | Genesis Plus GX |
| Sega 32X | `.32x` | PicoDrive |
| Atari 2600 | `.a26`, `.bin` | Stella 2014 |
| Atari 5200 | `.a52`, `.bin` | a5200 |
| Atari 7800 | `.a78`, `.bin` | ProSystem |
| Atari Jaguar | `.j64`, `.jag`, `.rom`, `.bin` | Virtual Jaguar |
| Atari Lynx | `.lnx`, `.lyx` | Handy |
| ColecoVision | `.col`, `.cv`, `.rom`, `.bin` | Gearcoleco |
| Commodore 64 cartridge | `.crt` | VICE x64sc |
| TurboGrafx-16 / PC Engine | `.pce` | Beetle PCE |
| SuperGrafx | `.sgx`, `.pce` | Beetle PCE |
| Neo Geo Pocket | `.ngp` | Beetle NeoPop |
| Neo Geo Pocket Color | `.ngc`, `.ngpc`, `.npc` | Beetle NeoPop |
| WonderSwan | `.ws` | Beetle WonderSwan |
| WonderSwan Color | `.wsc` | Beetle WonderSwan |

These systems require one complete original ROM of at most 64 MiB. Nintendo
DS games use the lower screen for stylus input. ColecoVision requires an
uncompressed 8 KiB BIOS. Sega 32X uses cartridge games only.

### Single-disc games

| System | Accepted disc formats | Core | Firmware |
| --- | --- | --- | --- |
| PlayStation | CUE/BIN, CHD, ISO | PCSX-ReARMed | Optional 512 KiB BIOS |
| Sega Saturn | CUE/BIN, CHD, ISO | Yabause | Optional 512 KiB BIOS |
| Sega CD / Mega-CD | CUE/BIN, CHD, ISO | Genesis Plus GX | Required 128 KiB BIOS for the disc region |
| TurboGrafx-CD / PC Engine CD | CUE/BIN, CHD | Beetle PCE | Required 256 KiB System Card, preferably Super System Card 3.0 |
| 3DO | CUE/BIN, CHD, ISO | Opera | Required 1 MiB system BIOS |
| GameCube (Preview) | RVZ, ISO, GCM | Dolphin | None |

GameCube uses the installed [Dolphin package](../architecture/browser-player.md#gamecube-playback)
on a desktop browser with WebGPU, WebGL 2, OffscreenCanvas, shared memory,
WebAssembly JSPI and gzip `DecompressionStream` support. The player must
be cross-origin isolated. Support
and performance vary by browser, GPU driver, device and game.
One GameCube image can be up to 1,459,978,240 bytes. Use the player
menu to save and resume. In-game memory cards are unavailable.

For a playback issue, move the pointer over the game and open **Diagnostics**
in the lower right. Choose **Download diagnostics** to save a local JSON
report. Review it before sharing. It contains capability flags, the ROMD
player revision when available, EmulatorJS and Dolphin versions, the
package manifest digest, GPU startup and region preparation
times, module counts, Wasm memory size, compiler settings, presentation
and audio status. The digest identifies the public player assets. Wasm
memory size includes unused space and excludes browser and GPU overhead.
Startup times exclude the disc transfer and the wait for a click.
Audio driver counters include submitted, suspended and rejected frames,
restarts and resets. They cannot measure the duration of sound gaps or
tell us what you heard.
The report separates Rust compiler fallback from assembly retries and
block compiler rejections. A ready session can still defer or refuse
planned modules. The installation counts distinguish queue limits,
invalid submissions and stale results. A missing measurement appears
as `null`. These counts cannot tell which code the game executed.
Picture counters record occasions when the core held
the last image to avoid showing an older one. They cannot measure
display refresh rate or all repeated pictures.

The report excludes account names, game names, disc contents and saves. Nothing is uploaded
automatically. When reporting problems, describe the action, whether it
happens after Resume, and what you saw or heard.

The browser downloads and verifies the full disc before launch. For other systems the
limit is 832 MiB per release, including all tracks. Large discs can require several
times their size in available memory. For CUE/BIN, the sheet must name every
BIN file in the same folder. ROMD can also supply a derived CUE when the
original is missing. If you see **Check playability**, select it to check
whether ROMD can supply the missing CUE. **Play Now** appears only when
the manifest confirms a supported layout with every track available.
For ISO or CHD, the image must be the release's only file. A CHD offered as
an alternate download does not change the launch format.

On slow connections ROMD can renew expired track links and continue without
downloading verified tracks again. If the disc changes during a download,
restart playback. Saves follow the disc layout and track contents, so edits
to CUE comments or line endings preserve progress.

Loose BIN files, archives, Sega CD 32X discs, multi-disc playlists and
disc switching are outside browser support. Compatibility, controller
mappings and saves vary by game and core. The player must advertise the
core and disc support. The browser must support WebAssembly and secure-context
SHA-256.

### Trying GameCube Preview

Use a recent desktop browser with hardware acceleration and its normal
settings. Start with a test profile and a game you can safely restart.
Leave your usual saves alone. If play is unavailable, report the message
and where it appeared. Avoid turning off browser protections.

If the connection drops, reconnect and use **Check playability** on
the game page or **Try again** on the launch page. If you chose
**Resume**, check that your game returns to the saved position.
Report whether retry worked and which message you saw. A large disc
may take longer to download and verify.

If ROMD cannot deliver a disc and suggests checking media verification,
ask your administrator to check the stored disc. Choose **Try again**
after they confirm delivery is available. Keep your browser profile
and site storage so you can still use your saves.

1. Open the game in the library and choose **Play Now**, then **Start game**.
   Note the wait until the first moving picture and usable controls. Open
   **Controls** to check the bindings. Move and press buttons with the
   keyboard and, if available, a wired or wireless controller.
2. Play through a transition, pause, return to the game and switch tabs
   briefly. Check that sound stops on pause and recovers with the picture.
   If a controller disconnects, try reconnecting and checking input again.
3. Save to an empty slot. Choose **Save & quit**, reopen the same game
   in the same browser profile and choose **Resume**. Check your position,
   inputs and audio. Try another game and return to the first. Keep site
   storage intact for the next test.
4. If possible, play for 15 minutes. Note the approximate minute of any
   freeze, sound gap, slowdown or lost input and whether repeating the
   same action reproduces it. A short account of smooth play helps too.

For feedback, include the browser and OS versions, general device class,
controller type, approximate session length and the steps above that
worked or failed. Review any optional diagnostics before sharing. Leave
out account details, server URLs, game files, save data and raw network
or browser logs.

### Choosing firmware

ROMD checks your system's available BIOS files and uses a single match
automatically. With multiple matches, select a file and choose **Use ROMD
BIOS**. Short SHA-256 fingerprints distinguish identical labels. The browser
remembers your verified choice across games on this system for your account
and server. Recognized Sega CD regions have separate preferences. Check the
region when choosing firmware, especially for multi-region releases.

Choose **Change BIOS** before **Start game** to switch. If no BIOS matches,
PlayStation and Saturn can use their built-in emulation, which can have
compatibility limits. Other systems that require firmware open the local
file picker. **Use a local file** keeps the file on your device for this
session. After **Recover older saves**, select a local file again when the
player reopens.

### Browser requirements

Chrome has recorded playback/save-persistence validation. Firefox and Safari
remain outside that completed matrix. The default player loads version-pinned
emulator assets from the EmulatorJS CDN, so first startup needs network access
to those assets. Operators can configure a compatible mirror; a packaged
bundled-runtime mode is not available yet.

Browser saves are scoped to the account, installation and game within the
browser/player origin. Older shared saves have an explicit recovery path.
Export important saves before clearing site data or changing devices. See
[browsing and playing](browsing-and-playing.md).

## Ottercade and external emulators

| Route | Current scope |
| --- | --- |
| Ottercade RetroArch profiles | NES, SNES, N64, Game Boy, Game Boy Color and Game Boy Advance, plus Genesis and PlayStation alternatives |
| Ottercade standalone profiles | PlayStation via DuckStation, PS2 via PCSX2, GameCube via Dolphin |
| Downloads and WebDAV | Use your own compatible emulator for the delivered original, RVZ or CHD format |

All native Ottercade builds and emulator/platform/controller combinations remain
experimental. A registered runtime profile is not a supported-platform claim.
Provisioning availability differs by OS and architecture; follow
[Ottercade setup](../../clients/romd_console/docs/using-ottercade.md) and its
dependency prompts. PSP compression does not add a PSP runtime profile.
Original-layout multi-disc installs do not establish disc-switching or gameplay
qualification.

For another emulator, choose a format it can read from
[downloads and exports](downloads-and-exports.md). Browser playback always
prepares original bytes independently of the download format you selected.
