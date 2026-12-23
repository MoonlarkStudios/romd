# GameCube Preview candidate

This checklist supplements [release readiness](release-readiness.md).
Scope is GameCube browser playback through the isolated ROMD player,
including authorized original and verified stored disc images. Keep the
same library, account, player, delivery and save boundaries. Exclude Wii,
private training inputs, experimental compiler controls, new database
formats and automatic telemetry. A tester needs no compiler settings.
The 3× native CPU research target is separate from release acceptance.

## Current decision

[ROMD #281](https://github.com/MoonlarkStudios/romd/pull/281) integrated
GameCube Preview. [Dolphin Web #7](https://github.com/MoonlarkStudios/dolphin-web/pull/7)
merged at `8b2df99`, including the assembly worker from
[#6](https://github.com/MoonlarkStudios/dolphin-web/pull/6). The merged
tree matches `af29335`, the source of the pinned player. Keep the exact
source commit in the pin. Merging that history neither updates installed
clients nor resolves the guest exception issue below.

[ROMD v0.3.0-rc.4](https://github.com/MoonlarkStudios/romd/releases/tag/v0.3.0-rc.4)
at `d13819816` is the packaged reference. It includes My Games
and Dolphin Web `af29335`. The [player pin](../../web/tools/emulatorjs/pin.json)
binds the compiled package, manifest and source for `4.2.3-20`.
Keep this pin for comparisons. Changing any of these inputs requires
a fresh release qualification. Hold wider GameCube compatibility claims
until the playback and independent client checks below pass.

**Hold the next candidate.** An interpreter comparison found incorrect
guest exception timing on privileged register accesses. Both the
original compiler and Rust rewrites can inherit the error. Turning
off Rust does not fix it. Keep `-20` and `-21` only as controls.
The [corrected private build](../architecture/media-status.md#privileged-register-access-and-private-player-comparison)
uses Dolphin Web `a3d069d` (`4.2.3-22`) with ROMD `c9e5ac72a` on a separate
qualification branch. The public acquisition path remains pinned to
`-20`. Require reviewed corresponding source, immutable release inputs
and a complete rehearsal of the corrected package before promotion.

The [next private build](../architecture/media-status.md#private-preparation-comparison)
uses Dolphin Web `a65f530` (`4.2.3-23`) and ROMD `99e34a7e7`. Retain
the faster Rust preparation for further qualification. On four cores,
mean first-restore preparation fell from 8.09 to 7.01 seconds. The
two-core stress profile still failed playback quality with either
compiler. The public pin remains unchanged. Do not transfer the
earlier player's endurance results to this build.

The [private assembly comparison](../architecture/media-status.md#private-assembly-comparison)
tests `4.2.3-24` (`d1e5909`) with ROMD `ed1fe23df`. Preserve the
assembler change for qualification. The two-core simulation still
lost about seven seconds of scheduled audio in 45 seconds. For
the merged portal use the separate `27f7bdb46` qualification pin.
It adds only that private pin to ROMD `02e8744b2`. Keep the public
acquisition path unchanged until the distribution gates pass.

Follow the [integration sequence](#integration-sequence) before
qualifying another player or changing the pin.

**Upgrade risk.** A returning browser could load the old
player document after a runtime upgrade. Both compiler settings then
requested missing scripts. ROMD `581534cf8` binds the frame to the
installed document and passed the [local upgrade and rollback checks](../architecture/media-status.md#rebuilding-and-upgrading-the-rc4-player).
The published images lack this fix. Require the actual deployment to
pass the upgrade checks with an existing browser profile. The local
successor bounds stalled metadata and retries on the same page.
Investigate the intermittent slot menu delays and the original handoff
timeout separately. The injected stall does not identify their cause.

The local build at `da9989978` cancels related title requests
when one fails. The [packaged portal and playback checks](../architecture/media-status.md#launch-recovery-and-playback-on-the-rebuilt-candidate)
confirmed both retry paths with the same test save. Both compilers
still showed a transition interruption. The corrected player also
showed it in both launch orders. Keep the default Rust setting and
measure early audio separately from transitions after preparation.

The private `4.2.3-21` comparison changes how Rust compacts rewritten
code during preparation. It preserves the policy, direct compiler and
output in both replay sequences. See the [Resume measurements](../architecture/media-status.md#rust-worker-comparison).
The corrected `-22` player includes that worker change. Retain the
`-21` branch only to reproduce the original comparison.

**Previous controls.** The corrected package passed the repeated
restore checks in the local player image built from ROMD `26a9ff1c5`.
The consumer portal at
`132c96844` also checks WebGL 2 allocation before granting a disc.
The new browser simulation is in the separate Dolphin harness at
`61016eb`. The player image and package stayed fixed.

Both compiler settings show a transition stall and
scheduled audio interruptions. The [first Resume comparison](../architecture/media-status.md#first-resume-on-the-final-local-image)
on the final local image found long synchronous Rust rewrite bursts.
Giving the browser time between fragments improved audio coverage
but worsened the longest fresh picture gap on two constrained cores.
Keep the existing runtime pin. Prioritize the remaining interruptions
and independent client testing ahead of additional compiler passes.

ROMD `fa035583f` pinned `4.2.3-19` at `1d4758f`. This control omits 41 unused
assets and defers allocation of renderer diagnostics. Across retained
files only `replay.js` and `sources.json` changed. The linked CPU, Rust
workers and save format match the preceding control. Keep the early
restore policy unchanged. The warmup comparison is a diagnostic only.

Earlier local checks used ROMD `8c4cf3cdf` and
`75fead449` with Dolphin Web `3387cd0bc5db728a548a2b7f0a531a75ffd956e0`.
Their respective pins retain both digests for `4.2.3-18`.
The original qualification harness was at
`9f9a9b8`. The transition investigation starts at `cdd8fa6`. Both
harnesses run separately from the packaged runtime.
See the [browser results](../architecture/media-status.md#gamecube-browser-preview)
for tested configurations and unresolved interruptions.

Use the [package procedure](../../web/docs/development.md#gamecube-player-package)
for local rehearsals. Keep public player and source archives together on
the matching Dolphin Web release. Before merging, require a clean hosted
build that downloads both artifacts, verifies their digests and checks
the source archive's embedded pin against the player. A local archive
alone cannot establish availability to recipients.

Keep local build exports under a private directory. When extracting
a Git archive inside it, apply a normal checkout mask such as `022`
to that extraction only. An inherited `077` mask left both portal
favicons readable only by root after packaging. Check that the
non-root application users can read **all** files in `/app/wwwroot`.

## Preview release notes

GameCube appears in ordinary browser playback on compatible desktops.
Use **Play Now**, the in-player slots, **Resume** and **Save & quit**.
Memory cards and Wii playback remain unavailable. Keep the same account,
profile and player origin for local saves. Read the
[client requirements and diagnostic instructions](../features/playback-compatibility.md#trying-gamecube-preview)
before testing. Save and verify a disposable slot before using an
important save with a different runtime.

The default enables selective Rust compilation and retains the original
compiler and interpreter. The [operator controls](../self-hosting/configuration.md)
can disable the optimizing compiler or remove GameCube while preserving
the other systems. Recreate the player with the desired setting and
recheck a previous save. An emergency override disqualifies a rehearsal
of the default package.

## Integration sequence

1. **Correctness and integration.** Start from the corrected private
   player line through `-24`. Reconcile the portal changes with current
   ROMD main, including library paging, account-scoped title requests
   and player cache recovery. Repeat the exception tests in both
   floating-point modes and confirm that old translations are refused.
   Keep the independent GameCube and Rust administrator controls.
2. **First Resume and transitions.** Compare Rust and C++ in both
   orders at the same checkpoints. Separate the first 45 seconds from
   steady play. Inspect time to the first fresh picture, the longest
   picture hold, field tails, audio gaps and memory growth together.
   Repeat on the reference profile, under contention and on independent
   devices. Keep worker scheduling experiments out of the release
   while faster preparation still trades off against continuity.
3. **Freeze and verify the package.** Resolve the source and icon review,
   build twice in independent directories and verify all files, workers
   and source pins. Reproduce the archive on an independent machine.
   Repeat the six-title save, fallback, recovery and endurance checks
   on that build. Verify the NES control, upgrade with a returning
   browser and rollback.
   Require separate approval before publishing the player and source.
4. **Rehearse ROMD.** Pin the approved immutable artifacts together.
   Verify the image inventory and run the [release gates](release-readiness.md),
   including hosted checks, advisory review, HTTPS deployment rehearsal,
   supported upgrade, backup and recovery. Recheck the local-only
   diagnostic export. Publication and deployment need explicit approval.

Track the five-scene 3× CPU target separately. An optimization earns
release consideration only after interpreter checks, matched gameplay
and a packaged player comparison. Keep checkpoint-trained dispatch
recipes, comparison counters and private captures out of the player.

## Reproduction and triage

- Start from the [exact source and archive procedure](../../web/docs/development.md#gamecube-player-package).
  Keep the application pin and the qualification harness revision separate.
  The updated Dolphin dispatch fixture at `4e57d5a` exercises two additional
  alignment faults after the interpreter fix. The earlier fixture at the
  `-18` pin lacks that flag. Compare all compiler and runtime inputs
  before carrying a test result across commits.
- Run the linked differential checks in both floating-point modes.
  Require the production build graph to exclude the timing and comparison
  targets. After verifying the release package, stage the standalone
  upstream pair and guest profiling fixture for `npm run check:upgrade`
  as documented in Dolphin Web `release/README.md` at `325ef2f`. Keep
  both out of the image. Check actual startup and gzip loading for every pin.
- Record the exact image revision and archive hash. Use the Dolphin
  checkout's `test/romd/README.md` for browser controls, execution markers,
  saves and paired playback. Use a fresh fixture account and profile.
  Do not accept an average speed alone when a window contains audio gaps,
  repeated images or a guest slowdown. Preserve the evidence privately.
- Run the ordinary deployment rehearsal separately. The package verifier
  requires the complete core list, the default compiler configuration,
  same-origin responses and matching asset digests. It complements the
  licensed local gameplay checks. It does not require a commercial disc
  and cannot exercise the emulation loop by itself.

## Acceptance checklist

A checked integration item only covers the named evidence. Record exact
inputs, test counts, failures and recovery in private maintainer storage.
Recheck affected items when inputs change.

- [x] Integrate main through `d13819816` in a separate candidate checkout.
      Preserve the original lab selection and development worktrees.
- [x] Compare independently linked packages, including the manifest,
      provenance and notices. Verify the upstream JS and Wasm pins.
- [x] Restore the private source kit locally and reproduce the previous
      player. Tools at Dolphin Web `b5f507d` reconstructed 45 Git repositories
      and 62 crate archives for `3387cd0`. A fresh Cargo home, cached npm
      inputs and the provisioned SDK on the same Linux host reproduced the
      archive, manifest and 208 files. The linked suite passed 51 checks.
- [x] Repeat that process for `1d4758f` in an empty destination on the
      same host. Verify both digests and 167 listed files. Require
      53 linked checks in each build. At `7da3c13`, test-only changes
      since the pin, the compiler and upgrade checks passed, including
      88 Rust tests and 254 matching dispatch replays in each of nine
      configurations. Retain both archives for upgrade checks.
- [x] Rebuild `af29335` from the private source kit in a fresh directory
      with a new Cargo home. Both links passed 54 checks. Compare both
      archives and all 167 assets byte for byte. The same-host SDK and
      npm cache limitations apply. Compiler and upgrade checks passed
      on this revision, including 518 ordinary tests, 88 Rust tests
      and 254 matching replays in each of nine dispatch configurations.
- [x] Reconstruct `a3d069d` from its private kit. Both links passed 54
      checks and produced the same `-22` archive, 167 assets and external
      symbol map. This used an empty Cargo home, a cached SDK and npm
      inputs on the same Linux host. Check privilege, prior writes,
      exact fault position and cycle charges under both flag settings.
      The reconstructed source passed the upgrade suite with 542 ordinary
      tests, 54 linked checks, seven upgrade and pacing checks and 254
      matching dispatch replays in each of nine configurations.
- [x] Use Dolphin Web `995402e` to prepare two byte-identical private
      source drafts. Verify 5,759 checksums, 5,599 original source files
      against 45 freshly restored Git revisions, 83 notice files and
      the complete independently linked player. Retain the source draft
      and its review list outside Git.
- [x] Run Dolphin Web `9294d0a` with `--notice-inputs`. The third
      private draft matched both earlier archives byte for byte.
      All 48 notice inputs absent from the source subset matched their
      complete files and selected contents, including five npm archives.
      All 20 inline SVGs matched the staged player. Fifteen have exact
      path references. Keep the cache manager's translated geometry
      and the four unmatched icons in manual review. The 22 source
      tooling tests passed. This evidence covers bytes and provenance
      inputs only. Redistribution approval remains open.
- [x] On `c9e5ac72a`, check all six titles in both compiler settings,
      same-tab switching, rollback, 48 slot restores across two images,
      Rust execution markers, simulated worker failure, both operator
      controls, WebGL 2 refusal and local diagnostics.
- [x] Compare `-20` Rust, `-22` Rust and `-22` C++ in both orders on
      the same slot with calibrated four-core playback. Keep the
      [audio interruption](../architecture/media-status.md#privileged-register-access-and-private-player-comparison)
      open despite passing gameplay assertions.
- [x] Trace the complete fresh-picture hold after the steering change.
      Confirm the lazy compilation burst with both compilers. Retain
      the warmup trial as a diagnostic given the early sound losses.
- [x] With Dolphin harness `7b7a417`, compare delayed warmup in 12
      calibrated Rust visits on one checkpoint. Measure from the
      applied restore on four cores and under two-core contention.
      Separate the later steering change and retain the ordinary stop.
      The two-core simulation lost over 11 seconds of scheduled sound
      coverage during the first 45 seconds in both settings.
- [x] Reconstruct `a65f530` from 45 pinned repositories on the same
      Linux host. Verify identical player archives, external symbol maps,
      manifests and 167 assets. Pass the upgrade suite in the reconstructed
      checkout and compare two private source drafts against the rebuilt
      player. Keep the five icon references in manual review.
- [x] Rebuild the private `-23` player with the production Dockerfile.
      Verify the local HTTPS player, execution markers, worker failure,
      administrator C++ setting, synthetic NES launch, same-tab title
      switching, save and rollback. Compare first Resume against `-22`
      in both orders on four cores and two contended cores. Repeat
      against the same candidate with Rust off under contention.
- [x] Compare `-24` against `-23` in both launch orders on reference
      and stress profiles. Repeat the stress comparison against `-24`
      with Rust off. Check emitted bytes, execution markers, worker
      loss, 12 restores and cross-version save recovery independently.
- [x] Merge ROMD main through `fc7c5ab33`. Keep the entry document
      uncached and preserve conditional responses and isolation. Test
      fresh grants on cold and cached launches, Clear cache and Resume
      on the merged portal. Bound optional storage waits independently
      of media transfer, verification and the lifetime of a grant.
- [x] Reconstruct `-24` from the source kit. Compare the complete
      archive, assets, link map, and two private source drafts. Use
      `28ad321` for translated icon verification. Compare the internal
      and external player pins with ROMD's local source verifier.
      Keep the draft's 60-file review list and all five open icon
      references for human review before distribution.
- [x] Run the [merged player](../architecture/media-status.md#merged-portal-and-private-player)
      at `27f7bdb46` on all six GameCube fixtures with Rust on and off,
      test the separate platform switch and repeat the NES check in
      both settings. Check the diagnostic download and detachment for
      each GameCube launch. Require the supported upgrade procedure
      when the rebuilt decoder cannot serve retained RVZ media.
- [x] Compare [worker placement](../architecture/media-status.md#rewriting-in-the-assembly-worker)
      in both orders on each calibrated profile. Verify every moved
      group's output against the page compiler in a separate visit.
      Keep the change experimental. The second stress pair had longer
      picture and audio interruptions despite faster preparation.
- [ ] Requalify the selected package on independent titles and clients.
      The [preparation comparison](../architecture/media-status.md#private-preparation-comparison)
      improved both orders, but still left over nine seconds of
      scheduled audio uncovered under contention. Check the transition
      and endurance on that exact package before promotion.
- [ ] Address constrained startup before making low-end compatibility
      claims. Repeat on independent checkpoints and physical clients.
      Keep diagnostic interventions out of release acceptance.
- [x] Compare the default Rust setting and the administrator's C++
      fallback in both orders during the [first restore under contention](../architecture/media-status.md#privileged-register-access-and-private-player-comparison).
      Both lost scheduled sound coverage. Rust averaged 7.53 seconds
      more preparation time and 5.27 seconds more uncovered audio in
      the first 45 seconds. Prioritize this difference over adding
      more direct translations to the candidate.
- [x] With Dolphin harness `0061592`, pass 543 unit tests, the NES
      control with GameCube on and off and six fresh launches of the
      affected GameCube title after all builds ended. The one earlier
      startup failure has no confirmed cause. Keep it in the issue log
      and use the new failure stages if it recurs on the deployment.
- [x] Compare both compilers in the two-core 50% simulation. Complete
      15 minutes of calibrated four-core gameplay on the corrected Rust
      player and check input, guest speed, sound scheduling and memory.
- [x] Run a separate continuous hour of corrected Rust gameplay. All
      120 windows passed. The scheduled audio loss was concentrated in
      the first 15 minutes. Renderer RSS stayed near 2.2 GiB afterward.
- [ ] Investigate GPU-process RSS growth from 418 to 747 MiB over the
      hour. Repeat launches and verify cleanup with the final images.
- [ ] Review the complete corresponding source, author metadata, notices,
      build instructions and redistribution of all assets and dependencies.
      Include the inline SVGs in the pinned EmulatorJS frontend.
      Rebuild the reviewed material on an independent recipient machine.
      The `-20` source archive is already public. Keep any successor
      private until the review and release authorization are complete.
- [x] Rebuild the published `-20` archive from public sources in a new
      environment on the same host. Verify all 167 files, both archives,
      notice hashes, inline SVGs, embedded settings and WC24 data.
- [x] Exercise the `-18`, `-19` and `-20` archives in local player images.
      Verify the exact asset set, compiler interfaces and inventory. Reject missing,
      stale or altered inputs and verify the served files in a browser.
- [x] Verify the hosted package at `d13819816`. The deployment browser
      checks GameCube configuration, isolation, MIME types and manifest
      bytes in a separate document. Its playable fixture is synthetic NES.
      No lab selector, private profile or test probe may ship.
- [x] Distinguish admission policy, rewriting and direct translation on
      `-18`, `-19` and `-20`.
      Require linked interpreter comparisons in both floating-point modes,
      precise exceptions, budget and invalidation tests, and observed
      execution on eligible gameplay. An installed worker is insufficient.
      Verify automatic C++ fallback and preserved interpreter behavior.
- [x] Demonstrate successful loads across earlier builds through `-19`
      and in both compiler directions. Keep the intermittent failures
      on `-19` as negative controls.
- [x] Reproduce the obsolete timer removing the newer file with a
      deterministic synthetic clock. Verify twelve consecutive loads
      and final cleanup with the new staged GameManager.
- [x] Recheck the corrected image, runtime controls, actual execution,
      old slots, Resume, Save & Quit and repeated loads on both
      compilers. Reject early file removal, an unconfirmed epoch, an
      audible listener during acknowledgement or failed save recovery.
- [x] Check startup controls, Preview messaging, a missing adapter and
      WebGL 2 allocation failure before large transfers. Check the
      other 23 core declarations and launch the synthetic NES title
      with GameCube enabled and disabled.
- [x] Use the corrected player for cross-compiler restores on six titles,
      same-tab game switching and 96 repeated loads on the affected title.
- [x] Compare two-minute Rust and C++ sessions in both launch orders
      on four cores and in the calibrated two-core stress profile.
      Trace fresh pictures separately. Sample a continuous hour at
      15, 30 and 60 minutes on the default compiler.
- [x] Recover six retained RVZ proofs on the local source hosts and repeat
      same-tab switching. Run 15 minutes on the default packaged `-18`
      player. The third-window interruption remains open.
- [x] Trace lazy compilation and test keeping the scratch worker active
      on Resume. The second round used harness `98afe13`. Check early
      audio from acknowledgement on four cores and two constrained
      cores with `1d4758f`. Keep this probe outside the release.
- [x] On the final local player image, verify retained representations
      after restarting the development hosts and restore a new test
      slot 12 times on each compiler. Compare translation pacing in both
      orders and separate Rust rewrite scheduling from direct compilation
      using two checkpoints and a calibrated two-core stress case.
      The modified scheduling probes remain outside the release.
- [ ] Address first-restore starvation and measure subsequent transitions
      on additional checkpoints. Compare both launch orders with the
      same capture interval. Check that reduced transition stalls do
      not increase early audio gaps, resource pressure or save failures.
- [x] At `23ed1790e`, pass web lint, all 2,730 web tests and the build.
      Reproduce a delivery refusal on the local hosts. Require no disc
      transfer before verification, then a fresh manifest, same-page
      Resume with a pre-existing save and 12 slot loads on each compiler.
- [ ] Validate authorization, original and stored media, save scoping and
      runtime compatibility on the deployed origins with isolated accounts.
      Exercise [retained RVZ verification](../self-hosting/media-processing.md#rvz-decoder-re-verification)
      across a managed decoder change. Require a fresh manifest, a successful
      launch and restoration of a pre-upgrade save.
- [ ] Repeat on deployed origins with isolated fixtures for cold and
      warm launches, game changes, save slots, Resume, Save & Quit, upgrades,
      Rust off and back on, pause, background recovery and clean shutdown.
      Require restored gameplay and unchanged pre-existing slots.
- [ ] Compare the deployed candidate with C++ at identical checkpoints in
      both orders. Capture launch and preparation times, sustained speed,
      field tails through P99.9, fresh pictures, visible freezes, scheduled
      audio gaps, input response and memory growth. Include constrained
      profiles and 15, 30 and 60 minute sessions. Investigate new stalls,
      drift, crashes and save failures before accepting the build.
- [x] Check local diagnostic redaction and the user-initiated download.
- [x] Test the signed RC.4 player and the private worker trial. Confirm
      direct and rewritten execution separately, then interrupt the
      Rust worker download and require automatic recovery through C++.
- [x] Exercise the local document fix with 72 slot loads across runtime
      and compiler changes, followed by 24 on the signed reference.
      Verify the frame URL and document identity in the upgraded player.
- [x] [Separate menu waits from restore acknowledgement](../architecture/media-status.md#timing-a-numbered-slot-restore)
      on the local `307b6b9a8` image. The two compiler settings passed
      48 loads with browser defaults, 96 with paired motion preferences
      and 24 with the final harness. Keep the earlier long waits and
      handoff timeout open. Preserve per-stage timings on the next failure.
- [ ] Repeat through HTTPS with an upgraded consumer and player, a
      returning browser and a rollback. Require no stale asset requests,
      confirmed saves, successful slot loads and clean exit. Investigate
      any timeout even if a subsequent run succeeds.
- [x] At `e11eb88d3`, pass web lint, 2,756 web tests and the production
      web build. With Dolphin harness `ad3d4f2`, verify [same-page
      recovery](../architecture/media-status.md#recovering-from-a-stalled-playback-manifest)
      on the local source portal and the `307b6b9a8` player image with
      both compiler settings. Preserve the separate verification refusal.
- [ ] Repeat the withheld-manifest recovery and interrupted discovery
      with the exact candidate through HTTPS. Require bounded feedback,
      a fresh authorized request and the same saved position. Confirm
      the full disc transfer can exceed the metadata deadline.
- [x] At `0123bb9e1`, repeat the local retry and 24 numbered loads.
      Compare two-minute visits in both orders. Record the slowdown
      and scheduled audio losses even though the activity checks passed.
- [x] At `da9989978`, verify application-user access to both portals,
      matching managed media assemblies, worker tools, frontend inventories
      and the packaged player over local HTTPS. The test used a clean
      Git export, rootless Podman, development labels, local build caches
      and loopback in place of Docker DNS for the player.
- [x] With Dolphin harness `c0b74f5`, check both retry paths and
      diagnostic downloads on the packaged portal files and player
      with local source APIs. Confirm direct and rewritten execution,
      worker failure recovery, WebGL refusal and GameCube disablement
      separately with the same player and the development portal.
- [ ] Run the opt-in instructions on independent physical clients.
      Record physical gamepad, sound and display results separately from
      software measurements. Track untested devices explicitly.
- [x] Run local web, backend, contract and integration checks.
      The web and backend suites passed on `132c96844`. Host integration
      passed 2,450 tests with 31 skips. Local contract checks on
      `26a9ff1c5` and `c8b6773f8` excluded Docker context, ingress address changes
      and tunnel reachability. Keep these gates open for Docker.
- [x] Build the four Linux amd64 targets with rootless Podman from
      a clean Git export of `c8b6773f8` and the verified private archive.
      Check revision labels, frontend inventories, the compiled portal
      check, native worker files and the player package over loopback
      HTTPS. Local release, security, agent and web packaging checks
      passed on this commit. These images use the development version
      label and local build caches. Require the ordinary hosted build,
      scans and production upgrade rehearsal for release.
- [x] On `581534cf8`, pass agent, release, style, contract, public package
      and web checks. Local suites passed 15,686 backend, 2,450 host
      integration and 2,728 web tests. Account for the 31 integration
      skips and the Docker-only omissions above before sign-off.
- [x] At `da9989978`, pass local web lint, 2,758 web tests and the
      production build. Pass C# style, 15,686 deterministic backend
      tests, contracts, release and security tooling checks and the web
      publication group. Host integration passed 2,450 tests and
      skipped 31. Podman omitted Docker build context, ingress address
      replacement and tunnel reachability.
      Local policy tests cannot establish final image scan results.
- [x] On `af3ff22ea`, pass web lint, 2,759 web tests, the production
      build, agent checks, release and security tooling and the web
      publication group. Publication checks used the public `-20` pin.
- [x] On the merged source through `02e8744b2`, pass web lint,
      2,793 web tests, the production web build, release and security
      tooling. The 15,686 deterministic backend tests passed. The
      runner observed web and documentation changes during that run.
      The backend files matched `58c39579e` throughout. On clean
      `02e8744b2`, host integration passed 2,461 tests and skipped
      31. Contract checks passed with Podman omitting Docker context
      export, ingress address replacement and tunnel reachability.
      Repeat the release gates against the final committed candidate.
- [ ] Obtain hosted CI, advisories, release rehearsal, scans, upgrade,
      recovery and downloaded artifact checks for the successor.
      Recheck the hashes for all selected public inputs.
      At the merge baseline `fc7c5ab33`, [main CI](https://github.com/MoonlarkStudios/romd/actions/runs/51124734352)
      and the [source advisory workflow](https://github.com/MoonlarkStudios/romd/actions/runs/51124734295)
      passed. The [hosted Dolphin review](https://github.com/MoonlarkStudios/dolphin-web/actions/runs/50968762980)
      covered `af29335`. Both repositories reported disabled Dependabot
      alerts when queried. The private successor still needs its own
      hosted evidence.
- [x] Check the pinned nginx TLS listener, live replacement, broken key
      recovery, HTTP/2 and ingress logging locally. Verify all player assets
      over HTTPS with only the player address substituted for Docker DNS.
- [x] Verify the hosted gates on `v0.3.0-rc.4` and its source revision.
      Main CI includes the [packaged rehearsal](release-rehearsal.md),
      the supported `v0.1.0` upgrade and recovery using the old backup.
      That upgrade used a rehearsal build at the same commit.
- [x] Confirm the downloaded Linux amd64 package passed the hosted
      [deployment checks](packaged-release-qualification.md) for HTTPS,
      fresh installation, restart, backup, restore to clean volumes and
      both fault controls. This does not exercise a browser's GameCube saves.
- [x] Independently verify the downloaded bundle, inventory and anonymous
      provenance and SBOM attestations for the bundle and five images.
      Check the public Dolphin source against the pin and compare the
      public player archive with the independently rebuilt local copy.
- [ ] Review operator instructions, tester limitations and release notes.
      For any successor repeat the gates against its own immutable inputs.
      Obtain explicit authorization before publication or deployment.

## Baseline findings

The earlier [advisory failure](https://github.com/MoonlarkStudios/romd/actions/runs/50839005935)
covered Vite 7.3.7. An earlier [rehearsal](https://github.com/MoonlarkStudios/romd/actions/runs/50831482626)
and [main run](https://github.com/MoonlarkStudios/romd/actions/runs/49989466739)
failed the admin image policy for Ubuntu shadow packages.
The candidate refreshes those packages and updates Vite to 7.3.8
and parse5 to 8.1.1.

For `d13819816`, [CI](https://github.com/MoonlarkStudios/romd/actions/runs/50976577968)
passed all 18 jobs, including Compose recovery and both deployment drills.
[Source advisories](https://github.com/MoonlarkStudios/romd/actions/runs/50976577949)
and the [readiness rehearsal](https://github.com/MoonlarkStudios/romd/actions/runs/50976691794)
passed. The [release workflow](https://github.com/MoonlarkStudios/romd/actions/runs/50980863630)
passed the candidate rehearsal, public Dolphin source check, downloaded
bundle qualification, image scans and attestation checks. These results
apply only to the tagged inputs. They do not measure commercial GameCube
gameplay, audio quality or device compatibility.
