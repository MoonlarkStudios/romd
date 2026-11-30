import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from consumer_openapi import ASSET_NAME, ROOT, committed_schema, verify_publisher


class ConsumerOpenApiTests(unittest.TestCase):
    def test_publisher_verification_binds_schema_to_digest_and_commit(self):
        revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
        tag = 'v1.2.3-rc.1'
        snapshot = committed_schema(revision)
        self.assertIn('openapi', json.loads(snapshot))
        with tempfile.TemporaryDirectory() as temporary:
            work = Path(temporary)
            schema = work / ASSET_NAME
            state = work / 'candidate.json'
            schema.write_bytes(snapshot)
            receipt = dict(sourceCommit=revision, releaseTag=tag,
                           consumerOpenApiSha256=hashlib.sha256(snapshot).hexdigest())
            state.write_text(json.dumps(receipt))
            verify_publisher(schema, state, revision, tag)
            with self.assertRaisesRegex(ValueError, 'different release'):
                verify_publisher(schema, state, revision, 'v1.2.3')
            changed = snapshot + b'\n'
            schema.write_bytes(changed)
            with self.assertRaisesRegex(ValueError, 'publisher digest'):
                verify_publisher(schema, state, revision, tag)
            receipt['consumerOpenApiSha256'] = hashlib.sha256(changed).hexdigest()
            state.write_text(json.dumps(receipt))
            with self.assertRaisesRegex(ValueError, 'differs from the release commit'):
                verify_publisher(schema, state, revision, tag)
            schema.unlink()
            with self.assertRaises(FileNotFoundError):
                verify_publisher(schema, state, revision, tag)
