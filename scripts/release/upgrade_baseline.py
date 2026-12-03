"""The supported stable release shared by migration, rehearsal and publication tooling."""
import json
import re

from preflight import stable_tag


def read_baseline(root):
    pin = json.loads((root / 'scripts/release/upgrade-baseline.json').read_text())
    if (not isinstance(pin, dict) or set(pin) != {'releaseTag', 'sourceCommit'}
            or not isinstance(pin['releaseTag'], str) or not stable_tag(pin['releaseTag'])
            or not isinstance(pin['sourceCommit'], str) or not re.fullmatch(r'[0-9a-f]{40}', pin['sourceCommit'])):
        raise ValueError('Upgrade baseline must pin a stable release tag and its full source commit')
    return pin['releaseTag'], pin['sourceCommit']
