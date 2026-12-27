# Media implementation and qualification status

This is the maintained qualification matrix for server media and its delivery
clients. [Media architecture](game-media.md) owns facts, policy and reconciliation;
[disc-set architecture](disc-sets.md) owns grouping, layouts and snapshots.
Operators use [media processing](../self-hosting/media-processing.md) and
[decoder upgrades](../self-hosting/production-deployment.md#chd-decoder-upgrades).

Qualification covers the named build, platform and workload only. Source tests,
synthetic fixtures and an enabled image default do not qualify a downloaded
release. The [release gates](../maintainers/release-readiness.md) additionally
require the exact published bundle, security/provenance and supported recovery
path. Raw receipts, fixture identities and credentials stay in private evidence.

## Implemented scope

- One fresh guarded PostgreSQL baseline with additive PSP observations, immutable
  reconstruction graphs, retained decoder measurements and one reconciliation
  family. Unmeasured holdings do not authorize bytes.
- Whole-file GameCube/Wii RVZ and PS2 DVD/PSP UMD CHD; complete PS1/Saturn CD-track CHD.
  Current kind policy controls Automatic reconciliation. Kind, eligibility and
  canonical status are derived from facts rather than persisted decisions.
- Worker-only supervised inspection/encoding, separate verification, durable
  source pins, bounded staging and stopped/fenced atomic publication/recovery.
- Original/available stored downloads, exact format targets, scoped member reads,
  read-only VFS and metadata-only responses. Runtime claims require a unique kind;
  admitted byte delivery remains independent of emulator applicability.
- Compressed-only CD intake, DAT-exact or explicitly Derived CUEs, verified original
  CUE adoption, published disc-set snapshots and explicit partial-install consent.

Not implemented: PS2 CD compression, Saturn automatic conversion,
GDI/folder-tree reconstruction, MAME dependency media, coordinated limits
across every upload/archive/cache workspace, the delivery cache and multi-arch
release images. New manifest families need their own contracts and qualification.

## Qualification status

| Area | Recorded qualification | Limits still in force |
| --- | --- | --- |
| GameCube/Wii RVZ | macOS ARM64 real-disc managed encode/decode, convergence, original/RVZ downloads, grants, ZIP/export execution and registered FSKit reads; Linux ARM64 production-image resource enforcement and worker-kill recovery (2026-10-02–04) | Two discs; some export tests used TestServer seams. Native x64, Windows, real bzip2, Korean/dual-layer Wii, Steam Deck, WAN and gameplay remain outside the measured scope. |
| PS2 DVD CHD, current native recipe 2 | Linux x64 independently DAT-matched DVD-5/DVD-9 canonical reproducibility, active-encode container recreation, full admin/consumer original/CHD hashes, malformed isolation, retained recipe-1 re-verification, sanitizer canaries, parity and 30-minute fuzz gate (2026-10-19) | Native ARM64 recipe 2 is pending; historical ARM64 recipe-1 results do not transfer. Linux PCSX2/gameplay, Windows, WAN/load and real-disc worker export reads remain unqualified. |
| Historical PS2 ARM64 and emulator startup | Linux ARM64 real-disc encode/read/recovery and fuzz with the earlier native recipe; PCSX2 2.8.2 under Rosetta on macOS booted both resulting CHDs (2026-10-14) | Startup is not gameplay. These results do not qualify the repaired native recipe-2 build. |
| Container recovery | Stock PID-1 worker, synthetic 1-GiB PS2 image, active chdman output, SIGKILL/recreation, ordinary lease recovery, released holds and both-format hashes on rootless Docker/Linux x64 (2026-10-19) | Synthetic containment/recovery evidence does not substitute for real discs, another RID or a published-bundle installation. |
| PS1 CD storage and retained upgrades | Linux x64: three data-only and one 14-track mixed data/audio original set, exact 17-BIN reconstruction and unchanged CUEs; native recipe-2 encode/recovery and recipe-1 retained upgrade/recovery with complete hashes (2026-10-19–20) | Raw 2352-byte tracks and stored pregaps; virtual-pregap/subcode originals, native ARM64, emulator/gameplay and broader layouts remain unqualified. Later shared-BIN/correction paths have PostgreSQL/unit coverage beyond the earlier Compose drill. |
| PS1 CUE regeneration | Three single-track MODE2 controls and two mixed data/audio inputs (20/57 tracks, 19/56 stored pregaps): 5/5 regenerated CUEs matched authenticated references byte for byte | One BIN per track; no population-wide match rate or real shared-BIN/multi-track-per-file qualification. |
| Saturn CD storage and disc sets | Implemented distinct IP observations, per-layout recipes, explicit complete-disc conversion and the shared ordered ZIP/M3U delivery path; generated native and PostgreSQL cases cover the implementation | Real-disc recipe comparison, storage/load measurement, native ARM64, emulator launch, disc switching and shared saves remain unqualified. PS1 measurements do not qualify Saturn or enable Automatic. |
| PS1 read/install capacity | The scoped loopback/FIFO and full-host runs below passed with bounded decoder/cache/queue accounting and native cleanup. Automatic was accepted after the mixed-track workload (2026-11-02). | One Linux x64 machine, warm uncontrolled caches; no whole-host memory bound, preemption of active transfers, generalized starvation freedom, simultaneous conversion throughput, packaged ingress, WAN or gameplay claim. |
| PSP UMD CHD | Linux x64: five independently DAT-matched game ISOs, supervised original inspection, encoding, separate full-hash verification and exact random/boundary/sequential reads after staging disposal. Generated production-reconciliation fixtures cover re-encoding, publication and injected rollback/replay/deadlock/cancellation (2026-11-02). | Real-disc probe used isolated CAS/supervised children. Encoding now reuses the retained original inspection instead of inspecting the source again; the encoder, verifier and output comparison are unchanged. Full-host PSP intake, authenticated HTTP/console delivery, native ARM64, launch and gameplay remain unqualified. No PSP native-runtime claim is registered. |
| Disc sets, ZIP delivery and console acquisition | Source contracts cover ordered published selections, original/Derived provenance, dependency closure, partial consent, scoped grants, strict parsing, durable install/repair and direct-emulator ZIPs with per-disc CHD/original selection and byte verification | External-emulator gameplay remains unqualified. Production console group playback remains gated on actual disc switching and shared-save acceptance. Native desktop login/secure-store behavior is not established by Flutter test-engine installer runs. |

CHD is enabled in both Linux image architectures, while published images remain
amd64 only. Read evidence binds the exact RID, libchdr pin and native build recipe.
A changed tuple requires retained-artifact re-verification and its own platform
gate; an encoding recipe change is a different concern. Follow
[platform qualification before activation](../self-hosting/production-deployment.md#platform-qualification-before-activation).

### GameCube browser Preview

#### Published GameCube player

[Dolphin Web 4.2.3-24](https://github.com/MoonlarkStudios/dolphin-web/releases/tag/v4.2.3-24)
packages `d1e5909`. The local build used macOS arm64 for Emscripten
and Linux x86-64 for Rust and final packaging. GNU tar 1.35 reproduced
the [hosted candidate](https://github.com/MoonlarkStudios/dolphin-web/actions/runs/51242168300)
archive. Both public downloads matched the local files. A fresh Linux
checkout verified 45 Git revisions and 5,607 source files. This check
stopped before recompilation. See the [earlier Linux rebuild](#merged-portal-and-private-player)
for separate build evidence.

The [Iconoir update](https://github.com/MoonlarkStudios/dolphin-web/pull/9)
supplies the save and load credits. The [additional references](../../THIRD_PARTY_NOTICES.md#emulatorjs-browser-runtime)
cover the translated cache icon, the disk selector and the scaled
exit paths. Keep the supplementary credits with the source notices.

On the local portal all 167 assets matched the manifest over HTTPS.
Both floating-point configurations rejected the earlier compiler
key and loaded the matching workers. The maintainer reported successful
local gameplay. The [contention results](#private-assembly-comparison)
still limit expectations on constrained clients.

#### Rewriting in the assembly worker

**Diagnostic only.** Use Dolphin harness `ff9211a` with the
[merged private player](#merged-portal-and-private-player) at
`27f7bdb46`. The harness modifies three verified scripts at launch.
It moves Rust batch rewriting to the existing assembly worker for
groups without a direct compilation candidate. The group containing
the direct candidate stays on the page with its ownership checks.
In a separate `default resume-worker-check` visit, repeat the moved
work on the page. All 142 moved groups matched in rewrite count
and output bytes (15,844 rewrites and 134,405,683 bytes).

Run `default resume-page` and `default resume-worker` with the same
instrumentation, checkpoint and warm profile in fresh browsers.
Each visit obtained one new manifest and reused the cached disc.
All eight visits installed 143 modules with six deferrals, 16,125
rewrites, one direct replacement, active chains and no rejection
or fallback. All passed affinity and calibration checks. Measured
worker throughput was 99.92–100.05% on four cores and 49.60–50.00%
on two cores with contention. These are simulated profiles.

Read adjacent rows as pairs in launch order. Measure 45 seconds
from the applied restore. Speed measures guest progress. Picture
gaps measure intervals without fresh guest pictures. Audio gaps
measure uncovered scheduled Web Audio. Physical output is unmeasured.

| Profile | Rewriting | Preparation s | Speed 0–5 s | Fresh 0–5 s | Speed 5–15 s | Speed 0–45 s | Fresh 0–45 s | Longest picture gap ms | Uncovered audio s | Worst audio gap ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Reference | Page | 4.95 | 63.15% | 163 | 100.38% | 95.63% | 2,501 | 201 | 0.85 | 174 |
| Reference | Worker | 4.54 | 74.85% | 194 | 100.06% | 97.26% | 2,533 | 183 | 0.43 | 147 |
| Reference | Worker | 4.61 | 74.76% | 191 | 100.26% | 97.26% | 2,532 | 183 | 0.41 | 163 |
| Reference | Page | 4.93 | 64.45% | 164 | 99.84% | 95.72% | 2,483 | 216 | 0.85 | 189 |
| Stress | Worker | 12.80 | 58.78% | 80 | 39.47% | 81.58% | 1,292 | 433 | 5.79 | 337 |
| Stress | Page | 13.21 | 54.40% | 75 | 29.58% | 78.83% | 1,223 | 582 | 7.07 | 568 |
| Stress | Page | 13.28 | 56.16% | 55 | 31.77% | 79.53% | 1,232 | 550 | 6.74 | 541 |
| Stress | Worker | 12.59 | 56.50% | 78 | 36.50% | 80.62% | 1,338 | 600 | 6.16 | 659 |

**Decision.** Keep worker placement for further testing. In every
pair it reduced preparation and uncovered audio and delivered more
fresh pictures. Four-core mean preparation fell from 4.94 to 4.57
seconds and mean uncovered audio from 851 to 420 ms. Under contention
the same measures fell from 13.24 to 12.69 seconds and from 6.91 to
5.98 seconds. Both stress launches took longer with worker rewriting
(mean 12.22 to 12.44 seconds including sign-in and title selection).
In the second pair the longest picture gap
grew from 550 to 600 ms and the worst audio gap from 541 to 659 ms.
Mean stress speed recovered to over 99% in both arms from 15 to
45 seconds. Earlier interruptions still rule out this client profile.

One checkpoint and two pairs per profile cannot establish sustained
CPU savings or release readiness. Before promotion, test an unmodified
package on more checkpoints. Verify cancellation, loss of the worker,
fallback and direct ownership at the new boundary. Compare first
launch and recovery separately from warm Resume.

#### Merged portal and private player

The release branch through `02e8744b2` integrates main `fc7c5ab33`.
The private branch at `27f7bdb46` differs only in the player pin.
It pairs Dolphin Web `d1e5909` (`4.2.3-24`) with that source. Build
the `romd-player` target from a clean Git archive plus the verified
local player artifact. Use the normal Dockerfile with rootless Podman.
Run nginx on loopback and the consumer portal on the source host.
Both compiler modes served the pinned manifest and all 167 assets
with matching SHA-256 values. Check Wasm content types, the exact
allowed portal origin, document isolation and `no-store` on the
document and configuration in all three administrator settings.
The GameCube-off control refused the launch before manifest or media
transfer. The separate synthetic NES fixture passed with the platform
enabled and disabled.

**Upgrade and cache.** The first launch with the merged portal stopped
before delivery. The existing RVZ proofs did not match the new media
assembly. The [verification-only procedure](../self-hosting/media-processing.md#rvz-decoder-re-verification)
completed in 26 seconds with conversion off. All six RVZ discs had
proofs matching all three hosts. A digest of the seven retained
representation records matched before and after.

The [private comparison image](#private-assembly-comparison) at
`ed1fe23df` then passed the `default cache` test on the merged portal.
Each of the three launches required a successful new manifest. Cold
launch used one content transfer. Warm Resume used none. Clear cache
from the account menu followed by Resume required one transfer. C++
Resume in the same isolated profile used none. Every visit restored
the save and detached the player. This check uses the portal's own
cache with a single disc below the default budget. Storage deadlines
and late database connections were tested separately with simulated
stalls.

Repeat on the rebuilt `27f7bdb46` player using Dolphin diagnostics
`ff9211a`. The same four visits obtained one fresh manifest each
with transfer counts of 1, 0, 1 and 0. In a separate new profile,
save two different games into slot 1 in the same tab and return
to the first. The three authorized launches used 1, 1 and 0 media
transfers. The first game's own save resumed after the switch.

**Short gameplay.** On the rebuilt image at `27f7bdb46`, launch each
of six authorized demo titles once in each compiler setting. All 12
visits obtained one manifest and transferred the media once. All
reached ready regions, increasing chains, presentation, running
audio, a validated local diagnostic download and clean frame
detachment. None reported a refusal, rejection, assembly failure or
compiler failure. The paired visits installed the same module count
for each title (36–148). The default installed 4,315–16,125 rewrites
and a direct replacement on five titles. The remaining title used
rewrites without a direct replacement. C++ installed neither.
Per-title observations covered 150–181 advancing fields after
preparation. These are functional checks during other builds.
They establish neither sustained speed nor physical output quality.

**Source and delivery.** Reconstruct the pinned player from 45 Git
inputs using a fresh Cargo home on the same Linux host. The SDK and
npm caches were available. The archive, manifest, all assets and
external symbol map matched. The rebuilt checkout passed 549 ordinary
tests, 57 linked checks, seven upgrade and pacing checks, and 254
dispatch replays in each of nine configurations. The compiler warning
categories matched `-23`, including interleaved deprecation output.
Two independently generated source drafts matched byte for byte.
ROMD's archive verifier checked their internal pin and outer digest
against a temporary local pin. The 48 external notice inputs and 20
staged SVGs matched. Fifteen icons have exact path references. One
has a verified translated reference with 54 matching moves and
segments. Five icons still needed manual review at this stage. See the
[published player](#published-gamecube-player) for the subsequent checks.

#### Private assembly comparison

Use ROMD `ed1fe23df` with Dolphin Web `d1e5909` for the private
`4.2.3-24` candidate. The control is `99e34a7e7` (`-23`). Among
167 assets only the assembler and source inventory changed. The
archive grew by 277 bytes. The new assembler copies bodies into the
final Wasm buffer and checks overlap against the ordered frontier or
the nine possible conflicting starts for an out-of-order relocation.
The same code serves worker and inline assembly.

**Output check.** In two separate local Resume diagnostics, assemble
each group both ways in the worker, alternating which runs first.
Compare all returned metadata and every byte. Both compiler settings
matched all 143 modules from 17,436 fragments. Rust emitted
138,825,631 bytes and C++ 142,713,715. Summed assembler wall time
fell from 2,875 to 751 ms for Rust and 2,873 to 819 ms for C++.
Exclude these diagnostic visits from the comparison. They share a
worker and the C++ visit overlapped other work. Three initial probe
attempts failed to load or retain worker isolation and are excluded.

**Resume comparison.** Use the two production Dockerfile player
images with the local source portal at `c407b618e`, before the portal
game cache merge. Keep the same Chromium profile and checkpoint.
Run `resume-unpaced` without a warmup override. Measure for 45 seconds
from the applied restore. Each pair compares the same hardware
profile, reversing order for the second pair. The reference uses
four physical cores. Stress uses two cores with measured contention
targeting half the unloaded worker throughput. This is a simulation.
The separate backend pairs use only the new player.

| Profile and comparison | Player | Preparation s | Guest speed | Fresh pictures | Longest gap ms | Uncovered audio s | Worst audio gap ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Reference | -23 Rust | 6.87 | 95.15% | 2,481 | 267 | 0.82 | 168 |
| Reference | -24 Rust | 5.00 | 95.50% | 2,492 | 252 | 0.85 | 157 |
| Reference | -24 Rust | 5.98 | 95.64% | 2,480 | 166 | 0.88 | 132 |
| Reference | -23 Rust | 6.96 | 94.70% | 2,474 | 217 | 1.00 | 114 |
| Stress | -24 Rust | 13.54 | 78.48% | 1,190 | 733 | 6.98 | 392 |
| Stress | -23 Rust | 18.01 | 72.42% | 1,175 | 616 | 8.71 | 498 |
| Stress | -23 Rust | 17.62 | 73.09% | 1,169 | 683 | 8.97 | 529 |
| Stress | -24 Rust | 13.25 | 78.42% | 1,295 | 604 | 6.98 | 451 |
| Stress backend | -24 C++ | 8.96 | 86.22% | 1,301 | 585 | 4.35 | 530 |
| Stress backend | -24 Rust | 13.31 | 78.21% | 1,265 | 317 | 7.19 | 370 |
| Stress backend | -24 Rust | 13.18 | 78.95% | 1,271 | 484 | 6.76 | 402 |
| Stress backend | -24 C++ | 9.23 | 84.90% | 1,387 | 609 | 4.66 | 466 |

In both launch orders the new assembler finished earlier. Mean
preparation fell from 6.92 to 5.49 seconds on four cores and from
17.82 to 13.40 seconds under contention. On four cores the candidate
produced fewer fresh pictures in the first five seconds in both
orders (157 versus 179 on average). Between 5 and 15 seconds mean
speed rose from 92.72% to 99.22%. The two 45-second audio results
moved in opposite directions. Under contention mean uncovered audio
fell from 8.84 to 6.98 seconds. Most of that improvement came after
15 seconds. The new player still ran at only 30.47% speed from
5 to 15 seconds under contention, with longer picture interruptions
in that window in both orders.

Across the separate stress backend pairs, Rust took 13.25 seconds
to prepare versus 9.09 seconds for C++. Mean audio coverage loss
was 6.97 versus 4.51 seconds. Rust had the shorter worst fresh
picture hold in both orders. Keep the faster assembler for further
testing in both configurations. Neither qualifies this client profile.

All 12 visits passed calibration and observed browser affinity.
Worker throughput was 99.89–100.28% on the reference and 49.04–50.00%
under contention. The harness checked 143 modules, six deferrals,
no assembly or compiler fallback, no rejected installations and
active chaining. Rust installed 16,125 rewrites and one direct
replacement each time. C++ installed neither. Installation counts
alone do not prove execution.

Measurements use the presentation messages and scheduled Web Audio,
without physical display or speaker instrumentation. Two pairs per
comparison at one checkpoint do not establish long-session quality,
a minimum hardware specification or an emulation-thread CPU ratio.

**Functional checks.** In separate instrumented playback the direct
completion count increased by 88,267 and the rewrite entry count by
81,304,033. With the region worker withheld, the player recorded
one compiler fallback and no rewrites or direct replacements while
advancing 147 fields. Simulated WebGL refusal stopped before a
manifest or disc transfer. The default player restored slot 1 twelve
times. Save & Quit on a fresh profile, resume using C++ on the same
image, roll back to `-23` Rust and resume again on `-24` Rust all
passed, including local diagnostic downloads and frame detachment.
These tests overlapped an independent build and do not count as
timings.

#### Private preparation comparison

Dolphin Web `a65f530` and ROMD `99e34a7e7` stage `4.2.3-23` on a
private qualification branch. Compare with the privilege-corrected
`-22` player at `c9e5ac72a`. Both use the same translator and Rust
policy. The candidate inlines Wasm decoding, indexes recent instructions
in a ring, skips a redundant scan when no self-loop is possible and
uses existing relocation order when sorted. It adds no new direct
PowerPC translations. Only the compiler adapter and loader, two Rust
workers and source record differed among 167 assets. The archive grew
by 27,224 bytes. Neither the public acquisition pin nor saves changed.

**Compiler checks.** In two full private Resume sequences from before
the privilege fix, the old and new workers agreed on 22,671 fragments
and all 45,247 intermediate publications. Compare code bytes, relocation
sites, masks, counters and probes and check final adapter results against
the recorded outputs. On one core, warm each adapter once and alternate
order across eight full pairs per sequence using Node 24.22.0 thread CPU
time. Median paired CPU fell 53.49% and 58.03%. These measurements
exclude worker loading, compilation, assembly and execution.

The production oracle matched 360 interpreter comparisons and 18
invalidations across the two floating-point flag settings. Each mode
also matched 70 block, 280 privileged region and 452 continuation
checks. The paired direct path remains eligible only with result flags
disabled. An instrumented 15-second visit observed 93,552 direct
completions and 100,295,186 entries into rewritten code. Exclude it
from timing. With the batch worker withheld, the player reported one
compiler fallback, no direct or rewritten fragments and 180 fields of
continuing execution. The C++ setting passed a separate launch.
Twelve slot restores succeeded on the default player. The simulated
WebGL failure stopped before disc transfer. The separate NES demo
reached both playing states with no Dolphin requests.

**First Resume.** Build both nginx images with the production Dockerfile
and rootless Podman. Use the local source portal at `60f94bca7` and the
same dedicated Chromium profile and checkpoint. Run the Dolphin
`resume-unpaced` diagnostic with `ROMD_WARMUP_STUDY` unset. Measure
45 seconds from the applied restore. The observer uses the presentation
messages and Web Audio scheduling. These diagnostics cannot establish
physical display timing, speaker output or emulation-thread CPU relative
to native.

Under two-core contention, compare the two default players in both
orders. Then compare the two compiler settings within `-23` separately.
The following rows are in launch order. Use pairs within each comparison.

| Player | Launch (s) | Preparation (s) | Guest progress (s) | Speed at 15–45 s | Uncovered audio (s) | Fresh pictures | Longest fresh gap (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `-22` Rust | 15.63 | 20.85 | 29.83 | 81.72% | 11.60 | 1077 | 576 |
| `-23` Rust | 15.31 | 18.68 | 32.02 | 87.71% | 9.62 | 1144 | 481 |
| `-23` Rust | 15.49 | 18.36 | 32.50 | 88.39% | 9.26 | 1182 | 398 |
| `-22` Rust | 19.35 | 21.57 | 29.51 | 80.45% | 12.12 | 1080 | 516 |
| `-23` C++ | 15.50 | 13.30 | 35.67 | 98.77% | 6.43 | 1219 | 484 |
| `-23` Rust | 15.38 | 18.49 | 32.15 | 87.91% | 9.29 | 1177 | 667 |
| `-23` Rust | 15.28 | 18.08 | 32.17 | 88.95% | 9.44 | 1161 | 550 |
| `-23` C++ | 15.44 | 13.11 | 35.90 | 98.90% | 6.41 | 1284 | 619 |

All eight visits passed calibration, affinity, isolation and worker
cleanup. Serial Wasm throughput ranged from 49.52% to 49.99% of
the uncontended two-core reference. All installed 143 modules, deferred
six and warmed none, with no rejection or assembly retry. Every
default visit reported 16,125 rewrites and one direct fragment. Both
C++ visits reported zero of each.

In the first four visits `-23` cut mean preparation by 2.70 seconds
and mean uncovered scheduled audio by 2.42 seconds. Both orders
improved. From 0–5 seconds the mean uncovered time **increased** by
31 ms. The gains came after that window. Guest progress rose by 2.59
seconds, with 84.5 more fresh pictures on average. The last control
took 19.35 seconds to launch. Two pairs cannot isolate a launch
effect or establish a reliable picture-tail improvement.

In the second comparison the new Rust player still spent 5.08 seconds
longer preparing and left 2.95 seconds more scheduled audio uncovered
than the same image with Rust disabled. The longest fresh gap favored
a different compiler in each order. Even the C++ visits lost over six
seconds of coverage. Treat both as failed playback on this simulated
client regardless of successful harness exits. This does not establish
a minimum physical CPU.

**Four-core reference.** Repeat the first comparison without contenders.
The checks measured 99.86–100.02% of reference throughput. All visits
passed isolation checks with the same Rust installation counts.

| Player | Preparation (s) | Guest progress (s) | Uncovered 0–5 s (ms) | Uncovered 5–15 s (ms) | Fresh pictures | Longest fresh gap (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `-22` | 8.13 | 41.71 | 1,116 | 698 | 2,424 | 235 |
| `-23` | 7.09 | 42.71 | 574 | 355 | 2,478 | 217 |
| `-23` | 6.93 | 42.83 | 536 | 319 | 2,486 | 153 |
| `-22` | 8.06 | 41.64 | 1,029 | 724 | 2,408 | 250 |

Mean preparation fell from 8.09 to 7.01 seconds. Uncovered scheduled
audio fell from 1.78 to 0.89 seconds. Both orders improved on these
metrics and fresh-picture counts. The longest individual audio gap
increased in one order and decreased in the other. From 15 to 45
seconds every visit sustained 99.98–100.00% guest speed and full
scheduled coverage. This ends before the later steering transition.
Keep the change for further qualification. Two pairs on one checkpoint
cannot establish smooth startup, endurance or a consumer hardware floor.

**Lifecycle and delivery.** With a fresh disposable profile, save on
`-23` Rust, resume using the same image with Rust off, roll back to
`-22` Rust and return to `-23` Rust. Each visit restored slot 1 twice,
passed pause and resume, confirmed advancing gameplay, checked the
local diagnostic download and completed Save & Quit. The same profile
recovered from a withheld launch manifest with Rust and interrupted
discovery with C++. A second fresh profile saved two separate titles
and resumed the first in one tab. These functional visits overlapped
a build and supply no performance evidence.

The qualification checkout passed pinned acquisition, lint, 2,759
web tests and the web build. A separate Chromium check verified the
candidate document and all 167 assets via the pinned nginx HTTPS
ingress with a local certificate and loopback player routing.
Gameplay used local source hosts. Full deployment, physical clients,
controller timing and independent tester feedback remain open.

**Reproducibility.** Reconstruct all 45 pinned repositories in a fresh
directory with an empty Cargo home. Both links passed 54 checks.
The rebuild matched the player archive, manifest, 167 assets and
external symbol map byte for byte. This used the provisioned SDK
and cached npm inputs on the same Linux host. The clean rebuilds
of `-22` and `-23` each reported 192 compiler warnings. We found no
new warning category after accounting for interleaved output from
parallel jobs.

The first upgrade run lacked the standalone upstream Wasm fixture.
After verifying the player, follow Dolphin Web `325ef2f` to stage
the upstream pair and the guest profile in the reconstructed checkout.
The upgrade suite passed 548 ordinary tests, 54 linked checks, seven
upgrade and pacing checks and 254 matching dispatch replays in each
of nine configurations.

Two private corresponding source drafts matched byte for byte. We
verified 5,765 checksums, compared 5,605 original source files against
a second unpatched checkout, applied the draft and checked the rebuilt
player. All 83 notice files and 48 external notice inputs matched,
including five npm archives. All 20 inline SVGs matched the staged
frontend. Fifteen have exact reference paths. Review `saveSavFiles`,
`loadSavFiles`, `cacheManager`, `exitEmulation` and `diskButton`
manually, along with the 54 source changes since `-20`. Independent
recipient verification and redistribution review remain open.

| Private archive | SHA-256 |
| --- | --- |
| Player | `d190ac2ec1d2354ecffb1e278bb9f6c357955fbde8c25e35b34cb7a5af19b94a` |
| Source draft | `be0098449c48b4d3b38acad571d446ede8a7d487f6652e9d32e3e5de846f881e` |

#### Privileged register access and private player comparison

The shared C++ emitter copied some special registers without checking
the guest's privilege at the instruction. In a synthetic user-mode test
the interpreter stopped at the first GQR1 access. The old region and its
Rust rewrite both executed the next two instructions. The read charged
four cycles instead of two and the write charged five instead of three.
Supervisor execution agreed. This comparison used the linked CPU probe
with floating-point result flags off. It does not identify a failure in
any particular game.

Dolphin Web `a3d069d` checks MSR.PR before each privileged direct access.
The helper commits previous writes and takes the exception at the
faulting PC. The translator revision changed from 37 to 38. The loader rejects old
identities before loading the compiler. This preserves the save format.
The private `4.2.3-22` build includes the [Rust worker change](#rust-worker-comparison)
from `-21`. The public `-20` control therefore differs in more than one
way. Use the interpreter comparison to attribute the correction.

In each floating-point flag mode, 70 block and 280 region comparisons
matched, including 140 rewritten regions. The tests covered the register array,
saved exception state, preceding and following stores, NPC and region
budget. They used each compiled region in both privilege modes.
The separate continuation suite matched 452 trials per mode. The
existing end-to-end oracle passed 240 comparisons and 12 invalidations
with the flags off and 120 comparisons and six invalidations with them
on. Direct paired translation is eligible only in the first case.

**Player checks.** ROMD `af3ff22ea` served as the control and the
private qualification branch at `c9e5ac72a` selected `-22`. Both
player images came from clean Git exports using the production Dockerfile
with rootless Podman on Linux amd64. The control acquired the public
package. The comparison used its verified private archive. Both used
local layer caches and development version labels. A separate Chromium
check validated the candidate document and 167 assets with the pinned
HTTPS ingress, a temporary certificate and loopback in place of Docker
DNS for the player. Gameplay used local source hosts and the nginx
images through the normal browser UI.

The initial launch refused delivery after the local managed decoder
changed. The existing six RVZ proofs did not include the active build.
The [verification-only procedure](../self-hosting/media-processing.md#rvz-decoder-re-verification)
completed all seven subjects with conversion off, added six matching
proofs and left the seven representation records unchanged. A fresh
launch then created a new browser slot on the public runtime.

This failure repeated after rebuilding the local source hosts on
`837044634`. Its changes from `af3ff22ea` were documentation only.
All three hosts had identical media assemblies, but none of the six
RVZ discs had a proof matching that assembly's module identifier.
The debug assembly's informational version included the new commit.
Verification with conversion off completed all seven subjects again,
added the six matching proofs and left the representation records
unchanged. The same isolated profile then resumed successfully.

A separate locked Release build of `Romd.Media` held the exported
sources, SDK, dependencies and output paths fixed. Varying only
the SDK's `SourceRevisionId` between those two commits changed the
module identifier. Repeating the first stamp reproduced the first
assembly byte for byte. Varying only the deployment property
`RomdSourceRevision` produced byte-identical assemblies. This test
covers the managed library in a source export. Check the actual
decoder identities after a rebuild before deciding whether installed
containers need re-verification.

The same dedicated profile loaded that slot twelve times per visit
on `-22` with Rust, `-22` with C++, `-20` with C++, then `-22` with Rust.
All 48 loads passed. Between the second and third visits a separate
Resume on `-22` with Rust loaded twice and used Save & Quit. The longest
observed Load-to-acknowledgement interval in the repeated visits was
308 ms. The local schema 3 reports matched the live player including
six deferred modules, zero refused, declined, invalid or stale modules
and no assembly retry. Both compilers installed 143 modules. Rust
reported 16,125 rewrites and one direct fragment.

A separate 15-second instrumented visit observed 93,659 completions
of direct Rust code and 99,055,459 entries into rewritten code.
Interrupting the batch worker download triggered one compiler fallback,
zero direct or rewritten fragments and 180 fields of continuing gameplay
in three seconds. Disabling GameCube retained 23 cores. That setting
and the simulated WebGL 2 failure both stopped launch before transfer.
These functional checks overlapped a rebuild. Exclude them from timing
comparisons and from physical controller, display or audio evidence.

Five additional titles passed startup with both settings on `-22`.
All five used rewriting with Rust enabled. Four reported one direct
fragment and one reported none. Admission counts alone cannot confirm
execution. The first two titles saved in the same tab and the first
resumed after the switch. Discovery interruption and a withheld
launch manifest each recovered through the portal on the primary
title with either compiler.

One additional title initially failed between launch and the first
region snapshot during the rebuild. Retain that failure. The original
stage covered readiness, chaining and a synchronous field fence.
The four diagnostic repeats on both versions and compiler settings
passed, as did the ordinary retries. Harness `222c613` separates
the wait, field fence, snapshot and compiler checks without logging
browser errors or media details. After the builds ended, six more
fresh launches of that title passed, three per compiler. The cause
of the original failure remains unknown.

With harness `0061592`, the isolated synthetic NES cartridge reached
both portal and player playing states with GameCube enabled and
disabled. Both visits fetched FCEUmm from the EmulatorJS CDN and
requested no Dolphin assets through startup. This covers one other
core's launch only.

**Playback after preparation.** Run `quality` on four physical cores
using Chromium with the Linux hardware WebGPU flags. Use one dedicated
profile and restore the same numbered slot after each fresh launch.
In order, run the public Rust control, corrected Rust and corrected
C++ player, then the same three in reverse. Collect four 30-second
windows on each visit. All six visits passed calibration, affinity,
interference, input, guest progress, canvas motion and audio activity
checks. The player files were unmodified. Instrumented runs are separate.

| Player | Mean launch (s) | Mean preparation (s) | Mean speed | Uncovered audio by visit (ms) | During seconds 60–90 (ms) | Peak renderer RSS (MiB) | Peak GPU process RSS (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `-20` Rust | 5.26 | 9.24 | 99.40% | 593, 538 | 519, 481 | 2,116–2,127 | 473–502 |
| `-22` Rust | 5.34 | 8.58 | 99.43% | 490, 618 | 453, 542 | 2,109–2,144 | 466–484 |
| `-22` C++ | 5.34 | 5.46 | 99.39% | 602, 493 | 567, 446 | 2,133–2,152 | 495–505 |

The corrected Rust player finished preparation 768 and 549 ms sooner
than the public Rust control. C++ finished 2.10 and 4.14 seconds sooner
than corrected Rust. These elapsed intervals can overlap playback.
The allocator high-water mark stayed near 877 MiB in every visit.
Driver restarts ranged from nine to 13 with no rejected submissions.
The largest single gap in scheduled audio ranged from 201 to 264 ms.
Both Rust comparisons reversed direction for total uncovered audio.
Two visits per arm cannot establish a sustained speed or sound advantage.
The repeated slowdown in the third window warrants separate tracing.
These measurements do not estimate physical sound, display timing or
emulation-thread CPU relative to native.

**Fresh-picture interruption.** On `-22` use Dolphin harness `222c613`,
the independently reproduced symbol map and `transition` in separate
diagnostic visits. First use `ROMD_TRANSITION_PROFILE=compile` for
Rust then C++. Repeat in reverse with `compile-warm`. The latter
keeps the scratch worker active during preparation after Resume by
intercepting the verified session module in memory. Leave the images
unchanged. Each visit records the first five seconds after observed
output, reloads a numbered slot after preparation and measures two
minutes. The early window misses silence before observed output.

| Compiler | Warmed of 143 | Early uncovered audio (ms) | Preparation (s) | Longest fresh gap (ms) | Lazy compilation in fresh gap (ms) | Longest guest output interval (ms) | Uncovered audio in 120 s (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Rust | 0 | 989 | 8.17 | 782 | 553 | 257 | 612 |
| C++ | 0 | 345 | 4.94 | 817 | 558 | 261 | 555 |
| C++ | 139 | 499 | 5.44 | 287 | 13 | 44 | 103 |
| Rust | 139 | 1,150 | 8.56 | 261 | 0 | 71 | 119 |

In the 60–90 second window the default Rust and C++ configurations
delivered 55.39 and 55.57 fresh submissions per second. Fresh intervals
at P50, P95, P99 and P99.9 were 16.67, 16.79, 33.40 and 258.17 ms on
Rust and 16.67, 16.77, 33.52 and 183.97 ms on C++. Neither trace had
unknown picture tags. The longest holds began 134 and 116 ms after the
host steering update. This timing does not identify the guest response.

On both ordinary visits lazy compilation on the emulation worker
overlapped about 70% of the longest fresh-picture hold. Within it,
one guest video interval took over 250 ms for 16.68 ms of guest time.
In that interval lazy compilation covered 235 ms on Rust and 240 ms
on C++. These times overlap the full-gap measurements. The warmed
visits had shorter holds, with their longest guest output intervals
outside those holds. Both still held a picture for over 250 ms.
The traces do not identify the Wasm functions or establish that all
overlap is removable.

Keep the ordinary stop on restore. The warmup intervention improved
the later interruption on both compilers, but early uncovered audio
grew by 161 and 154 ms respectively. These results cover one visit
per setting on one checkpoint and [earlier startup results](#earlier-controls)
varied with order. Test deferring warmup until audio stabilizes before
adopting a new policy.

**Delayed warmup.** Dolphin harness `7b7a417` tested the same private
`-22` image with Rust enabled. Both diagnostic arms intercepted the
same verified session module. The control stopped warming on Resume.
The delayed arm forwarded new offers at least five seconds after the
first applied restore, and only with at least 17 ms of contiguous
scheduled audio at the offer. It retained no earlier modules for later
warming. The existing worker limits and shutdown at the end of
preparation remained in effect. A worker can spend CPU on offers it
never acknowledges. A completion does not prove that Chromium later
reused the compiled function.

Each visit used a fresh Chromium process, the same dedicated profile,
the same numbered slot and the Linux GPU configuration above. All
four-core visits passed calibration and isolation. They installed
143 modules, deferred six, reported 16,125 rewrites and one direct
fragment, and had no compiler fallback or inline assembly retry. These
are preparation counts. This diagnostic does not count executed
instructions.

First use `resume-unpaced` with `ROMD_WARMUP_STUDY` in the order
shown below. Measure passively from the acknowledgement with no
second restore, steering input or save. Times in the audio columns
are milliseconds outside scheduled Web Audio buffers.

| Arm | Warmed / forwarded | Preparation (s) | 0–5 s | 5–15 s | 15–45 s | Longest fresh gap (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Off | 0 / 0 | 8.26 | 1295 | 678 | 0 | 250 |
| Delayed | 63 / 67 | 8.39 | 946 | 802 | 0 | 252 |
| Delayed | 68 / 68 | 8.25 | 960 | 705 | 0.44 | 165 |
| Off | 0 / 0 | 8.26 | 889 | 698 | 0 | 251 |

First offers came 5,007 and 5,122 ms after acknowledgement. The
0–5 second differences predate those offers. In the following ten
seconds, uncovered time increased by 124 and 7 ms in the delayed arm.
The two differences are small relative to variation across visits.

Next use `transition` with `ROMD_SECONDS=120`. Record the initial
five seconds from acknowledgement, wait for preparation to finish,
then load the same slot again. Trace fresh submissions during seconds
60–90 of the second playback. All four longest intervals were bounded
by two fresh submissions. No submission had an unknown tag.

| Arm | Warmed / forwarded | Early audio gap total (ms) | Longest fresh gap (ms) | Longest guest output interval (ms) | Fresh Hz | P99.9 (ms) | 120 s audio gap total (ms) | Peak renderer RSS (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Delayed | 60 / 63 | 1064 | 666 | 260 | 55.63 | 307 | 618 | 2232 |
| Off | 0 / 0 | 948 | 750 | 263 | 55.13 | 236 | 606 | 2132 |
| Off | 0 / 0 | 810 | 634 | 257 | 55.16 | 270 | 548 | 2118 |
| Delayed | 63 / 64 | 1093 | 618 | 205 | 56.23 | 143 | 492 | 2221 |

Mean speed was 99.33–99.45% by visit. Fresh-submission P50 was
16.67 ms, P95 16.75–17.56 ms and P99 33.39–33.44 ms. The longest
hold was 84 and 16 ms shorter with delayed warming. The P99.9 and
audio effects reversed between pairs. Peak renderer RSS rose by
100 and 103 MiB. Keep the ordinary stop on restore. The remaining
holds, memory cost and lack of a repeatable audio benefit outweigh
this result on a single checkpoint. These traces cannot identify
which skipped modules caused a later stall. Prioritize measuring
which functions actually compile during the interruption.

Repeat the passive `resume-unpaced` observation under two-core
contention. Measured serial throughput was 49.40–49.80% of the
uncontended two-core reference across the pre- and post-checks.
All four visits passed calibration, isolation and worker cleanup
checks, with the same installation counts as above.

| Arm | Warmed / forwarded | Preparation (s) | Guest progress in 45 s (s) | Speed from 5–15 s | Uncovered audio in 45 s (s) | Longest fresh gap (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Delayed | 34 / 35 | 21.48 | 29.20 | 26.31% | 12.20 | 717 |
| Off | 0 / 0 | 21.10 | 29.86 | 27.95% | 11.63 | 602 |
| Off | 0 / 0 | 22.32 | 29.26 | 26.99% | 11.74 | 518 |
| Delayed | 39 / 39 | 21.34 | 29.75 | 28.17% | 11.83 | 603 |

During seconds 5–15 delayed warming increased uncovered time by
229 and 112 ms. The controls alone lost over 5.6 seconds of coverage
in that interval. During seconds 15–45 guest video progress reached
80.72–81.41% of real time. A quality measurement beginning after
preparation misses this initial period. Treat the first restore on
this stress profile as a playback failure even when the harness
passes. This simulation cannot establish a minimum consumer CPU.

**Compiler comparison during the first restore.** Unset
`ROMD_WARMUP_STUDY` and repeat `resume-unpaced` on the same profile
under two-core contention. Use the same image with the default Rust
configuration and the administrator's C++ setting in both orders.
The harness still observes the acknowledgement and presentation.
The ordinary stop on restore remained active. No modules warmed.
All four visits installed 143 modules and deferred six without an
assembly retry. Each Rust visit recorded one direct fragment and
16,125 rewrites. Each C++ visit recorded zero of both. Calibration
measured 49.47–49.86% and all isolation checks passed.

| Compiler | Preparation (s) | Guest progress in 45 s (s) | 0–5 s uncovered (ms) | 5–15 s uncovered (ms) | 15–45 s uncovered (ms) | 15–45 s speed | Longest fresh gap (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Rust | 21.05 | 30.00 | 1999 | 5750 | 3924 | 82.63% | 483 |
| C++ | 13.37 | 35.39 | 1642 | 4747 | 80 | 98.05% | 397 |
| C++ | 13.77 | 35.69 | 1602 | 4843 | 118 | 98.27% | 668 |
| Rust | 21.16 | 29.56 | 2067 | 5593 | 4231 | 81.20% | 568 |

Switching to C++ shortened mean preparation by 7.53 seconds and
reduced uncovered scheduled audio in the first 45 seconds from
11.78 to 6.52 seconds. Both implementations still lost several
seconds of coverage during preparation. The longest picture gap
changed direction. This comparison identifies a cost of enabling
the Rust configuration under contention. It cannot assign that
cost to rewriting, direct compilation or scheduling individually.
Measure their worker and main-thread costs during preparation before
expanding the default compiler. Keep the administrator override for
diagnosis. One simulated profile and one checkpoint cannot establish
a universal backend choice.

**Two-core stress.** With no warmup intervention, launch the corrected
player with Rust, C++, C++ and Rust. Pin the browser and harness to two
physical cores and run one competing worker per core. Pre- and post-run
Wasm throughput was 49.39–49.91% of the uncontended two-core reference.
All four visits passed calibration and isolation checks. This is a
contention simulation on the same machine.

Launch took 13.81–14.37 seconds. Preparation took 20.67 and 22.07
seconds on Rust and 12.94 and 13.23 seconds on C++. The 30 seconds
after the numbered reload averaged 99.70–99.76% speed on Rust and
99.02–99.63% on C++. Scheduled audio had 8–32 ms uncovered on Rust
and 28–63 ms on C++. The short window excludes first Resume and
ends well before the steering transition. It cannot establish smooth
play on a consumer device or a lower hardware requirement.

**Sustained playback.** The default `-22` player completed one
15-minute calibrated four-core run on the primary checkpoint.
All 30 input samples matched. Average speed was 99.92%, ranging from
97.92% to 100.04% per 30-second window. The once-per-second canvas
probe detected 897 changes and the longest unchanged interval was
2.01 seconds. This sampling cannot distinguish a repeated picture
from a static scene. The audio driver restarted 12 times and rejected
no submissions. The schedule had 493 ms uncovered, including 444 ms
in seconds 60–90. The longest individual gap was 232 ms.

From the first to the last window, renderer RSS rose from 2,010 to
2,231 MiB and GPU-process RSS from 405 to 571 MiB. Peaks were 2,254
and 572 MiB respectively. The Wasm high-water mark stayed at 877 MiB
and allocated bytes ended within 2 MiB of the first sample. These
process totals alone cannot establish a leak or a steady ceiling.

A separate hour on the same default player and checkpoint with
harness `0061592` passed calibration and all 120 input checks.
Speed averaged 99.98% across the hour. The canvas changed at 3,591
sample points, with no unchanged interval over 2.01 seconds. Guest
progress and once-per-second motion do not rule out shorter freezes.
The audio schedule had 561 ms uncovered, including 489 ms in the
third window. The longest single gap was 251 ms, with 12 driver
restarts and zero rejected submissions across the session.

| Elapsed minutes | Mean speed for interval | Uncovered audio (ms) | Renderer RSS at end (MiB) | GPU process RSS at end (MiB) | Allocated Wasm at end (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0–15 | 99.92% | 561.0 | 2,252 | 625 | 470 |
| 15–30 | 100.00% | 0.2 | 2,249 | 669 | 471 |
| 30–45 | 100.00% | 0 | 2,277 | 735 | 482 |
| 45–60 | 100.00% | 0 | 2,276 | 747 | 476 |

The first 30-second sample measured 2,036 MiB in the renderer and
418 MiB in the GPU process. Peaks were 2,336 and 747 MiB respectively.
The allocator high-water mark stayed at 877 MiB. GPU-process RSS
grew more slowly in the final quarter-hour. It includes driver and
browser allocations and does not measure video memory. Check repeated
launches, cache growth and process reclamation on the final deployment.

#### Rebuilding and upgrading the RC.4 player

**Release inputs, 2026-12-22 UTC.** The [published prerelease](https://github.com/MoonlarkStudios/romd/releases/tag/v0.3.0-rc.4)
at ROMD `d13819816` contains Dolphin Web `af29335` (`4.2.3-20`).
The local operator check verified the downloaded Linux amd64 bundle,
file inventory and the provenance and SBOM attestations for that bundle
and all five signed images. The bundle pins the upstream ingress separately.
The [hosted checks](../maintainers/gamecube-preview.md#baseline-findings)
ran synthetic NES gameplay and authenticated the Dolphin files.

For the public Dolphin rebuild, verify both archives against the ROMD
pin and follow the source archive's README. A fresh checkout on the
Linux workstation verified 5,749 internal checksums, 45 Git revisions and
5,589 supplied source files. The build used a new home, new Rust and
Emscripten installations, fresh package caches and anonymous network
fetches. Host tools included Node 24.22.0 and 7-Zip 26.06. All 54 linked
checks passed. The archive, manifest and 167 assets matched both the
download and the earlier rebuild from the private kit. This was a second
build environment on one machine. It still needs network access.

The 83 files in the supplementary notice map matched their hashes.
Source checks covered 77 checkout and toolchain inputs, the system copy
of LGPL 2.1 and license files from five independently downloaded npm
archives. All 20 inventoried SVGs matched the source lines and the player.
The 15 exact Font Awesome references also matched archive SHA-512,
member SHA-256 and path strings. All 11 WC24 seed files and 194 generated
game settings matched the embedded data inventory. Keep the remaining
attribution and redistribution review separate.

**First checks on the signed player.** The source portal at `1a9bef203`
matched RC.4 outside documentation. After a new build the portal refused
the first disc manifest. A verify-only selection completed seven of seven
items in 22.3 seconds. Using the same portal, the signed player and a
local `4.2.3-21` image at `5c0aa981f` both executed direct PowerPC code
and rewritten Wasm. In separate instrumented cold launches, the direct
hot counters advanced by 92,292 and 79,830 during 15 seconds. The
rewritten counters increased by over 99 million each. Blocking the
Rust batch worker on each image caused one automatic fallback, with
143 installed modules, zero direct fragments and advancing output.

On the second title the signed image passed eight reloads before the
slot action click timed out on the ninth. The frame stayed attached.
A second visit saw all 12 acknowledgements, but three operations took
8.4, 25.1 and 91.7 seconds, and Quit timed out. A separate handoff
also timed out. These failures remain unexplained. The first timeout
preceded the Load command. Keep it separate from a missing worker
acknowledgement. These tests used a dedicated slot and never overwrote it.

**Cached document on upgrade.** In fresh browser processes with the
same profile, both Rust and C++ visits to the original local `-21` image
requested `-20` scripts. The image returned 404. The configuration was
current but the previous HTML document selected the old loader.
The [document cache fix](browser-player.md#player-document-freshness)
keeps the origin and saves stable. The release gate now checks the
actual playing frame URL, document hash and cache policy.

The two corrected builds used ROMD `581534cf8` and private trial
`26a268753`, differing only in the pin. They used the same source
portal and the same profile that experienced the 404s. The first four
visits alternated images, starting with `-21` C++, then `-20` Rust,
`-21` Rust and `-20` C++. All 48 numbered slot loads passed with pause
and silence at acknowledgement. The slowest menu operation took 1,104 ms.
Two further visits with Rust added 24 successful loads and verified
each actual playing frame and all 167 files. Returning to the signed
RC.4 player with the updated portal passed 12 loads per compiler.
Each completed visit also checked forward progress, the diagnostic
download and frame detachment without saving. The original failures
remain part of the record. These local checks used loopback containers,
a desktop browser and development hosts. Repeat against the exact
successor deployment and independent physical devices.

**Restoring delivery after a decoder change.** The source portal at
`23ed1790e` used the corrected `581534cf8` player with `4.2.3-20`.
After rebuilding the hosts, Resume on the second title received a
complete disc manifest with neither original nor RVZ delivery available.
The portal showed the verification hint. The browser requested one
manifest, transferred no disc data and opened no ready gameplay frame.
With that page still open, [verification without conversion](../self-hosting/media-processing.md#verify-retained-representations)
completed seven items in 20.3 seconds with none failed or skipped.
**Try again** requested a second manifest, transferred one disc and
resumed the previous save with an acknowledged epoch and active chaining.
The manifest alone cannot identify the cause of a delivery refusal.

Two fresh visits with Dolphin harness `af255f4` then loaded the
same numbered slot 12 times each, first with C++ and then with Rust.
The longest menu operations took 1,090 and 1,094 ms respectively.
Both visits verified continued progress, diagnostic download and
clean frame detachment without saving. Both installed 40 modules.
Rust reported 4,757 rewrites and one direct fragment. C++ reported
neither. Repeat the same-page retry across deployed hosts before
accepting the upgrade.

#### Recovering from a stalled playback manifest

The local consumer at `e11eb88d3` used the production player image
from `307b6b9a8`, Dolphin Web `4.2.3-20` and qualification harness
`ad3d4f2`. The first attempt stopped with a disc verification hint.
The retained RVZ proofs did not match the source hosts' decoder build.
The seven-item verification job completed without errors. The six RVZ
representations gained matching proofs and the retained representation
records remained unchanged. No conversion was requested.

One fresh Chromium profile created a slot with Rust enabled. The
launch restored it twice and completed Save & Quit. The next two
visits used the same account, profile and origin. The harness held the
first launch manifest request before it reached the server. Each visit
showed the timeout alert without a disc request or player frame, then
issued a fresh successful request from the same document on **Try again**.

| Resume visit | Timeout through new response | Fields in three seconds | Reported direct / rewritten bodies |
| --- | ---: | ---: | ---: |
| C++ | 15,409 ms | 180 | 0 / 0 |
| Rust | 15,392 ms | 181 | 1 / 16,132 |

Both visits acknowledged a restored epoch, advanced region chaining,
paused and resumed, downloaded diagnostics and detached the frame on
Quit without writing another save. The audio context was running.
These observations establish recovery on this fixture only. Body counts
refer to preparation. They do not measure execution, speaker output or
steady-state CPU. The timeout was deliberate. The original intermittent
handoff failure remains unexplained. Repeat with the exact packaged
consumer and player over the intended HTTPS origins.

#### Launch recovery and playback on the rebuilt candidate

ROMD `0123bb9e1` used Dolphin Web `4.2.3-20`. A clean Git export
without local Dolphin files built all four Linux amd64 images with
rootless Podman. The player acquired the pinned archive. Both the
installed manifest and all 167 listed files matched. The source portal
and APIs used the same commit and loopback player image, with hardware
WebGPU flags in Chromium. Re-verification without conversion again
updated six RVZ proofs and preserved the seven representation records.

The test reused the previous slot without overwriting it. With the
launch manifest withheld, Rust took 15,557 ms and C++ took 15,394 ms
through the successful retry. A separate test with harness `c0b74f5`
interrupted configuration discovery on the title page. A single
**Check playability** click reached **Resume** on the same document
in 179 and 182 ms respectively. Neither visit requested a grant or
disc before Resume. Both settings confirmed the saved epoch, gameplay,
pause, diagnostic download and clean exit. Both passed another 12
numbered restores. The longest menu operation was 1,152 ms and the
longest Load-to-acknowledgement interval was 295 ms.

A separate instrumented 15-second visit counted 94,498 completions of
the direct Rust body and 116,263,114 entries into rewritten code.
Blocking the region worker download left policy active and recorded
one fallback, zero direct or rewritten bodies and 180 fields of
progress in three seconds. A simulated WebGL 2
allocation failure blocked launch before a media manifest or game
runtime transfer. These probes establish execution and fallback on
one fixture. Exclude them from throughput measurements.

**After preparation.** Each quality visit resumed, waited for regions,
loaded the same slot and sampled four consecutive 30-second windows.
No simulated hardware limits were applied. Launch includes sign-in
and overlaps preparation. The RSS column uses window-end samples.

| Order | Compiler | Launch (s) | Preparation (s) | Speed | Speed at 60–90 s | Uncovered audio (ms) | Worst gap (ms) | Peak renderer RSS (MiB) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Rust | 7.44 | 8.43 | 99.21% | 97.14% | 682 | 145 | 2,156 |
| 2 | C++ | 5.28 | 5.52 | 99.35% | 97.69% | 607 | 250 | 2,132 |
| 3 | C++ | 5.76 | 5.46 | 99.35% | 97.85% | 582 | 153 | 2,161 |
| 4 | Rust | 5.26 | 8.35 | 99.41% | 97.90% | 575 | 222 | 2,135 |

Rust added 2.91 and 2.89 s of preparation. The change in uncovered
scheduled audio reversed with order. All four visits had 476–603 ms
uncovered in the third window and recovered to at least 99.83% speed
in the last. Each had 119 changed canvas samples of 120 and passed
the simulated input and guest progress checks. Driver restarts ranged
from 9 to 14 with zero rejected submissions. These software observations
cannot measure fresh-frame intervals, physical output or input latency.
The initial Resume interval precedes these samples. Keep both startup
and the recurring transition open for qualification.

**Final cancellation change.** ROMD `da9989978` also aborts a pending
page of title metadata if the other feed fails. A fresh build from this
commit passed the pinned ingress HTTPS check for the entry document,
configuration and 167 assets. The isolated nginx fixture replaced only
the Docker player address with loopback. It used a disposable certificate.

For functional testing, extract the consumer image's `/app/wwwroot`
as its application user and record the file digests. Serve the static
directory with Vite preview bound to loopback. Use the checkout's
consumer API proxy, the portal isolation headers and a browser-only
resolver rule to preserve the portal and player origins. Keep the
ordinary development session, authorization and verified demo receipts.
Check the requested static files against the image and use the packaged
nginx player. Intercepting individual document requests initially
failed at sign-in across a redirect. The first asset checks incorrectly
classified two browser-created image URLs as missing files. Compare network
assets separately from local blobs and verify the index by its
packaged path.

Two visits interrupted discovery and two interrupted a launch
manifest, once with each compiler setting.
Each verified 39 distinct portal files, confirmed Resume and a numbered
load, checked the downloaded diagnostic against the image and live
compiler settings, then detached without saving. Each advanced 180
fields in three seconds after the slot load. Both withheld manifests
recovered on **Try again** without a reload. This exercise used the
packaged frontend bytes with local APIs while integration tests ran.
Exclude these visits from performance scoring and deployed HTTPS
qualification.

With the same player and the source portal, a separate 15-second
instrumented visit recorded 81,088 direct completions and 109,268,414
rewritten entries. With the region worker blocked, C++ continued
after one fallback. Disabling GameCube retained every other configured
core. Both that setting and a failed WebGL 2 allocation stopped launch
before a manifest or game transfer.

**Fresh picture delivery on the rebuilt player.** After the host
tests finished, a separate two-minute display trace on each setting
used the same numbered slot and development portal. The player worker
reported fresh and repeated submissions. These measurements cover
seconds 60–90 after loading the slot, in launch order.

| Compiler | Speed | Fresh/s | Fresh intervals P50 / P95 / P99 / P99.9 (ms) | Longest fresh gap (ms) | Repeats in gap | Longest gap between any submissions (ms) | Uncovered scheduled audio (ms) |
| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| C++ | 97.23% | 57.31 | 16.67 / 16.73 / 18.32 / 182.55 | 719.61 | 11 | 283.32 | 587 |
| Rust | 97.54% | 57.50 | 16.67 / 16.72 / 17.57 / 133.53 | 801.13 | 11 | 351.20 | 526 |

Both longest fresh gaps began about 65 seconds after restore. Later,
around 112 seconds, both held a picture for 334–350 ms while the
longest submission gap in that final window stayed below 56 ms.
Compare with the [earlier controls](#earlier-controls) before assigning
a cause to either hold. One diagnostic visit per setting cannot rank
the compilers or establish physical display or speaker behavior.

#### Timing a numbered slot restore

On December 22, 2026, the source portal and loopback player image at
`307b6b9a8` used Dolphin Web `4.2.3-20`. Two disposable containers
served the same player revision. The Rust setting was the only
configuration difference. One new Chromium profile and one verified
title supplied the slot. The two compiler configurations passed 48
numbered loads in opposite orders with the browser defaults. The
median menu-to-resume times were 1,035.5 ms with Rust and 1,036 ms
with C++. A separate Save & Quit with C++ followed by Resume with
Rust also passed.

The Dolphin Web qualification harness varied the browser's motion
preference on that same profile. Each cell covers two visits of 12
loads each. The second pair reversed the order within each backend.
Values are medians in milliseconds. The two menu clicks open Saves
and the numbered row, before Load. The player observer runs from
just before Load until acknowledgement. Its interval overlaps the
browser commands. Do not sum these columns.

| Compiler | Motion preference | Two menu clicks | Observer to acknowledgement | Menu to resume | Longest total |
| --- | --- | ---: | ---: | ---: | ---: |
| Rust | No preference | 774 | 192 | 1,034.5 | 1,085 |
| Rust | Reduce | 72 | 182 | 317 | 376 |
| C++ | No preference | 774 | 195.5 | 1,031.5 | 1,088 |
| C++ | Reduce | 73 | 182 | 317 | 371 |

All 96 loads passed the epoch, pause and silence checks. The two
menu clicks accounted for most of the difference. Playwright waits
for clickable elements to settle and the preference affects the
whole page. This comparison cannot establish human input latency,
attribute the difference to one animation or explain the earlier
8–92 second delays. Keep the default experience unchanged.

The final harness at `eacd568` records a refused handoff as a failure.
It passed 533 local tests and a further 12 loads per compiler with
the default browser settings. The longest took 1,071 ms on each.
Each visit required continued guest progress, the diagnostic download
and frame detachment. No earlier timeout is cleared by these successful
visits. Use the harness's `test/romd/README.md` for reproduction.

#### Rust worker comparison

Dolphin Web `7a4f16b` changes how the Rust worker moves ranges of
retained bytes and relocation offsets when rewriting Wasm. The compiler
policy, direct PowerPC worker, pass order and scheduling stay fixed.
The worker shrank from 64,237 to 63,325 bytes. Replaying 22,671 private
fragments on both workers matched 45,247 intermediate publications and
both sequences of final outputs. Eight alternating pairs per title
showed median CPU reductions of 20.96% and 20.12% on the Node replay
thread. This measures the cost of preparation.

**First Resume.** Use the two corrected images above with Dolphin
harness `4703340`. Each visit gets a new browser process. Each pair
uses the same dedicated slot, profile and calibrated CPU configuration.
A selects `-20` and B selects `-21`. The primary title ran A B B A,
the second B A A B and the constrained primary B A A B. The
`resume-batch` observer patches verified modules in memory. Neither
arm enabled slicing, pacing or scratch warming. All visits admitted
one direct fragment with no rejected modules or fallback. The primary
installed 143 modules and reported 16,132 rewrites from 17,436 fragments.
The second installed 40 modules and reported 4,757 from 5,235.

The table gives means of two visits from the first applied restore.
The audio and presentation windows cover 45 seconds. Preparation and
the rewrite loop use elapsed time and can overlap playback. A fresh
presenter tag measures picture delivery inside the player.

| Title and profile | Worker | Preparation (s) | Rewrite (s) | 45 s uncovered (ms) | Worst audio gap (ms) | Guest progress (s) | Fresh tags | Longest fresh gap (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Primary, four cores | -20 | 8.94 | 3.30 | 2,166 | 161 | 41.09 | 2,375.5 | 193 |
| Primary, four cores | -21 | 8.22 | 2.66 | 1,831 | 200 | 41.63 | 2,402.5 | 175 |
| Second, four cores | -20 | 3.72 | 0.99 | 451 | 96 | 44.14 | 2,498.5 | 133 |
| Second, four cores | -21 | 3.54 | 0.81 | 279 | 79 | 44.48 | 2,514.5 | 138 |
| Primary, two cores at 50% | -20 | 22.15 | 7.47 | 12,731 | 540 | 28.64 | 1,058 | 583 |
| Primary, two cores at 50% | -21 | 21.14 | 6.19 | 11,586 | 499 | 29.89 | 1,099 | 571 |

The trial reduced rewrite time by 17–20% on average in each case.
All six adjacent pairs reduced preparation time, increased guest
progress and fresh tags, and reduced total uncovered audio. On four
cores the primary saved 669 and 773 ms in preparation, the second
343 and 16 ms. The primary's worst gap in scheduled audio grew by
3 and 77 ms. In three of six pairs the longest fresh gap grew.
The stress profile saved about a second in preparation but took
616 and 123 ms longer to launch. Its first five seconds still
averaged 1.94 seconds without scheduled audio. Even the faster
worker advanced less than 30 guest seconds in 45 seconds on this
profile.

Calibration, affinity and interference checks passed in all 12 visits.
The stress profile measured 49.46–49.77% throughput on two physical
cores. It simulates contention on this machine. It cannot establish
compatibility with a particular client. The sample is too small for
a reliable tail estimate or to attribute launch variation to Rust.
Neither arm measured physical sound, scanout or emulation-thread CPU.

**Two minutes after preparation.** Repeat with `quality` on the primary
title on four physical cores. Keep the packaged files unmodified and
enable the external audio and input checks. After Resume and region
preparation, restore the dedicated numbered slot and collect four
continuous 30-second windows. Run B A A B, then A B B A. The second
series tests whether the audio loss in both initial pairs persists.
All eight visits passed calibration and the basic gameplay assertions.

| Worker | Mean launch (s) | Mean preparation (s) | Mean speed | Mean uncovered (ms) | Mean uncovered in seconds 60–90 (ms) | Peak renderer RSS range (MiB) | Peak GPU process RSS range (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| -20 | 5.31 | 8.82 | 99.389% | 553 | 511 | 2,113–2,141 | 501–512 |
| -21 | 5.46 | 8.46 | 99.381% | 561 | 516 | 2,125–2,149 | 484–508 |

In chronological pairs the trial changed elapsed preparation by
+444, −501, −543 and −861 ms. It changed uncovered audio by
+163, +17, −7 and −140 ms. Each visit had a slowdown in the third
window with 403–624 ms uncovered. Driver restarts ranged from 9 to 13
per visit with no rejected submissions. All 32 windows passed guest
progress, controller input, canvas motion and audio activity checks.
The Wasm allocator high-water mark was about 877 MiB on both workers.
Process RSS includes other allocations. These once-per-second motion
checks cannot measure fresh frame timing.

Keep the optimization for further preparation tests. The repeat
does not establish a sustained speed or audio advantage or a consistent
audio regression. The transition interruption on both workers remains
the stronger finding. Preserve the pinned reference while investigating
that interruption and first-restore starvation.

#### Earlier packaged controls

**Packaged `4.2.3-20`, 2026-12-22 UTC.** ROMD `26a9ff1c5` used
Dolphin Web and the qualification harness at `af29335`. Two builds
on the same host produced identical archives and 167 identical assets.
The second used the private source kit with a fresh Cargo home. The
local player image came from a clean Git export and the verified archive.
Its revision, inventory and asset hashes matched the pin. The HTTPS
asset check used the pinned proxy with a loopback address replacing
Docker DNS. Gameplay used the authenticated source portal, with the
normal player origin routed to this image over loopback. Chromium
used hardware WebGPU flags on the development workstation. This leaves
the [full deployment and independent clients](../maintainers/gamecube-preview.md)
unverified.

**Final local image comparison.** A fresh Git export of ROMD
`c8b6773f8` and the pinned archive produced a second player image.
The 167 assets and the manifest matched the gameplay image byte for
byte. Across 179 web files the only changes were the ROMD revision
in the player bundle, its generated filename and the HTML reference
to that filename. The second image passed the Chromium HTTPS asset
and default configuration checks. The [first Resume follow-up](#first-resume-on-the-final-local-image)
uses the second image. The following restore, execution, playback and
endurance results use the earlier image.

**Restore regression.** An obsolete cleanup timer could remove the
temporary file for a newer restore before the core accepted it. This
could end the session without damaging the browser slot. A synthetic
clock reproduced this on both `-18` and `-19`. All twelve synthetic
loads and final cleanup passed with `-20`.

Eight fresh browser visits on the previously
affected title ran Rust, C++, C++, Rust, C++, Rust, Rust and C++.
All 96 slot loads (12 per visit) advanced the acceptance epoch, with
playback paused and the listener muted at acknowledgement. The slowest
menu operation took 1,094 ms. The observer saw no removal of the
temporary file before acceptance. Gameplay and chains advanced after
the last load on every visit. These runs quit without saving. The
five-second deadline and save format were unchanged.

Six titles resumed and loaded existing slots on both compilers.
One crossed Rust → C++ → Rust. Each visit checked pause, two slot
restores, continued gameplay, Save & Quit, player detachment and a
local diagnostic download. A new profile also saved two different
games and resumed the first in the same tab. Re-verification after
the decoder change took 26 s for six RVZ proofs with conversion off.
All seven stored representation records remained unchanged.

**Compiler and availability.** Five of the six titles admitted a direct
fragment with Rust on. The sixth reported 4,321 rewrites without a direct
fragment. A separate 15-second execution probe on the primary fixture
counted 92,607 direct completions and 92,796,681 rewritten entries.
Only that probe establishes actual execution on this build. Cold boot
warmed 139 modules. Blocking the batch compiler worker recorded one
fallback, zero rewrites and zero direct fragments. The game kept
playing. The disabled platform and missing adapter cases both passed.
The synthetic NES fixture played in both platform configurations
without loading Dolphin.

**Paired playback on `-20`.** Fresh Chromium processes used the same
profile, Resume and slot restore in both launch orders. Each sample
below covers two minutes after the slot restore without per-picture
tracing. Launch includes login and handoff. Preparation can overlap it.

| Order | Compiler | Launch (s) | Preparation (s) | Mean speed | Changed samples of 120 | Uncovered audio (ms) | Worst gap (ms) | Renderer peak RSS (MiB) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Rust | 5.20 | 8.72 | 99.33% | 116 | 611 | 248 | 2,122 |
| 2 | C++ | 5.33 | 4.88 | 99.33% | 117 | 599 | 208 | 2,122 |
| 3 | C++ | 5.28 | 4.74 | 99.46% | 116 | 473 | 196 | 2,116 |
| 4 | Rust | 5.76 | 9.71 | 99.37% | 119 | 563 | 206 | 2,124 |

Both comparisons showed longer preparation with Rust (+3.84 and
+4.97 s) and more uncovered scheduled audio (+12 and +90 ms).
All four visits slowed to 97.49–97.96% during seconds 60–90. These
pairs warrant more trials. They establish neither a general compiler
regression nor emulation-thread CPU savings. They omit the beginning
of Resume and cannot establish first-restore audio quality.

**Fresh pictures.** A separate diagnostic on each compiler traced
submissions from the presenter. During seconds 60–90 the longest
gap between new picture tags included ten repeats on Rust and eleven
on C++. The longest gap between any two submissions was 317 ms on
Rust and 252 ms on C++. These timestamps exclude monitor scanout.

| Compiler | Fresh Hz | P50 (ms) | P95 (ms) | P99 (ms) | P99.9 (ms) | Longest fresh gap (ms) | Worst scheduled audio gap (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Rust | 56.07 | 16.67 | 16.74 | 33.36 | 255.45 | 766.66 | 265.07 |
| C++ | 56.59 | 16.67 | 16.74 | 33.46 | 248.53 | 716.58 | 199.04 |

During seconds 90–120 both runs recovered to 99.99–100% speed with
no uncovered scheduled audio. They still had fresh-picture intervals
of 350 ms on Rust and 333 ms on C++. Repeated pictures can reflect
guest behavior. These observations alone cannot determine whether
a player would perceive a freeze or hear a gap.

**Two-core stress check.** The consumer portal at `132c96844`
and harness at `61016eb` used the same player image and checkpoint.
The consumer now checks WebGL 2 allocation before granting media.
Simulating a null context with a working WebGPU adapter blocked both
the manifest request and the runtime download. Missing adapter and
ordinary launch checks also passed.

The Linux contention harness used two physical cores and a serial
Wasm throughput target of 50%. Before and after each visit it measured
49.35–49.68% of unloaded throughput. All four visits passed the
affinity, quota, background activity and contender shutdown checks.
These are two-minute observations with automated input on one host.
They do not represent a specific consumer device.

| Order | Compiler | Launch (s) | Preparation (s) | Mean speed | Last 30 s | Uncovered audio (ms) | Worst gap (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Rust | 15.15 | 22.97 | 97.54% | 91.37% | 2,426 | 659 |
| 2 | C++ | 13.89 | 13.45 | 97.28% | 90.63% | 2,520 | 824 |
| 3 | C++ | 13.98 | 13.47 | 97.19% | 90.21% | 2,746 | 614 |
| 4 | Rust | 13.95 | 22.17 | 97.22% | 90.24% | 2,802 | 723 |

The first 30 seconds ran at 99.32–99.70% speed. The last 30 seconds
accounted for 2.20–2.54 s of uncovered audio. The order reversed
the difference in total uncovered time. Rust took 8.69–9.51 s more
to prepare. Neither setting delivered sustained full speed on this
profile. A short launch check would miss the interruption.

**One continuous hour on Rust.** The same portal and player ran
on four physical cores with the regular quality sampler. All 120
half-minute windows passed guest progress, simulated stick and button
input through the guest controller, visible motion and active audio.
The test restored the same slot, quit without saving and closed the
browser. These are cumulative checkpoints in one visit.

| Elapsed | Mean speed | Changed one-second samples | Uncovered audio (ms) | Renderer RSS (MiB) | GPU process RSS (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 15 min | 99.91% | 896 / 900 | 677 | 2,287 | 652 |
| 30 min | 99.96% | 1,788 / 1,800 | 677 | 2,237 | 691 |
| 60 min | 99.98% | 3,581 / 3,600 | 678 | 2,287 | 730 |

The largest gap in the Web Audio schedule was 311 ms. The third
window ran at 97.48% speed and accounted for 599 ms uncovered. The
final 55 minutes added less than 1 ms uncovered. The driver recorded
13 restarts with zero rejected submissions. The Wasm allocator
high-water mark held at 877 MiB. Renderer RSS began at 2,003 MiB
and peaked at 2,339 MiB. GPU process RSS grew from 402 MiB to its
730 MiB peak. Check longer sessions and reclamation after repeated
shutdowns. Process RSS does not identify a leak or measure GPU
memory allocation. This run does not establish physical controller
latency, audible continuity or frame pacing on a tester's device.

#### First Resume on the final local image

The later checks used the same pinned package in the local
`c8b6773f8` player image and the development portal at `3954978ed`.
The primary title used a copy of the dedicated qualification profile.
On restarting the source hosts, the consumer initially refused an
incomplete launch manifest.
[Verification with conversion off](../self-hosting/media-processing.md#verify-retained-representations)
completed seven retained items in 22.3 seconds with none skipped or
failed. The same game then resumed. This checks local recovery only.

**Packaged player.** A new profile saved a second title through
Rust, reloaded the slot twice and used Save & Quit. Two fresh visits
then restored that slot 12 times each, first with C++ and then Rust.
The harness observed temporary file cleanup without replacing any
player module. All 24 passed the epoch, pause and listener checks.
The slowest menu operations took 1,087 ms and 1,108 ms respectively.
Both visits
confirmed resumed progress, the local diagnostic download and player
detachment. Both quit without saving.

The `d03c340` Dolphin harness starts at the first applied restore,
before listener gain necessarily returns. It observes Web Audio buffer
coverage, guest video interrupts and fresh presenter tags for the
same 45 seconds. It leaves the scratch worker shutdown unchanged.
The harness patches verified modules in memory. Use these results
to choose investigations. Keep ordinary package qualification separate.
An early pilot accepted an asynchronous polling result without samples.
Exclude it. The corrected predicate returns a synchronous false until
both clocks cover 45 seconds and rejects incomplete windows.

**Translation pacing.** A lets translation run normally. B asks the
translator to wait briefly for audio replenishment. Each row averages
two fresh processes on four physical cores. Rust ran A B B A, then C++
ran B A A B. Within each compiler compare adjacent pairs. The order
across compilers was fixed. Every visit installed 143 modules. Rust
reported 16,132 rewrites and one direct fragment. C++ reported neither.
These are preparation counts, without execution markers.

| Compiler | Pacing | Preparation (s) | 0–5 s uncovered (ms) | 5–15 s uncovered (ms) | 45 s uncovered (ms) | Guest progress (s) | Fresh tags | Longest fresh gap (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Rust | Off | 8.80 | 1,214 | 976 | 2,190 | 41.12 | 2,384 | 225 |
| Rust | On | 9.13 | 970 | 1,086 | 2,056 | 41.07 | 2,359 | 208 |
| C++ | Off | 4.98 | 310 | 159 | 468 | 43.57 | 2,514 | 175 |
| C++ | On | 5.60 | 132 | 210 | 341 | 43.73 | 2,519 | 250 |

The pacer waited 708–914 ms on Rust and 888–972 ms on C++. Every
pair recovered early coverage and lost some of it during seconds
5–15. No scheduled gaps occurred in seconds 15–45. Rust lost
7–43 fresh tags and 17–83 ms of guest progress in both orders.
C++ gained guest progress but its longest fresh gap grew by
67–84 ms. Keep pacing off. A silent buffer counts as scheduled.
No test measured speaker output or display scanout.

**Scheduling the Rust passes.** Dolphin harness `eab9c45` used the same
45-second observer and left audio-based pacing off in both arms.
The harness intercepted one more verified file, the compiler wrapper.
One arm ran all fragments in a module consecutively. The other
yielded to the page after at least 2 ms at a complete fragment
boundary and rechecked cancellation. It applied throughout preparation.
Both arms measured the rewrite loop, direct attempts, changed-batch
assembly waits and validation. None of these elapsed times establishes
host CPU consumption.

Each title and hardware profile used two fresh pairs in opposite
orders. The primary title used whole, sliced, sliced, whole. The
second title reversed that sequence. Before each series the harness
used a dedicated local browser profile. The 143-module case processed
17,436 fragments and reported 16,132 rewrites. The 40-module case
processed 5,235 fragments and reported 4,757 rewrites. All admitted
one direct fragment, with no rejected modules, compiler or assembler
fallback or scratch warming. The arms agreed on counts. The diagnostic
does not compare generated bytes or prove execution of those fragments.
Two earlier launches failed CPU calibration. The results exclude
them and the unpaired control. The fresh series passed calibration and isolation
checks. CPU affinity was verified without an exclusive system reservation.

| Title and profile | Slicing | Preparation (s) | Worst rewrite burst (ms) | 45 s uncovered (ms) | Guest progress (s) | Fresh tags | Longest fresh gap (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Primary, four cores | Off | 9.03 | 145–147 | 2,414 | 40.86 | 2,363 | 185 |
| Primary, four cores | On | 9.89 | 11–13 | 489 | 42.71 | 2,482 | 215 |
| Second, four cores | Off | 3.96 | 86–89 | 391 | 44.31 | 2,515.5 | 151 |
| Second, four cores | On | 3.88 | 5–9 | 209 | 44.72 | 2,537.5 | 192 |
| Primary, two cores at 50% | Off | 22.92 | 307–332 | 13,137 | 28.18 | 1,011 | 446 |
| Primary, two cores at 50% | On | 25.96 | 41–48 | 10,681 | 28.70 | 1,055.5 | 574 |

Each row gives means except for the range of worst rewrite bursts.
Slicing reduced uncovered time and increased guest progress and fresh
tags in all six pairs. On four cores, the primary title still spent
3.33–3.40 s in synchronous rewriting across both arms. Direct attempts
took 3.8–5.1 ms and validation 241–258 ms. Breaking up the long
bursts recovered 1.72–2.13 s of audio coverage while adding 860–864 ms
of preparation. The second title recovered 66–299 ms of coverage.
The first scheduled buffer with signal arrived 101–159 ms earlier on
the primary title and 448–472 ms earlier on the second.
Both titles had zero uncovered time after second 15 on four cores.
The direction of the longest fresh gap changed with launch order on
each title. No steady-state CPU benefit follows from these results.

Under two-core contention, calibration measured 49.5–49.9% of the
same mask's unloaded throughput. Both sliced runs took longer to
prepare (+2.77 and +3.30 s) and worsened the longest fresh gap
(+93 and +164 ms). All four visits lost more than 10 s of scheduled
audio in the first 45 s. This profile is unsuitable for dependable
playback and does not represent a specific device.

**Decision.** Retain the scheduling experiment in the harness only.
Investigate the late picture holds and reduce the time spent in
the synchronous Rust passes before changing the pinned runtime.
Require fresh comparisons with unmodified packages and extended
playback through the later transition. Physical audio, controller and
display measurements remain open.

#### Previous save controls

**Packaged `4.2.3-19`.** ROMD `fa035583f` used Dolphin Web
`1d4758f` and harness `7da3c13`. An independent build directory on
the same Linux host reproduced the archive and manifest. The local
rootless Podman build used a clean Git export and the verified archive.
The image revision, frontend software inventory and all 167 asset hashes
matched. The authenticated source portal and isolated Chromium profile
used the normal player origin mapped to the image on loopback. These
tests used hardware WebGPU launch flags on the development workstation.
Full Docker deployment, independent clients and physical sound, display
and controllers remain [open gates](../maintainers/gamecube-preview.md).

The new managed media decoder again required six fresh RVZ proofs.
Verification with conversion off completed in 23 s and left all seven
stored representation records unchanged. The original `-18` slot
resumed on Rust, C++ and Rust again. Each visit checked pause, two
slot restores, advancing output and chains, Save & Quit and frame
detachment. A cold default boot and an induced Rust worker fetch
failure passed. The latter recorded one fallback and kept playing.
Each downloaded report matched the ROMD revision, package digest
and observed compiler counts. A separate instrumented 15-second run
counted 92,715 direct completions and 97,250,211 rewritten entries.
This verifies both paths on that fixture. It gives no CPU speedup
estimate and says nothing about coverage on other titles.

**Repeated restores on `-19`.** All six titles eventually resumed
from `-18` slots and passed on both compiler settings. One title
failed a paused load on C++ before passing three retries across
both settings. On that title the first C++ stress visit loaded
the slot 12 times. The first Rust visit failed on load seven.
Three subsequent 12-load visits passed before a Rust run failed
on the first load with a missing acknowledgement. The player
retired the session. The original saved slot remained loadable.

A diagnostic saw removal of the temporary file before acceptance
on loads seven, eight and nine. Only the ninth timed out. RetroArch
queues the path and subsequently opens the file. Once opened, an
unlink can be harmless. The trace did not time the open. A separate
synthetic clock test reproduced the race directly. Two writes
4,999 ms apart left no file for the second task to open after
the first cleanup. Do not distribute this build. Test the corrected
package on both compilers and retain these failures.

**Two-minute playback on `-19`.** Each launch used a new Chromium
process, the same profile, a Resume and the same slot reload. The
playback measurement begins after the slot restore. Launch includes
the local login and handoff. Preparation can overlap launch. Keep
the initial Resume audio interval separate.

| Order | Compiler | Launch (s) | Preparation (s) | Mean speed | Changed canvas samples of 120 | Uncovered audio (ms) | Worst gap (ms) | Renderer peak RSS (MiB) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Rust | 5.21 | 8.74 | 99.30% | 117 | 652 | 238 | 2,120 |
| 2 | C++ | 5.39 | 4.76 | 99.33% | 119 | 609 | 283 | 2,130 |
| 3 | C++ | 5.45 | 4.83 | 99.41% | 119 | 555 | 218 | 2,136 |
| 4 | Rust | 5.42 | 8.73 | 99.39% | 116 | 579 | 264 | 2,118 |

All four runs slowed to 97.42–97.81% in seconds 60–90. Compared in
both launch orders, Rust added 3.90–3.98 s of preparation and 24–43 ms
of uncovered scheduled audio. The change in the worst gap reversed
with order. Two pairs cannot establish a systematic regression. A
changed canvas sample once per second cannot establish continuous
delivery of fresh frames. The transition remains a playback concern.

#### Earlier controls

**Earlier local candidate, 2026-12-21.** ROMD `8c4cf3cdf`, Dolphin Web
`4.2.3-18` at `3387cd0`. Linux x86-64 Chromium on the development workstation
used explicit hardware WebGPU launch flags. An isolated ROMD source portal
authorized each title and served verified media. Chromium routed the
normal player origin to the local production player image over loopback.
An additional Chromium check verified all 208 assets over loopback HTTPS
with the pinned nginx image and a disposable certificate. The template
used a local player address in place of Docker DNS. This tested asset
delivery only. Stock-browser compatibility and the deployed HTTPS stack
remain [open gates](../maintainers/gamecube-preview.md).

**Local decoder upgrade.** On the subsequent `75fead449` source hosts,
the six retained RVZ test discs lacked proofs matching the running
managed decoder assembly. A complete single-disc manifest returned
both formats as unsupported and blocked playback before the player
started. A [verify-only selection](../self-hosting/media-processing.md#rvz-decoder-re-verification)
kept all seven representation records unchanged, added six matching
proofs and retained the prior proofs. The same disc then launched with
the packaged player and saved to an empty slot. This tested the normal
admin API and worker in a local source session. An upgrade between
published images with an existing save remains unverified.

| Check | Observed scope | Limits |
| --- | --- | --- |
| Startup, save and recovery | Six single-disc titles, 12 launches. Three titles saved on Rust first, three on C++ first. All resumed with the opposite compiler, loaded a slot twice, paused, resumed, advanced fields and chains with an active presenter, downloaded local diagnostics and detached on Save & Quit. | Each title used a fresh dedicated profile. No cross-account recovery, in-game memory card or long gameplay per title claim. |
| Upgrades | A browser profile saved on `-16` resumed on `-17` and `-18`. | One fixture, fixed origin and account. Older releases and conversion from original to stored RVZ need separate coverage. One cold start on `-17` timed out before a successful retry. The cause remains open. |
| Game switching | In one Chromium tab and a fresh profile, saved two games to slot 1 in turn, returned to the first, resumed it and loaded its slot twice. Repeated at `75fead449` after RVZ verification. Each visit advanced 180 fields and detached on Save & Quit. | Two games per run. Process and GPU memory reclamation after extended sessions remain open. |
| Other systems | The release harness's synthetic NES cartridge reached both the player and portal playing states through the ordinary CDN path, with GameCube enabled and disabled. No Dolphin resources loaded. | Smoke only. The remaining cores need independent regression checks. |
| Compilation | Rust queued rewrites on six titles and a direct body on five. C++ queued neither. Cold launches reported 32–147 warmed modules. Resume reported zero warmed modules. | A queued translation or an installed module does not show that a guest reached it. Cold and restored preparations do different work. |
| Execution proof | A separate 15-second instrumented run recorded 80,999 direct completions and 118,548,852 entries into rewritten code. The selected direct body had no fallback entries. | One title. The harness checked module hashes before adding counters to the browser responses. Exclude this diagnostic from performance results. |
| Fallback and eligibility | Blocking the Rust compiler worker caused one compiler fallback. The core still admitted regions, reported 143 modules, queued no rewrites or direct bodies and advanced 180 fields in three seconds. Both a disabled platform and a missing WebGPU adapter stopped launch before the media manifest or runtime transfer. | Policy remains active with the compiler disabled. No physical hardware failure or mid-game device loss was simulated. |

**Matched playback.** Four two-minute replays of one saved scene ran on
four physical cores. The harness verified browser affinity, calibrated
serial Wasm throughput within 0.2 percentage points of the unloaded
reference and observed scheduled Web Audio. Each run restored the same
slot. The launch interval includes login, title navigation and first
guest output. Background preparation can overlap it. Do not add them.

| Order | Compiler | Launch | Preparation | Mean speed | Uncovered audio | Worst gap |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | Rust | 5.95 s | 9.76 s | 99.36% | 613 ms | 291 ms |
| 2 | C++ | 5.29 s | 4.79 s | 99.41% | 532 ms | 227 ms |
| 3 | C++ | 5.37 s | 4.86 s | 99.36% | 604 ms | 251 ms |
| 4 | Rust | 5.41 s | 8.70 s | 99.39% | 564 ms | 218 ms |

All four slowed to 97.48–97.75% in the 60–90 second interval and
recovered in the following window. The difference in total uncovered
audio reversed with order. Investigate this interruption on both paths.
The Rust preparation cost was consistently higher. These checks measure
neither physical sound output nor uninstrumented host CPU savings.

**Presentation diagnostics.** A separate worker trace found a 699 ms
fresh-picture gap on Rust. With repeat counting enabled, both paths
showed an interruption starting about 64 seconds after restore. These
figures describe the third 30-second window. The monitor, speakers and
input-to-display latency were not measured.

| Path | Fresh submissions/s | Fresh interval P50 / P95 / P99 / P99.9 (ms) | Longest fresh gap | Repeats in that gap | Longest gap between any submissions |
| --- | ---: | --- | ---: | ---: | ---: |
| Rust | 56.03 | 16.67 / 16.76 / 33.43 / 238.59 | 782 ms | 12 | 284 ms |
| C++ | 56.47 | 16.67 / 16.74 / 33.39 / 195.93 | 751 ms | 11 | 334 ms |

Around 112 seconds both traces also had a 333 ms fresh-picture gap
with 18–19 repeated submissions. In that final window no submission
gap exceeded 50 ms and the audio schedule remained covered. Repeated
guest pictures can therefore persist while the presenter is active.
Compare the same scene with native Dolphin before attributing held
pictures to the browser. The cause of the earlier slowdown remains open.

**Guest output and audio.** On `75fead449` a new slot reproduced the
interruption between 65 and 67 seconds after restore. The first pair
used Dolphin Web harness `cdd8fa6`. The reverse pair used `e922a6c`,
which also measured disc waits, framebuffer copies and window animation
callbacks. Both traced the third 30-second window with the same packaged
`-18` runtime. Changing instrumentation between pairs disqualifies
this as a performance comparison.

| Order | Path | Speed | Longest fresh gap | Longest guest output gap | Largest uncovered audio interval | Empty timers in audio gap |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | Rust | 97.58% | 700 ms | 270 ms | 205 ms | 8 |
| 2 | C++ | 96.23% | 969 ms | 420 ms | 312 ms | 12 |
| 3 | C++ | 98.03% | 701 ms | 268 ms | 222 ms | 8 |
| 4 | Rust | 97.80% | 856 ms | 217 ms | 273 ms | 11 |

Each longest interval between consecutive valid video outputs spanned
16.68 ms of guest time and fell within the longest fresh gap. No window
long task overlapped that interval. During each largest uncovered audio
interval the scheduler ran with an empty queue and recorded no polls or
submissions. In the reverse pair, animation callbacks continued with at
most 21.33 ms between callbacks on the audio clock. Samples bracketing
the longest video gaps showed new published region transfers and no
completed DVD reads, CPU waits on disc or immediate or deferred
framebuffer-copy time. This narrows the investigation to the supply of
guest work. It cannot exclude other graphics waits, work crossing the
sampling boundaries or host scheduling delays.

**First-use compilation on Resume.** In two further diagnostic runs
with the `1d4d361` harness, Linux charged the emulation worker 243 ms
over a 291 ms span inside the C++ output gap and 330 ms over 413 ms
on Rust. The worker switched out voluntarily 4,774 and 4,457 times.
Most V8 samples were unattributed. The next runs stopped CPU sampling
before the slot restore and traced Chromium Wasm events on that worker.

The ordinary player stops optional scratch compilation on Resume.
An in-memory diagnostic kept it active until preparation ended. The
worker received only copies of admitted code and used scratch imports.
Both arms used the same `-18` image and slot with display tracing. Each
round used four fresh browsers with the same isolated profile. The
second reversed the first and added an audio check before the slot
restore. Compare treatments within each round. These are diagnostic
results for one checkpoint, separate from release acceptance.

| Round | Compiler | Warmed of 143 | Preparation (s) | Output gap (ms) | Lazy compilations in gap | Longest fresh gap (ms) | Uncovered audio in 120 s (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Rust | 0 | 8.99 | 256 | 513 | 751 | 607 |
| 1 | C++ | 0 | 5.27 | 313 | 690 | 800 | 793 |
| 1 | C++ | 138 | 5.68 | 109 | 0 | 283 | 141 |
| 1 | Rust | 139 | 9.37 | 98 | 0 | 285 | 123 |
| 2 | Rust | 142 | 10.52 | 92 | 0 | 283 | 113 |
| 2 | C++ | 138 | 6.64 | 139 | 0 | 365 | 277 |
| 2 | C++ | 0 | 5.15 | 315 | 652 | 701 | 686 |
| 2 | Rust | 0 | 8.90 | 312 | 716 | 766 | 666 |

Each gap is the longest guest output interval in the third 30-second
window. These intervals can select different fields. Only one warmed
run had its longest output gap during its longest fresh-picture gap.
Each warmed trace recorded over 500 lazy compilation events elsewhere
on the same thread. In round two, the union of lazy compilation events
covered 285 ms on C++ and 265 ms on Rust in the unwarmed gap.
No trace identified which Wasm bodies were compiled or established a
physical speaker or display interruption.

**Audio immediately after Resume.** Round two also checked a different
interval after the first observed output. Rust had 1,559 ms uncovered
with warming and 1,118 ms without. C++ had 221 and 487 ms respectively.
The output check misses silence before the harness sees progress.

Four fresh Rust launches then started the Web Audio clock sample at
the first applied restore, before notifying the player. The harness
verified the image, intercepted the presenter in memory, skipped
compilation tracing and required a single audio context and epoch.
These checks excluded the slot reload. They measure holes in the
first five seconds of scheduled sound. They cannot establish audible
glitches or silence within valid buffers.

| Scratch warming | Preparation (s) | Uncovered (ms) | Longest gap (ms) |
| --- | ---: | ---: | ---: |
| Stopped | 8.84 | 1,173 | 172 |
| Active | 9.20 | 1,349 | 153 |
| Active | 10.11 | 1,122 | 132 |
| Stopped | 8.96 | 1,245 | 166 |

Repeating this sequence on two physical cores with 49.6–50.0% measured
throughput passed all four isolation and calibration checks. Uncovered
time was 2,080, 1,964, 2,092 and 1,923 ms. Longest gaps were 292–321 ms.
Preparation took 22.7–22.8 s with the ordinary stop and 24.5–24.6 s
with the warmer active. This stress profile represents contention on
the same development machine. It does not characterize a specific client.

Keeping the warmer active improved the later transition on both
compilers. It increased preparation time and the change in early audio
reversed with order. Keep the existing early stop pending tests of
delayed or paced warming, repeated restores and other titles.

**Constrained clients.** On two physical cores with reversible contention,
the stress profile measured 49.8% of unloaded serial Wasm throughput before
and after a 30-second Rust run. It passed 95 affinity audits. Launch took
13.93 s and preparation took 22.53 s. Speed averaged 99.75%, with 29 changed
canvas samples and 36 ms of uncovered audio. This short test ended before
the interruption above. Two attempts at a 65% target measured 56.9/57.9%
and 59.1/62.4%. Both missed the five-point tolerance and were excluded.
None of these simulations establishes a minimum consumer device.

**Extended playback on `-18`.** On the `75fead449` portal and player
image, a 15-minute default Rust run restored the same slot without
the transition probes. All 30 windows showed guest progress, expected
simulated controller input, changing canvas samples and active audio.
Emulation speed averaged 99.93%. The canvas changed in 896 of 900
one-second samples. Scheduled audio had 500 ms uncovered and nine
restarts. The third window ran at 98.15% and accounted for 447 ms
uncovered, including one 230 ms gap. The activity checks can pass
while sound is interrupted.

Renderer process RSS measured 2,020 MiB at the first 30-second sample,
peaked at 2,251 MiB and ended at 2,193 MiB. GPU process RSS measured
402, 574 and 521 MiB respectively. The Wasm allocator high-water mark
stayed at 877 MiB. The browser was restricted to four cores. Short
test-harness checks ran separately on another core. This single-title
test provides no comparison of compiler costs or evidence of physical
audio, display timing or long-term memory reclamation.

**Previous package.** A 15-minute, four-core playback check on `-17`
averaged 99.90% emulation speed. All 30 windows recorded expected guest
input. The canvas changed in 897 of 900 once-per-second samples. Scheduled
audio had 654 ms uncovered and 14 restarts. The third window fell to
97.30% with one 304 ms gap. Renderer RSS ranged up to 2,277 MiB, and GPU
process RSS grew from 408 to 664 MiB. The Wasm heap ceiling stayed fixed.
A separate 30-second, two-core contention trial measured 62.9% then
61.6% of unloaded serial throughput, 99.76% speed and 12 ms uncovered
audio. These are workload observations on one host. The long run
overlapped work on separate cores, so it cannot isolate a compiler cost.
The five decoded core members matched `-18` byte for byte, but the
frontend and archive changed. Repeat extended testing on the final image.

## Recipe measurements

These observations explain selected recipes, not performance guarantees. They
used the named hosts/fixtures and warm, uncontrolled OS caches; they are not
cold-storage, WAN or gameplay benchmarks.

### DVD CHD

The `chd-dvd-canonical/v2` selection used four candidates on two DAT-matched PS2
DVD-5/DVD-9 inputs (4.5/5.3 GB) on macOS ARM64 and byte-identical Linux ARM64
outputs. Candidates were within 2% of the smallest artifact. Zstd/16-KiB hunks
roughly halved random-read p95 and doubled sequential throughput to about
480–510 decimal MB/s compared with the earlier zlib recipe, at about twice the
encode CPU. Native x64 recipe-comparison and disk-cold benchmarks remain open.
The original 600-second budget projected encode failures beyond about 5.5–5.8 GB
on the measured macOS host; the current 1,200-second budgets still do not promise
completion for every disc or slower machine.

### PS1 CD

Four independently DAT-matched original sets (three data-only and one 14-track
mixed data/audio set) passed all 16 candidate comparisons. Each candidate had a
fresh whole-member verification and three read trials. Totals below are decimal
bytes and summed encode wall time, excluding verification and hashing:

| Codecs | Hunk bytes | Artifact bytes | Encode seconds |
| --- | ---: | ---: | ---: |
| `cdzs` | 19,584 | 1,523,191,217 | 434.3 |
| `cdzs,cdfl` | 19,584 | 1,426,680,819 | 487.6 |
| MAME default `cdlz,cdzl,cdfl` | 19,584 | 1,407,361,166 | 214.8 |
| **`cdzs,cdfl`** | **39,168** | **1,414,168,186** | **359.5** |

The selected recipe costs about 0.5% more bytes than MAME's default but reads the
three data discs at 432–455 MB/s instead of 45–55 MB/s. The mixed-disc median is
303 MB/s; FLAC saves about 97 MB there versus `cdzs` alone. Selected-recipe random
4 KiB p95 was 0.16–0.23 ms. Trials used 1,000 warmup and 10,000 measured random reads,
with independent oracle comparisons outside timing; OS cache state was warm and
uncontrolled. These are fixture/host measurements, not cold-storage or gameplay
benchmarks. The original qualification probe remains available for other layouts.

### PSP UMD

Five game ISOs saved 13.19–54.47%, 34.14% in aggregate. Comparing the smallest
and largest with 2-KiB hunks retained the existing 16-KiB zstd recipe: artifacts
were 5.74%/7.80% smaller and median sequential reads were 562/895 versus 350/446
decimal MB/s. Native 4-KiB random p95 was 0.0314–0.0377 versus 0.0142–0.0160 ms,
within the predeclared 1-ms criterion. Each candidate had three trials, 1,000
warmup and 10,000 measured random reads; no HTTP or gameplay was measured.

## PS1 storage and read load

The earlier 30-minute five-disc TestServer/direct load covered all 80 BIN members
at 994.54 MiB/s with authentication/library doubles. A later single-process local
Kestrel HTTPS before/after experiment used real Basic credentials, PostgreSQL
library/catalog queries and a seeded projection. FIFO delivered 957.06/955.72
MiB/s with four/six bulk readers; all 2,400 loaded interactive arrivals completed
without 503s, deadlines or misses. Completion p95 was 1.29–2.35 seconds and maximum
3.762 seconds, compared with 105.243 seconds of repeated capacity backoff before
FIFO. Conditional medians rose from 26.2–32.5 to 160.3–376.7 ms as more arrivals
waited and completed. Loopback staging was not sampled.

The subsequent full-host run used separate worker/admin/consumer hosts, normal
DAT/import/publication, actual OpenIddict authorization and Library lookup, with
no authentication/library doubles or seeded projections. It verified 24 installs,
2,880 interactive ranges and 36,041 bulk bodies with four/six bulk readers,
fast installers and a 4-MiB/s client. Worst range completion was 1.702 seconds
without refusals or retries; cancellation/recovery and terminal native cleanup
passed. The production installer ran in the Flutter test engine. Conversion
preceded timed downloads. Native desktop/UI, OS secure-store persistence/login
restoration, packaged ingress, mounts, WAN and gameplay are outside this run.

The earlier 1,801.5-second three-disc MODE2 direct/in-process test established
metadata-only reads and native cleanup at the four-active/two-idle, 64-MiB cache
defaults with auth/library doubles; it did not establish mixed-track network
performance. Keep these scopes distinct from the later tests.

For RVZ, the 1,809-second default load passed all 24 contexts with three explicit
admission deferrals; the longest original-range no-progress gap was 570 seconds.
Continuous progress and starvation freedom remain unqualified. FIFO grants the
oldest waiter but does not preempt a slow active whole-file transfer.

## Console runtime and controller scope

These are recorded source-client hardware passes. Packaged-client support
requires its own [release gate](../maintainers/release-readiness.md#candidate-and-publication-gates).

| Runtime or surface | Recorded hardware pass | Limits |
| --- | --- | --- |
| DuckStation and RetroArch singleton | One USB 8BitDo Pro 2 on macOS. Port-one gameplay, menu, save/load, slot selection, and screenshots passed on 2026-07-11. Later RetroArch checks covered N64 face positions and paired sticks, and Genesis Plus GX six-button controls and analog D-pad. DuckStation verified a reassigned shoulder and trigger. | Pinned runtime and controller policy envelopes only. Connecting another pad after launch changes device behavior inside the emulator. See [adapter research](../../clients/romd_console/docs/research/runtime-controller-policies/README.md). |
| Dolphin 2606 GameCube | Managed macOS build with one mapped 8BitDo Pro 2. Gameplay controls, persistence across ROMD restart, native saves, both gameplay and settings return-to-ROMD paths, settings persistence, and two-profile save isolation passed on 2026-07-15. | No packaged Ottercade, Wii, multi-pad port, physical GameCube adapter, Windows, or Linux acceptance. See [runtime notes](../../clients/romd_console/docs/emulator-runtime-pattern.md#dolphin-gamecube). |
| Console session assignment | Local profile selection and Players navigation accepted on hardware at 1280×720 and enlarged text on 2026-07-12. | Console session assignment does not establish emulator port order. |

For a new controller support claim, cover the claimed device and transport,
reconnect, exact and fallback identity, identical and mixed devices, launch and
return, shortcut ownership, and save isolation. The controller qualification
matrix should exercise 8BitDo Pro 2 in D-input and X-input modes, an Xbox-style
controller, DualSense over USB and Bluetooth, two identical devices, mixed
families, and the fallback path. Record provider, GUID, serial availability,
connection order, reconnect behavior, ROMD assignment, and emulator behavior.
A physical mismatch blocks forced mapping for that adapter policy.

## Network client scope

| Client/profile | Recorded evidence and operational limit |
| --- | --- |
| Registered rclone/macOS FSKit | rclone 1.75.1, macOS 26.6.2, macFUSE 5.4.0: loopback HTTPS protocol with a synthetic 64-MiB file, real GameCube/Wii original/RVZ hashes, ranges, EOF and remounts. Use the checksum-aware exported WebDAV profile; the older `vendor = other` profile returned stale same-size replacements. Same-mount FSKit refresh remains unqualified: remount after a same-size/time replacement. |
| FSKit efficiency/isolation | A cold Dolphin trace transferred about 4.8× requested bytes; full hashing about 2.1×. `/Volumes` did not isolate other users; a private home-directory parent blocked the tested user. Real second-account isolation, Spotlight, location stability, long soak and WAN remain unqualified. |
| Native macOS WebDAV | EOF-crossing reads returned zero padding despite correct HTTP ranges. Unsupported for release 1; see [known issues](../development/known-issues.md#native-macos-webdav-eof-crossing-reads-can-return-padded-bytes). |
| Native SMB / development NFS | Samba 4.22/SMB 3.1.1 showed reads/startup but no ROMD auth integration; restart required remount after EIO. Development NFS exposed data to other local users. Neither is a supported substitute. |
| Steam Deck / Windows | Stock rclone with EmuDeck ES-DE/RetroArch and Windows WinFsp remain unqualified. No ES-DE layout is registered. |
| Parked ROMD Mount helper | Experimental bearer-based tooling, with scoped token/cache/lifecycle probes only; not supported-client qualification. See [its README](../../clients/romd_mount/README.md) for retained behavior and gaps. |

The parked helper has no signed/notarized distribution acceptance. Unidentified-
mount and FSKit recovery, legacy cache/startup reconciliation, long-soak/peak-disk
behavior, other OS stores, reboot/adverse recovery and production local-user
isolation remain outside its recorded probes.

For VFS protocol, admission bounds and measurement procedure, use
[VFS architecture](vfs.md). New qualification must name component versions,
cache state, credentials, network and workload rather than inheriting these results.
