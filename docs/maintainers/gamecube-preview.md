# GameCube Preview candidate

This checklist supplements [release readiness](release-readiness.md).
Scope is GameCube browser playback through the isolated ROMD player,
including authorized original and verified stored disc images. Keep the
same library, account, player, delivery and save boundaries. Exclude Wii,
private training inputs, experimental compiler controls, new database
formats and automatic telemetry. A tester needs no compiler settings.
The 3× native CPU research target is separate from release acceptance.

## Current decision

**Hold for qualification.** The [player pin](../../web/tools/emulatorjs/pin.json)
selects `4.2.3-20` at Dolphin Web `af29335`. Earlier builds can lose
the temporary file for a queued load. This version cancels obsolete
cleanup timers before the next write. Only GameManager and the source
inventory changed from `-19`. The save format is unchanged. Keep
the five-second confirmation deadline and the failure retirement path.

The corrected package passed the repeated restore checks in the
local player image built from ROMD `26a9ff1c5`. The consumer portal at
`132c96844` also checks WebGL 2 allocation before granting a disc.
The new browser simulation is in the separate Dolphin harness at
`61016eb`. The player image and package stayed fixed. The complete
stack at a single release revision still needs a deployment rehearsal.

Keep the hold. Both compiler settings show a transition stall and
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

The first external build still needs an approved distribution channel
for the verified archive and corresponding source. A checkout without
the archive fails closed. Do not merge a pin that hosted builds cannot
acquire. Use the [private staging procedure](../../web/docs/development.md#gamecube-player-package)
for local rehearsals. When publication is authorized, pin the immutable
archive URL and rerun every affected build from a clean checkout.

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

1. Reconcile the GameCube branch with main and keep development selection
   isolated from production. Fix the actual advisory and rehearsal failures.
2. Build the regular Dolphin package twice from the same committed source
   in independent directories. Check source pins, workers and every file,
   then bind the archive and manifest to the image build and inventory.
3. Enable qualified compilation on compatible hosts and make fallback safe.
   Verify the normal portal and player against the packaged build, including
   controls with Rust and GameCube disabled independently.
4. Run the source and deployment gates below, record findings against
   immutable revisions and give testers a local-only diagnostic procedure.
   No candidate is approved for publication by this checklist.

## Reproduction and triage

- Start from the [exact source and archive procedure](../../web/docs/development.md#gamecube-player-package).
  Keep the application pin and the qualification harness revision separate.
  The updated Dolphin dispatch fixture at `4e57d5a` exercises two additional
  alignment faults after the interpreter fix. The earlier fixture at the
  `-18` pin lacks that flag. Compare all compiler and runtime inputs
  before carrying a test result across commits.
- Run the linked differential checks in both floating-point modes.
  Require the production build graph to exclude the timing and comparison
  targets. The separate guest profiling fixture is required by
  `npm run check:upgrade`. Build it after the release package. Keep it out
  of the image. Validate the gzip loader with actual startup for every pin.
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

- [x] Integrate main through `19c195899` in a separate candidate checkout.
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
- [ ] Review the complete corresponding source, author metadata, notices,
      build instructions and redistribution of all assets and dependencies.
      Include the inline SVGs in the pinned EmulatorJS frontend.
      Rebuild the reviewed material on an independent recipient machine.
      Keep the kit private until review is complete.
- [x] Exercise the `-18`, `-19` and `-20` archives in local player images.
      Verify the exact asset set, compiler interfaces and inventory. Reject missing,
      stale or altered inputs and verify the served files in a browser.
- [ ] Confirm the same checks on hosted CI and after deployment, restart
      and recovery. No lab selector, private profile or test probe may ship.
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
- [x] Check the pinned nginx TLS listener, live replacement, broken key
      recovery, HTTP/2 and ingress logging locally. Verify all player assets
      over HTTPS with only the player address substituted for Docker DNS.
- [ ] Repeat the full gates on the immutable release input. Require
      Docker-only coverage, source advisories, hosted CI and the
      [packaged rehearsal](release-rehearsal.md) on the candidate commit.
- [ ] Rehearse the [production deployment](../self-hosting/production-deployment.md)
      with HTTPS and isolated origins, fresh install, worker-first upgrade,
      restart, backup, restore, recovery and both fault controls. Verify the
      image inventory and required scans. Review operator instructions,
      tester limitations and release notes.
- [ ] Record independent review and explicitly authorize any publication.
      Public digests, signatures and upgrade acceptance remain subject to
      [packaged qualification](packaged-release-qualification.md).

## Baseline findings

The main [advisories job](https://github.com/MoonlarkStudios/romd/actions/runs/50839005935)
reported Vite 7.3.7 in the web lock. Require a patched lock and the full
registered advisory check. The [release rehearsal](https://github.com/MoonlarkStudios/romd/actions/runs/50831482626)
and [main CI](https://github.com/MoonlarkStudios/romd/actions/runs/49989466739)
failed at the admin image policy for the Ubuntu shadow packages.
The candidate refreshes these packages and updates Vite to 7.3.8 and
parse5 to 8.1.1. Require a fresh passing hosted run and source advisory
check including the Go reader built with Docker Buildx. Local Podman
builds and offline image scans supplement those gates. They cannot
establish Docker Compose ingress, an HTTPS upgrade or disaster recovery.
