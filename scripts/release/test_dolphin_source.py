import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import dolphin_source


class DolphinSourceTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.pin = Path(temporary.name) / 'pin.json'
        patcher = patch.object(dolphin_source, 'PIN', self.pin)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.prefix = dolphin_source.DOWNLOAD + '/v4.2.3-18/dolphin-web-4.2.3-18'
        runtime = dict(version='4.2.3-18', archiveSha256='a' * 64, manifestSha256='b' * 64, sourceCommit='c' * 40)
        self.material = self.pack(runtime)
        self.player = dict(**runtime, archiveUrl=self.prefix + '.tar.gz',
                           sourceUrl=self.prefix + '-source.tar.gz', sourceBytes=len(self.material),
                           sourceSha256=hashlib.sha256(self.material).hexdigest())
        self.write()

    def write(self, **overrides):
        self.pin.write_text(json.dumps({'dolphin': {**self.player, **overrides}}))

    def pack(self, player, count=1):
        data = json.dumps({'dolphin': player}).encode()
        stream = io.BytesIO()
        with tarfile.open(fileobj=stream, mode='w:gz') as tar:
            for _ in range(count):
                entry = tarfile.TarInfo('dolphin-web-4.2.3-18-source/pin.json')
                entry.size = len(data)
                tar.addfile(entry, io.BytesIO(data))
        return stream.getvalue()

    def test_matching_download_hash_cannot_hide_a_different_player_or_ambiguous_pin(self):
        archive = self.pin.with_name('source.tar.gz')
        archive.write_bytes(self.material)
        for key in ('sourceCommit', 'archiveSha256', 'manifestSha256'):
            with self.subTest(key=key):
                self.write(**{key: '0' * len(self.player[key])})
                with self.assertRaisesRegex(ValueError, key):
                    dolphin_source.verify_archive(archive)
        for count in (0, 2):
            with self.subTest(count=count):
                payload = self.pack(self.player, count)
                archive.write_bytes(payload)
                self.write(sourceBytes=len(payload), sourceSha256=hashlib.sha256(payload).hexdigest())
                with self.assertRaisesRegex(ValueError, 'ambiguous'):
                    dolphin_source.verify_archive(archive)

    def test_rejects_unpaired_assets_or_unbounded_downloads_before_network(self):
        for change in (dict(archiveUrl=None), dict(sourceUrl=None), dict(version='../other'),
                       dict(sourceBytes=True), dict(sourceBytes=0), dict(sourceBytes=2**31),
                       dict(sourceSha256='0' * 63), dict(version='4.2.3-19'),
                       dict(sourceUrl='https://example.org/source.tar.gz')):
            with self.subTest(change=change), patch('subprocess.run') as run:
                self.write(**change)
                with self.assertRaises(ValueError):
                    dolphin_source.verify()
                run.assert_not_called()

    def test_source_must_be_anonymous_bounded_and_exact(self):
        def fetch(args, *, check):
            self.assertTrue(check)
            self.assertEqual(args[-1], self.player['sourceUrl'])
            self.assertEqual(args[args.index('--proto-redir') + 1], '=https')
            self.assertEqual(args[args.index('--max-filesize') + 1], str(self.player['sourceBytes']))
            self.assertNotIn('--header', args)
            Path(args[args.index('--output') + 1]).write_bytes(self.material)

        with patch('subprocess.run', side_effect=fetch):
            dolphin_source.verify()
            self.write(sourceSha256='a' * 64)
            with self.assertRaisesRegex(ValueError, 'differs'):
                dolphin_source.verify()
            self.material = b'short'
            self.write(sourceSha256=hashlib.sha256(self.material).hexdigest())
            with self.assertRaisesRegex(ValueError, 'differs'):
                dolphin_source.verify()

    def test_unavailable_release_is_fatal(self):
        with patch('subprocess.run', side_effect=subprocess.CalledProcessError(22, 'curl')):
            with self.assertRaises(subprocess.CalledProcessError):
                dolphin_source.verify()
