"""Read and verify the Consumer API document shipped with a ROMD release."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[2]
ASSET_NAME = 'consumer-v1.json'
SCHEMA_PATH = f'web/schemas/{ASSET_NAME}'


def committed_schema(revision):
    if not re.fullmatch('[0-9a-f]{40}', revision):
        raise ValueError('Consumer API spec requires a full source commit')
    result = subprocess.run(['git', 'show', f'{revision}:{SCHEMA_PATH}'], cwd=ROOT,
                            capture_output=True, check=False)
    if result.returncode or not result.stdout:
        raise ValueError('Consumer API spec is missing from the release commit')
    return result.stdout


def verify_commit(schema_bytes, revision):
    if schema_bytes != committed_schema(revision):
        raise ValueError('Consumer API spec differs from the release commit')


def verify_publisher(schema, publisher_state, revision, tag):
    state = json.loads(publisher_state.read_text())
    if not isinstance(state, dict) or state.get('sourceCommit') != revision or state.get('releaseTag') != tag:
        raise ValueError('Consumer API spec publisher state belongs to a different release')
    schema_bytes = schema.read_bytes()
    if hashlib.sha256(schema_bytes).hexdigest() != state.get('consumerOpenApiSha256'):
        raise ValueError('Consumer API spec does not match the publisher digest')
    verify_commit(schema_bytes, revision)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--schema', type=Path, required=True)
    parser.add_argument('--publisher-state', type=Path, required=True)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--tag', required=True)
    args = parser.parse_args()
    try:
        verify_publisher(args.schema, args.publisher_state, args.revision, args.tag)
    except (ValueError, OSError) as error:
        parser.exit(1, f'Consumer API spec verification failed: {error}\n')


if __name__ == '__main__':
    main()
