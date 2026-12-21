# GameCube Preview candidate

This checklist supplements [release readiness](release-readiness.md).
Scope is GameCube browser playback through the isolated ROMD player,
including authorized original and verified stored disc images. Keep the
same library, account, player, delivery and save boundaries. Exclude Wii,
private training inputs, experimental compiler controls, new database
formats and automatic telemetry. A tester needs no compiler settings.
The 3× native CPU research target is separate from release acceptance.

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

## Acceptance checklist

A checked integration item only covers the named evidence. Record exact
inputs, test counts, failures and recovery in private maintainer storage.
Recheck affected items when inputs change.

- [x] Integrate main through `19c195899` in a separate candidate checkout.
      Preserve the original lab selection and development worktrees.
- [ ] Require clean pinned source and identical package bytes, including
      the manifest, provenance, source instructions and applicable notices.
      Resolve redistribution review for all frontend assets and libraries.
- [ ] Exercise the exact release artifact in the player image. Reject an
      absent, incomplete, stale or altered artifact in CI and deployment.
      No local override, private profile, test hook or lab selector may ship.
- [ ] Distinguish admission policy, Rust rewriting and direct translation.
      Require linked interpreter comparisons in both floating-point modes,
      precise exceptions, budget and invalidation tests, and observed
      execution on eligible gameplay. An installed worker is insufficient.
      Verify automatic C++ fallback and preserved interpreter behavior.
- [ ] Check administrator controls, Preview messaging and unsupported
      environments before large transfers. Preserve the existing core list,
      player origin, media checks, account scoping and save identity.
- [ ] Use isolated, verified fixtures for cold and warm launches, game
      changes, memory cards, save slots, Resume, Save & Quit, upgrades,
      Rust off and back on, pause, background recovery and clean shutdown.
      Require restored gameplay and unchanged pre-existing slots.
- [ ] Compare the actual candidate with C++ at identical checkpoints in
      both orders. Capture launch and preparation times, sustained speed,
      field tails through P99.9, fresh pictures, visible freezes, scheduled
      audio gaps, input response and memory growth. Include constrained
      profiles and 15, 30 and 60 minute sessions. Investigate new stalls,
      drift, crashes and save failures before accepting the build.
- [ ] Validate local export redaction and opt-in tester procedures.
      Record physical gamepad, sound and display results separately from
      software measurements. Track untested devices explicitly.
- [ ] Pass web, backend, contract, integration and non-GameCube regression
      checks. Pass source advisories, hosted CI and the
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
The integration branch already refreshes these packages. Require fresh
image evidence before closing that issue. Earlier local gameplay and
engineering benchmarks used other packages and cannot qualify this one.
