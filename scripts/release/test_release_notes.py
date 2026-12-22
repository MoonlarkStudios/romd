import unittest

from dolphin_source import source_pin
from release_notes import render


class ReleaseNotesTests(unittest.TestCase):
    def test_preview_limits_and_source_references_follow_the_release_tag(self):
        for qualified in (False, True):
            with self.subTest(qualified=qualified):
                page = render('owner/repo', 'v1.2.3-rc.1', 'a' * 40, 'mame0289.tar.gz', qualified=qualified)
                url, _, digest = source_pin()
                self.assertIn(f']({url}) (SHA-256 `{digest}`)', page)
                for term in ('My Games', 'GameCube Preview', 'Rust compilation by default', 'interpreter fallback',
                             'In-game memory cards are unavailable', 'local diagnostics'):
                    self.assertIn(term, page)
                for path in ('docs/features/playback-compatibility.md#trying-gamecube-preview',
                             'web/tools/emulatorjs/pin.json', 'THIRD_PARTY_NOTICES.md'):
                    self.assertIn('https://github.com/owner/repo/blob/v1.2.3-rc.1/' + path + ')', page)

    def test_qualified_page_leads_with_installation_and_five_explicit_assets(self):
        page = render('owner/repo', 'v1.2.3-rc.1', 'a' * 40, 'mame0289.tar.gz', qualified=True)
        self.assertLess(page.index('Download and install'), page.index('Verification and source'))
        for name in ('romd-v1.2.3-rc.1-deployment.tar.gz', 'romd-v1.2.3-rc.1-deployment.tar.gz.sha256',
                     'romd-v1.2.3-rc.1-attestations.jsonl', 'mame0289.tar.gz', 'consumer-v1.json'):
            self.assertIn('/releases/download/v1.2.3-rc.1/' + name + ')', page)
        self.assertNotIn('verification.tar.gz', page)
        self.assertIn('gh attestation verify romd-v1.2.3-rc.1-deployment.tar.gz '
                      '--bundle romd-v1.2.3-rc.1-attestations.jsonl --repo owner/repo', page)
        # Provenance is claimed only for what is attested: the ingress is a pinned upstream image.
        self.assertIn('five of the six images it runs: the four ROMD images (admin, consumer, worker and player) and PostgreSQL', page)
        self.assertIn('ROMD publishes no separate attestation for the image', page)
        self.assertNotIn('every image', page)
        self.assertIn('Qualified prerelease', page)
        self.assertIn('Use a fresh installation.', page)
        self.assertIn('source-only and experimental', page)
        self.assertIn('Stable promotion remains a separate', page)

    def test_draft_page_never_claims_completed_qualification(self):
        page = render('owner/repo', 'v1.2.3', 'a' * 40, 'mame0289.tar.gz', upgrade_from='v1.1.0')
        self.assertIn('Draft · qualification in progress', page)
        self.assertIn('has not passed all release gates', page)
        self.assertNotIn('This exact release passed', page)
        self.assertNotIn('Qualified prerelease', page)
        self.assertNotIn('in-place upgrades from', page)

    def test_qualified_page_names_the_supported_stable_upgrade(self):
        page = render('owner/repo', 'v1.2.3-rc.1', 'a' * 40, 'mame0289.tar.gz', qualified=True,
                      upgrade_from='v1.1.0')
        self.assertIn('in-place upgrades from [v1.1.0](https://github.com/owner/repo/releases/tag/v1.1.0)', page)
        self.assertIn('/blob/v1.2.3-rc.1/docs/self-hosting/production-deployment.md#upgrade)', page)
        for tag in ('v1.1.0-rc.1', 'v1.2.3', 'v1.1.0)[x](https://evil.test'):
            with self.subTest(tag=tag), self.assertRaisesRegex(ValueError, 'stable upgrade baseline'):
                render('owner/repo', 'v1.2.3', 'a' * 40, 'mame0289.tar.gz', qualified=True, upgrade_from=tag)

    def test_promoted_page_names_its_qualified_candidate(self):
        page = render('owner/repo', 'v1.2.3', 'a' * 40, 'mame0289.tar.gz', qualified=True, promoted_from='v1.2.3-rc.4')
        self.assertIn('Promoted without rebuilding from [v1.2.3-rc.4](https://github.com/owner/repo/releases/tag/v1.2.3-rc.4)', page)
        self.assertIn('/releases/download/v1.2.3/romd-v1.2.3-deployment.tar.gz)', page)
        self.assertIn('/releases/download/v1.2.3/consumer-v1.json)', page)
        self.assertNotIn('Promoted', render('owner/repo', 'v1.2.3-rc.4', 'a' * 40, 'mame0289.tar.gz', qualified=True))
        for source in ('v1.2.4-rc.1', 'v1.2.3', 'v1.2.3-rc.1)[x](https://evil.test'):
            with self.subTest(source=source), self.assertRaises(ValueError):
                render('owner/repo', 'v1.2.3', 'a' * 40, 'mame0289.tar.gz', promoted_from=source)

    def test_invalid_identity_cannot_inject_markdown_links_or_asset_paths(self):
        for repository, tag, revision, source in (
            ('owner/repo)[injected](https://evil.test)', 'v1.2.3', 'a' * 40, 'source.tar.gz'),
            ('owner/repo', 'v1.2.3;bad', 'a' * 40, 'source.tar.gz'),
            ('owner/repo', 'v1.2.3', 'not-a-commit', 'source.tar.gz'),
            ('owner/repo', 'v1.2.3', 'a' * 40, '../source.tar.gz'),
        ):
            with self.subTest(identity=(repository, tag, revision, source)), self.assertRaises(ValueError):
                render(repository, tag, revision, source)


if __name__ == '__main__':
    unittest.main()
