#!/usr/bin/env python3
"""Render the operator-facing release page after the appropriate release gates."""
import argparse
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

from consumer_openapi import ASSET_NAME
from dolphin_source import source_pin
from preflight import stable_tag, valid_tag
from upgrade_baseline import read_baseline
from verify_release import attestations_name

ROOT = Path(__file__).resolve().parents[2]


def render(repository, tag, revision, source_name, *, qualified=False, promoted_from=None, upgrade_from=None):
    if (not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository)
            or not valid_tag(tag) or not re.fullmatch('[0-9a-f]{40}', revision)
            or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,199}', source_name)):
        raise ValueError('Invalid release page identity')
    if promoted_from is not None and (not valid_tag(promoted_from) or not promoted_from.startswith(tag + '-rc.')):
        raise ValueError('Invalid promotion source')
    if upgrade_from is not None and (not stable_tag(upgrade_from) or upgrade_from == tag):
        raise ValueError('Invalid stable upgrade baseline')
    project = 'https://github.com/' + repository
    download = project + '/releases/download/' + tag + '/'
    docs = project + '/blob/' + tag + '/docs/'
    bundle = f'romd-{tag}-deployment.tar.gz'
    attestations = attestations_name(tag)
    player_source, _, player_digest = source_pin()
    # Releases stay drafts until qualified, so only maintainers see the unqualified page.
    status = ('**Qualified prerelease · Linux amd64 · Docker Compose**' if qualified
              else '**Draft · qualification in progress**')
    qualification = (
        'This exact release passed packaged installation, authenticated browser playback, restart, '
        'backup/restore with preserved library identity and content, both injected-failure controls, '
        'image security policy and provenance verification. Its assets are immutable. '
        'Stable promotion remains a separate maintainer checkpoint.'
        if qualified else
        'Qualification is still in progress. This draft has not passed all release gates and '
        'is published only after it does.')
    promotion = (f'\n\nPromoted without rebuilding from [{promoted_from}]({project}/releases/tag/{promoted_from}): '
                 'the same image digests and deployment files, with only the release tag changed. '
                 f'Image labels keep the candidate version that built them.' if promoted_from else '')
    installation = (
        f'Fresh installations and in-place upgrades from [{upgrade_from}]({project}/releases/tag/{upgrade_from}) '
        f'are supported. Back up the running server and follow the '
        f'[upgrade procedure]({docs}self-hosting/production-deployment.md#upgrade). '
        'For other starting versions, use a fresh installation and keep the earlier installation and its backups.'
        if qualified and upgrade_from else
        'Use a fresh installation. Keep earlier installations and backups for recovery.'
    )
    return f"""ROMD is a self-hosted home for your personal game library.

{status}

## Download and install

**[Download the deployment bundle]({download}{bundle})** · [SHA-256 checksum]({download}{bundle}.sha256)

1. Download the bundle and its checksum, then verify and extract it: `sha256sum --check {bundle}.sha256 && tar -xzf {bundle}` creates `romd-{tag}/`.
2. In that directory, follow the [quick start]({docs}self-hosting/production-deployment.md#quick-start): put your server's host name and the first administrator in `.env` and start the stack. ROMD generates its own secrets and HTTPS certificate. The bundle also includes the Compose configuration, pinned image references and operational tools.
3. [Create your first library]({docs}features/first-library.md), import your games and open the consumer portal.

## What you can do

- Import and verify games against DAT catalogs.
- Curate metadata and artwork, organize collections and share household libraries.
- Browse and download your games, with isolated browser playback for supported systems.
- Find recently played games in **My Games** and confirm **Save & quit** saved your progress in this browser.

### GameCube Preview

Compatible desktop browsers can play single-disc GameCube games from the library. The player enables selective Rust compilation by default and retains C++ and interpreter fallback. Hardware WebGPU, WebAssembly JSPI and cross-origin isolation are required. Compatibility and performance vary by game and device.

Use the player's save slots, **Resume** and **Save & quit**. In-game memory cards are unavailable. See [Trying GameCube Preview]({docs}features/playback-compatibility.md#trying-gamecube-preview) for the controller check and local diagnostics. Administrators can disable Rust compilation or GameCube playback independently in the [player configuration]({docs}self-hosting/configuration.md).

## Installation and support

This release targets **Linux amd64 with Docker**. {installation}

Ottercade and native mount clients remain source-only and experimental. See the [playback compatibility guide]({docs}features/playback-compatibility.md) for the supported systems and runtime limits.

[Configuration]({docs}self-hosting/configuration.md) · [Backup, recovery and upgrades]({docs}self-hosting/production-deployment.md#backup-and-restore)

## Consumer API

[Download the Consumer API OpenAPI spec]({download}{ASSET_NAME}) for this ROMD release.
See [Consumer API verification]({docs}maintainers/release-metadata.md#consumer-api-spec) for pinning and verification,
and [third-party consumer authentication]({docs}self-hosting/third-party-consumer-authentication.md) for device pairing.

## Verification and source

[Attestations]({download}{attestations}) · [CHD tooling source (GPL)]({download}{source_name})

[Download the Dolphin Web source, rebuild guide and notices]({player_source}) (SHA-256 `{player_digest}`). See the [Dolphin Web package pin]({project}/blob/{tag}/web/tools/emulatorjs/pin.json) and [third-party notices]({project}/blob/{tag}/THIRD_PARTY_NOTICES.md) for the browser runtime revisions.

The attestations file holds signed provenance and an SBOM for the bundle and for five of the six images it runs: the four ROMD images (admin, consumer, worker and player) and PostgreSQL. The sixth, the nginx ingress, is the upstream image pinned by digest in the bundle's `compose.yaml`; the bundle's attestation covers that pin, and ROMD publishes no separate attestation for the image. Verify them with the [GitHub CLI](https://cli.github.com/); no GitHub login is needed:

```bash
gh attestation verify {bundle} --bundle {attestations} --repo {repository}
gh attestation verify oci://IMAGE@sha256:DIGEST --bundle {attestations} --repo {repository}
```

Run the second command for each of the five images in the bundle's `images.env`. See the [verification guide]({docs}maintainers/release-metadata.md#attestation-and-public-verification).

{qualification}{promotion}

Built from [{revision[:7]}]({project}/commit/{revision}).
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('repository', 'tag', 'revision'):
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--qualified', action='store_true')
    parser.add_argument('--publisher-state', type=Path,
                        help='Same-run publisher state; records a promotion source when present')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    source = json.loads((ROOT / 'native/chdman/mame.json').read_text())
    source_name = Path(urlsplit(source['sourceUrl']).path).name
    promoted_from = None
    if args.publisher_state is not None:
        state = json.loads(args.publisher_state.read_text())
        if state.get('releaseTag') != args.tag or state.get('sourceCommit') != args.revision:
            raise SystemExit('Publisher state belongs to a different release')
        promoted_from = state.get('promotedFrom')
    upgrade_from = read_baseline(ROOT)[0] if args.qualified else None
    args.output.write_text(render(args.repository, args.tag, args.revision, source_name,
                                 qualified=args.qualified, promoted_from=promoted_from, upgrade_from=upgrade_from))


if __name__ == '__main__':
    main()
