# GameCube Preview candidate

This checklist supplements [release readiness](release-readiness.md).
Scope is GameCube browser playback through the isolated ROMD player,
including authorized original and verified stored disc images. Keep the
same library, account, player, delivery and save boundaries. Exclude Wii,
private training inputs, experimental compiler controls, new database
formats and automatic telemetry. A tester needs no compiler settings.
The 3× native CPU research target is separate from release acceptance.

## Current decision

**Hold for qualification.** The integrated candidate includes
[My Games](https://github.com/MoonlarkStudios/romd/pull/274) and Dolphin Web
`af2933545ea57189f52d6a6280c9f9c3d1d09715`. The
[player pin](../../web/tools/emulatorjs/pin.json) identifies the player,
manifest and source digests for `4.2.3-20`. This version cancels the
previous restore’s cleanup timer before reusing the temporary file.
An older timer could otherwise remove a queued restore and end the
session. The saved slot format and compiler modules are unchanged.
Check WebGPU and WebGL 2 availability before issuing a disc grant.

See the [browser results](../architecture/media-status.md#gamecube-browser-preview)
for tested configurations and unresolved interruptions.

Use the [package procedure](../../web/docs/development.md#gamecube-player-package)
for local rehearsals. Keep public player and source archives together on
the matching Dolphin Web release. Before merging, require a clean hosted
build that downloads both artifacts, verifies their digests and checks
the source archive's embedded pin against the player. A local archive
alone cannot establish availability to recipients.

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
  package pin lacks that flag. Compare all compiler and runtime inputs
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
- [ ] Review the complete corresponding source, build instructions and
      redistribution of all frontend assets, ports and libraries. Rebuild
      from the material a recipient will receive.
- [x] Exercise the pinned archive in the player image locally. Verify the
      exact asset set, compiler interfaces and inventory. Reject missing,
      stale or altered inputs and verify the served files in a browser.
- [ ] Confirm the same checks on hosted CI and after deployment, restart
      and recovery. No lab selector, private profile or test probe may ship.
- [x] Distinguish admission policy, Rust rewriting and direct translation.
      Require linked interpreter comparisons in both floating-point modes,
      precise exceptions, budget and invalidation tests, and observed
      execution on eligible gameplay. An installed worker is insufficient.
      Verify automatic C++ fallback and preserved interpreter behavior.
- [x] Test save slots, Resume and Save & Quit in both compiler directions
      and recovery from the two preceding local candidate revisions.
- [x] Check startup controls, Preview messaging and the missing adapter
      case before large transfers. Check the other 23 core declarations.
- [ ] Validate authorization, original and stored media, save scoping and
      runtime compatibility on the deployed origins with isolated accounts.
- [ ] Use isolated, verified fixtures for cold and warm launches, game
      changes, save slots, Resume, Save & Quit, upgrades,
      Rust off and back on, pause, background recovery and clean shutdown.
      Require restored gameplay and unchanged pre-existing slots.
- [ ] Compare the actual candidate with C++ at identical checkpoints in
      both orders. Capture launch and preparation times, sustained speed,
      field tails through P99.9, fresh pictures, visible freezes, scheduled
      audio gaps, input response and memory growth. Include constrained
      profiles and 15, 30 and 60 minute sessions. Investigate new stalls,
      drift, crashes and save failures before accepting the build.
- [x] Check local diagnostic redaction and the user-initiated download.
- [ ] Run the opt-in instructions on independent physical clients.
      Record physical gamepad, sound and display results separately from
      software measurements. Track untested devices explicitly.
- [x] Run local web, backend, contract and integration checks and smoke
      the existing synthetic NES title with both platform settings.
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
