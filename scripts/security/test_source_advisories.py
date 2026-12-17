import copy
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import source_advisories as source
import source_tools


URL = 'https://github.com/advisories/GHSA-1234-1234-1234'
NOW = datetime(2026, 11, 17, tzinfo=timezone.utc)


class SourceAdvisoryTests(unittest.TestCase):
    def test_default_gate_includes_go_reader_and_retains_vex_suppressed_unknown_without_blocking(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            report = root / 'report.json'
            go_finding = source.finding('go-reader', 'Dockerfile/catalog-reader', 'example', 'v1.0.0', URL, 'UNKNOWN')
            go_finding.update(blocked=False, applicability={'status': 'not_affected', 'source': 'govulncheck'})
            with patch.object(source, 'scan_nuget', return_value=([], {})), \
                 patch.object(source, 'scan_javascript', return_value=([], {})), \
                 patch.object(source, 'scan_pub', return_value=([], {})), \
                 patch.object(source, 'scan_go_reader', return_value=([go_finding], {'compiler': 'go1.27.3'})) as go_scan, \
                 patch('builtins.print'):
                self.assertEqual(0, source.audit(root, report))
            data = json.loads(report.read_text())
            self.assertEqual({'nuget', 'npm', 'pub', 'go-reader'}, set(data['ecosystems']))
            retained = data['ecosystems']['go-reader']['findings'][0]
            self.assertEqual('UNKNOWN', retained['severity'])
            self.assertFalse(retained['blocked'])
            self.assertEqual(['UNKNOWN', 'HIGH', 'CRITICAL'], data['blockedSeverities'])
            self.assertEqual(root / 'go-reader-evidence', go_scan.call_args.args[1])
            self.assertEqual(0o700, (root / 'go-reader-evidence').stat().st_mode & 0o777)

    def test_go_reader_scans_the_built_binary_with_vex_and_blocks_affected_or_unsuppressed_findings(self):
        with tempfile.TemporaryDirectory() as temporary:
            root, work = Path(temporary) / 'root', Path(temporary) / 'work'
            work.mkdir(parents=True)
            exported = Path(temporary) / 'export'
            exported.mkdir()
            for name in ('catalog-reader', 'catalog-reader.json', 'govulncheck'):
                (exported / name).write_bytes(b'controlled')
            packages = [{'Name': name, 'Version': 'v1.27.4' if name == 'stdlib' else 'v1.0.0'} for name in
                        ('stdlib', 'github.com/sigstore/sigstore', 'github.com/theupdateframework/go-tuf/v2')]
            suppressed = {'Status': 'not_affected', 'Finding': {'VulnerabilityID': 'GO-2026-5932', 'PkgName': 'golang.org/x/crypto',
                          'InstalledVersion': 'v0.58.0', 'Severity': 'UNKNOWN'}}
            reported = {'VulnerabilityID': 'GO-2026-7000', 'PkgName': 'stdlib', 'InstalledVersion': 'v1.27.4', 'Severity': 'HIGH'}
            trivy_report = {'SchemaVersion': 2, 'Results': [{'Target': 'app/catalog-reader', 'Class': 'lang-pkgs', 'Type': 'gobinary',
                            'Packages': packages, 'Vulnerabilities': [reported], 'ExperimentalModifiedFindings': [suppressed]}]}
            commands = []
            def run(command, cwd, **kwargs):
                commands.append([str(value) for value in command])
                if command[1] == 'rootfs':
                    self.assertTrue((work / 'reader-rootfs/app/catalog-reader').stat().st_mode & 0o100)
                    (work / 'reader.trivy.json').write_text(json.dumps(trivy_report))
                    return subprocess.CompletedProcess(command, 0, '', '')
                return subprocess.CompletedProcess(command, 0, json.dumps({'VulnerabilityDB': {'UpdatedAt': 'fresh'}}), '')
            files = {name: exported / name for name in ('catalog-reader', 'catalog-reader.json', 'govulncheck')}
            with patch.object(source.go_vex, 'export', return_value=files), \
                 patch.object(source.go_vex, 'scan', return_value=['GO-2026-8000']) as vex_scan, \
                 patch.object(source, 'ensure_trivy', return_value=Path('/tools/trivy')), \
                 patch.object(source, 'run', side_effect=run), patch('metadata.assert_fresh_database'):
                findings, coverage = source.scan_go_reader(root, work)
        scan = next(command for command in commands if command[1] == 'rootfs')
        for flag, value in (('--vex', 'reader.vex.json'), ('--ignorefile', 'empty-ignore'), ('--exit-code', '0')):
            self.assertEqual(value, scan[scan.index(flag) + 1])
        self.assertEqual('catalog-reader-govulncheck', vex_scan.call_args.args[4])
        self.assertEqual({'goModules': 2, 'standardLibrary': 'v1.27.4'}, coverage)
        status = {finding['advisory'].rsplit('/', 1)[1]: (finding['severity'], finding['blocked']) for finding in findings}
        self.assertEqual({'GO-2026-7000': ('HIGH', True), 'GO-2026-5932': ('UNKNOWN', False),
                          'GO-2026-8000': ('UNKNOWN', True)}, status)

    def nuget(self):
        package = {'id': 'Example', 'resolvedVersion': '1.2.3'}
        inventory = {'version': 1, 'parameters': '--include-transitive', 'projects': [
            {'path': 'src/Example.csproj', 'frameworks': [{'framework': 'net10.0',
                                                        'transitivePackages': [package]}]}]}
        audit = copy.deepcopy(inventory)
        audit['parameters'] += ' --vulnerable'
        audit['sources'] = ['https://api.nuget.org/v3/index.json']
        audit['projects'][0]['frameworks'][0]['transitivePackages'][0]['vulnerabilities'] = [
            {'severity': 'High', 'advisoryurl': URL}]
        return inventory, audit

    def parse_nuget(self, inventory, audit):
        return source.parse_nuget(inventory, audit, Path('/checkout'), {'src/Example.csproj'})

    def test_nuget_transitive_findings_and_clean_project_coverage(self):
        inventory, audit = self.nuget()
        findings, count = self.parse_nuget(inventory, audit)
        self.assertEqual((findings[0]['package'], findings[0]['severity'], count), ('Example', 'HIGH', 1))
        audit['projects'][0].pop('frameworks')
        self.assertEqual(([], 1), self.parse_nuget(inventory, audit))

    def test_nuget_missing_empty_duplicate_error_and_unknown_coverage_fail(self):
        inventory, audit = self.nuget()
        for changed in ({}, inventory | {'version': 2}, inventory | {'projects': []},
                        inventory | {'problems': [{'level': 'error'}]},
                        inventory | {'projects': inventory['projects'] * 2},
                        inventory | {'projects': [{'path': 'src/Example.csproj', 'frameworks': []}]},
                        inventory | {'parameters': ''}):
            with self.subTest(changed=changed), self.assertRaises(source.ScanError):
                self.parse_nuget(changed, audit)
        for changed in (audit | {'projects': []}, audit | {'sources': []}, audit | {'parameters': ''},
                        audit | {'projects': [{'path': '/private/elsewhere.csproj'}]}):
            with self.subTest(changed=changed), self.assertRaises(source.ScanError):
                self.parse_nuget(inventory, changed)

    def test_nuget_findings_must_match_resolved_inventory_and_have_advisory_details(self):
        for field, value in (('resolvedVersion', '9.0.0'), ('vulnerabilities', [])):
            inventory, audit = self.nuget()
            audit['projects'][0]['frameworks'][0]['transitivePackages'][0][field] = value
            with self.assertRaises(source.ScanError):
                self.parse_nuget(inventory, audit)

    def pnpm(self, rating='high'):
        totals = dict(info=0, low=0, moderate=0, high=0, critical=0)
        totals[rating] = 1
        return {'advisories': {'42': {'module_name': '@example/package', 'severity': rating, 'url': URL,
                                     'findings': [{'version': '1.0.0'}]}},
                'metadata': {'vulnerabilities': totals}}

    def test_pnpm_keeps_development_lower_and_unfixed_advisories(self):
        data = self.pnpm('moderate')
        data['advisories']['42']['patched_versions'] = '<0.0.0'
        data['advisories']['42']['findings'][0]['dev'] = True
        self.assertEqual('MEDIUM', source.parse_pnpm(data)[0]['severity'])
        data['advisories'] = {}
        data['metadata']['vulnerabilities']['moderate'] = 0
        self.assertEqual([], source.parse_pnpm(data))

    def test_pnpm_severity_totals_count_each_finding_before_deduplication(self):
        data = self.pnpm('moderate')
        data['advisories']['42']['findings'] = [
            {'version': '1.0.0', 'paths': ['a>@example/package']},
            {'version': '1.1.0', 'paths': ['b>@example/package']},
            {'version': '1.1.0', 'paths': ['c>@example/package']},
        ]
        totals = data['metadata']['vulnerabilities']
        totals['moderate'] = 3
        findings = source.parse_pnpm(data)
        self.assertEqual(['1.0.0', '1.1.0', '1.1.0'], [f['version'] for f in findings])
        for count in (1, 2, 4):
            totals['moderate'] = count
            with self.subTest(count=count), self.assertRaisesRegex(source.ScanError, 'severity totals'):
                source.parse_pnpm(data)

    def test_pnpm_errors_schema_changes_and_missing_details_fail(self):
        for data in ({}, {'error': {'code': 'FETCH_FAILED'}}, {'auditReportVersion': 2},
                     self.pnpm() | {'advisories': {}},
                     self.pnpm() | {'metadata': {'vulnerabilities': {'high': 1}}}):
            with self.subTest(data=data), self.assertRaises(source.ScanError):
                source.parse_pnpm(data)

    def test_pnpm_missing_high_details_cannot_hide_behind_a_low_finding(self):
        data = self.pnpm('low')
        data['metadata']['vulnerabilities']['high'] = 1
        with self.assertRaisesRegex(source.ScanError, 'severity totals'):
            source.parse_pnpm(data)

    def pub(self):
        return {'SchemaVersion': 2, 'Results': [{'Class': 'lang-pkgs', 'Type': 'pub',
                'Packages': [{'Name': 'example', 'Version': '1.0.0'}],
                'Vulnerabilities': [{'PkgName': 'example', 'InstalledVersion': '1.0.0',
                                     'PrimaryURL': URL, 'Severity': 'UNKNOWN'}]}]}

    def test_pub_reports_unknown_severity_and_requires_all_hosted_packages(self):
        data = self.pub()
        self.assertEqual('UNKNOWN', source.parse_pub(data, {('example', '1.0.0')})[0]['severity'])
        for changed, expected in (({}, {('example', '1.0.0')}),
                                  (data | {'Results': []}, {('example', '1.0.0')}),
                                  (data, {('dev_package', '2.0.0')}), (data, set())):
            with self.assertRaises(source.ScanError):
                source.parse_pub(changed, expected)
        data['Results'][0]['Vulnerabilities'] = []
        self.assertEqual([], source.parse_pub(data, {('example', '1.0.0')}))

    def test_arbitrary_urls_severities_and_control_text_are_rejected(self):
        for url in ('https://secret:credential@github.com/advisories/x', URL + '?token=secret',
                    'https://example.test/private', URL + '\nprivate', 'http://github.com/advisories/x'):
            with self.assertRaises(source.ScanError):
                source.advisory_url(url)
        for rating in (None, '', 'IMPORTANT', 'NONE'):
            with self.assertRaises(source.ScanError):
                source.severity(rating)
        with self.assertRaises(source.ScanError):
            source.token('package\nprivate')

    def test_scanner_nonzero_stderr_timeout_and_nonjson_are_failures(self):
        with patch.object(source.subprocess, 'run', return_value=subprocess.CompletedProcess([], 2, '{}', '')):
            with self.assertRaises(source.ScanError):
                source.run(['scanner'], Path('.'))
        with patch.object(source.subprocess, 'run', side_effect=subprocess.TimeoutExpired('scanner', 1)):
            with self.assertRaises(source.ScanError):
                source.run(['scanner'], Path('.'))
        for result in (subprocess.CompletedProcess([], 0, '{}', 'warning'),
                       subprocess.CompletedProcess([], 0, 'not json', ''),
                       subprocess.CompletedProcess([], 0, '[]', '')):
            with self.assertRaises(source.ScanError):
                source.decode(result)

    def test_scan_continues_after_failure_and_retains_only_sanitized_report(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            policy = root / 'scripts/security/policy.json'
            policy.parent.mkdir(parents=True)
            policy.write_text(json.dumps({'schemaVersion': 1, 'blockedSeverities': ['HIGH', 'CRITICAL', 'UNKNOWN']}))
            report = root / 'report.json'

            def error(*args):
                raise OSError('https://secret:credential@private.example.test')

            def high(*args):
                return [source.finding('npm', 'web/pnpm-lock.yaml', 'example', '1.0.0', URL, 'HIGH')], {}

            with patch('builtins.print'):
                self.assertEqual(1, source.audit(root, report, {'nuget': error, 'npm': high,
                                                              'pub': lambda *args: ([], {})}))
            text = report.read_text()
            data = json.loads(text)
            self.assertNotIn('credential', text)
            self.assertNotIn(temporary, text)
            self.assertEqual('failed', data['status'])
            self.assertEqual('error', data['ecosystems']['nuget']['status'])
            self.assertEqual('failed', data['ecosystems']['npm']['status'])
            self.assertEqual('passed', data['ecosystems']['pub']['status'])

    def test_interruption_cannot_leave_a_passed_partial_report(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            policy = root / 'scripts/security/policy.json'
            policy.parent.mkdir(parents=True)
            policy.write_text(json.dumps({'schemaVersion': 1, 'blockedSeverities': ['HIGH', 'CRITICAL', 'UNKNOWN']}))
            report = root / 'report.json'

            def interrupted(*args):
                raise KeyboardInterrupt()

            with patch('builtins.print'), self.assertRaises(KeyboardInterrupt):
                source.audit(root, report, {'nuget': lambda *args: ([], {}), 'pub': interrupted})
            data = json.loads(report.read_text())
            self.assertEqual('running', data['status'])
            self.assertEqual('passed', data['ecosystems']['nuget']['status'])
            self.assertEqual('not-run', data['ecosystems']['pub']['status'])

    def test_pnpm_uses_full_lockfile_with_neutral_configuration_and_no_ignore_flags(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'web').mkdir()
            (root / 'web/pnpm-lock.yaml').write_text('all workspace importers and dev dependencies')
            (root / 'web/package.json').write_text('{"packageManager":"pnpm@10.28.0"}')
            work = root / 'work'
            work.mkdir()
            data = self.pnpm()
            result = subprocess.CompletedProcess([], 1, json.dumps(data), '')
            with patch.object(source, 'run', return_value=result) as run, \
                    patch.object(source.advisory_exceptions, 'load', return_value=[]), \
                    patch.dict('sys.modules', yaml=type('yaml', (), {'safe_load': staticmethod(str)})):
                findings, coverage = source.scan_pnpm(root, work, NOW)
            command = run.call_args.args[0]
            self.assertNotIn('--prod', command)
            self.assertNotIn('--dev', command)
            self.assertIn('--ignore-unfixable=false', command)
            self.assertEqual((root / 'web/pnpm-lock.yaml').read_bytes(), (work / 'web/pnpm-lock.yaml').read_bytes())
            self.assertTrue(coverage['developmentAndOptionalDependencies'])
            self.assertEqual(1, len(findings))

    def test_pnpm_nonzero_with_clean_report_cannot_pass(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'web').mkdir()
            (root / 'web/pnpm-lock.yaml').write_text('lockfileVersion: 9')
            (root / 'web/package.json').write_text('{"packageManager":"pnpm@10.28.0"}')
            work = root / 'work'
            work.mkdir()
            data = {'advisories': {}, 'metadata': {'vulnerabilities':
                    dict(info=0, low=0, moderate=0, high=0, critical=0)}}
            result = subprocess.CompletedProcess([], 1, json.dumps(data), '')
            with patch.object(source, 'run', return_value=result), \
                 self.assertRaisesRegex(source.ScanError, 'exit status contradicts'):
                source.scan_pnpm(root, work, NOW)


class PullRequestComparisonTests(unittest.TestCase):
    """A pull request run blocks only on what its change adds; every other run blocks on everything."""

    def high(self, package='example', version='1.0.0', **extra):
        return source.finding('npm', 'web/pnpm-lock.yaml', package, version, URL, 'HIGH') | extra

    def audit(self, head, base=None, base_root=Path('/base')):
        """Audit one ecosystem whose scanner reports `head` for the checkout and `base` for the base revision."""
        def scanner(root, work):
            found = base if root == base_root else head
            if isinstance(found, Exception):
                raise found
            return copy.deepcopy(found), {}
        with tempfile.TemporaryDirectory() as temporary:
            report = Path(temporary) / 'report.json'
            with patch('builtins.print') as printed:
                status = source.audit(Path(temporary), report, {'npm': scanner},
                                      base=None if base is None else lambda: base_root)
            lines = [' '.join(str(value) for value in call.args) for call in printed.call_args_list]
            return status, json.loads(report.read_text()), lines

    def test_advisory_already_on_the_base_is_reported_without_blocking_the_pull_request(self):
        status, data, lines = self.audit([self.high()], base=[self.high()])
        npm = data['ecosystems']['npm']
        self.assertEqual((0, 'passed', 'passed'), (status, data['status'], npm['status']))
        self.assertEqual((0, 1), (npm['blocked'], npm['onBase']))
        self.assertTrue(npm['findings'][0]['onBase'])
        self.assertEqual('pull-request', data['comparison'])
        warning = next(line for line in lines if 'does not block this pull request' in line)
        for value in ('example', '1.0.0', URL):
            self.assertIn(value, warning)

    def test_advisory_the_pull_request_adds_blocks_beside_one_already_on_the_base(self):
        added = self.high('added', '2.0.0')
        status, data, _ = self.audit([self.high(), added], base=[self.high()])
        npm = data['ecosystems']['npm']
        self.assertEqual((1, 'failed', 'failed'), (status, data['status'], npm['status']))
        self.assertEqual((1, 1), (npm['blocked'], npm['onBase']))
        self.assertEqual({'example': True, 'added': False},
                         {finding['package']: finding.get('onBase', False) for finding in npm['findings']})

    def test_same_package_at_a_new_vulnerable_version_blocks(self):
        status, data, _ = self.audit([self.high(version='1.0.1')], base=[self.high(version='1.0.0')])
        self.assertEqual((1, 1, 0), (status, data['ecosystems']['npm']['blocked'], data['ecosystems']['npm']['onBase']))

    def test_finding_that_differs_from_the_base_in_any_identifying_field_blocks(self):
        other = 'https://github.com/advisories/GHSA-5678-5678-5678'
        for field, value in (('ecosystem', 'pub'), ('scope', 'scripts/release/browser/package-lock.json'),
                             ('package', 'other'), ('version', '1.0.1'), ('advisory', other)):
            with self.subTest(field=field):
                status, data, _ = self.audit([self.high()], base=[self.high() | {field: value}])
                self.assertEqual((1, 1, 0), (status, data['ecosystems']['npm']['blocked'],
                                             data['ecosystems']['npm']['onBase']))

    def test_finding_more_exposed_than_on_the_base_blocks(self):
        """A package only tooling reached on the base is not the same finding once it ships."""
        for head, base, inherited in (('production', 'development', False), ('production', 'unproven', False),
                                      ('unproven', 'development', False), ('unproven', 'unproven', False),
                                      ('production', 'production', True), ('unproven', 'production', True),
                                      ('development', 'production', True), ('development', 'development', True),
                                      ('development', 'unproven', True)):
            with self.subTest(head=head, base=base):
                status, data, _ = self.audit([self.high(reachability=head)], base=[self.high(reachability=base)])
                self.assertEqual((int(not inherited), int(inherited)), (status, data['ecosystems']['npm']['onBase']))

    def test_finding_that_does_not_block_on_the_base_is_not_inherited(self):
        for quiet in (self.high(blocked=False), self.high(exception={'status': 'applied'}, blocked=False)):
            with self.subTest(quiet=quiet):
                status, data, _ = self.audit([self.high()], base=[quiet])
                self.assertEqual((1, 1, 0), (status, data['ecosystems']['npm']['blocked'],
                                             data['ecosystems']['npm']['onBase']))

    def test_base_that_cannot_be_audited_fails_closed(self):
        for failure in (source.ScanError('Scanner failed'), OSError('https://secret:credential@private.example.test')):
            with self.subTest(failure=failure):
                status, data, _ = self.audit([self.high()], base=failure)
                npm = data['ecosystems']['npm']
                self.assertEqual((1, 'failed', 1, 0), (status, npm['status'], npm['blocked'], npm['onBase']))
                self.assertEqual('error', npm['base']['status'])
                self.assertNotIn('credential', json.dumps(data))

    def test_base_revision_that_cannot_be_checked_out_fails_closed(self):
        def missing():
            raise source.ScanError('Base revision is unavailable')
        with tempfile.TemporaryDirectory() as temporary:
            report = Path(temporary) / 'report.json'
            with patch('builtins.print'):
                status = source.audit(Path(temporary), report, {'npm': lambda *args: ([self.high()], {})}, base=missing)
            npm = json.loads(report.read_text())['ecosystems']['npm']
        self.assertEqual((1, 1, 'Base revision is unavailable'), (status, npm['blocked'], npm['base']['reason']))

    def test_clean_checkout_never_reads_the_base(self):
        def unused():
            raise AssertionError('The base is audited only when the checkout has a blocking advisory')
        with tempfile.TemporaryDirectory() as temporary:
            report = Path(temporary) / 'report.json'
            low = source.finding('npm', 'web/pnpm-lock.yaml', 'example', '1.0.0', URL, 'LOW')
            with patch('builtins.print'):
                self.assertEqual(0, source.audit(Path(temporary), report, {'npm': lambda *args: ([low], {})}, base=unused))

    def test_without_a_base_every_advisory_blocks(self):
        status, data, lines = self.audit([self.high()])
        npm = data['ecosystems']['npm']
        self.assertEqual((1, 'failed', 1), (status, npm['status'], npm['blocked']))
        self.assertEqual('none', data['comparison'])
        self.assertNotIn('onBase', npm)
        self.assertFalse(any('already on the base' in line for line in lines))

    def test_scanner_error_in_the_checkout_is_never_excused_by_the_base(self):
        status, data, _ = self.audit(source.ScanError('Scanner failed'), base=[self.high()])
        self.assertEqual((1, 'error'), (status, data['ecosystems']['npm']['status']))

    def compares(self, environment):
        """Whether main() gives the audit a base revision under `environment`, and the lines it printed."""
        versions = subprocess.CompletedProcess([], 0, '', '')
        tools = {'tools': {'dotnet': '', 'node': '', 'pnpm': ''}}
        with patch.dict(source.os.environ, environment, clear=True), \
                patch.object(source, 'run', return_value=versions), \
                patch.object(source.tomllib, 'loads', return_value=tools), \
                patch.object(source, 'audit', return_value=0) as audit, \
                patch('builtins.print') as printed, \
                patch('sys.argv', ['source_advisories.py', '--output', 'report.json']):
            self.assertEqual(0, source.main())
        return audit.call_args.kwargs.get('base') is not None, [call.args[0] for call in printed.call_args_list]

    def test_only_a_named_base_revision_enables_the_comparison(self):
        for environment, compared in (({}, False), ({'ROMD_ADVISORY_BASE': ''}, False),
                                      ({'ROMD_ADVISORY_BASE': 'HEAD^1'}, True)):
            with self.subTest(environment=environment):
                self.assertEqual((compared, []), self.compares(environment))

    def test_hosted_run_that_is_not_a_pull_request_ignores_the_base_revision(self):
        hosted = {'ROMD_ADVISORY_BASE': 'HEAD^1', 'GITHUB_ACTIONS': 'true'}
        self.assertEqual((True, []), self.compares(hosted | {'GITHUB_EVENT_NAME': 'pull_request'}))
        # A release reaches the gate through workflow_call, which reports its caller's event: a tag push.
        for event in ('push', 'schedule', 'workflow_dispatch', 'pull_request_target', 'merge_group', None):
            with self.subTest(event=event):
                compared, lines = self.compares(hosted | ({'GITHUB_EVENT_NAME': event} if event else {}))
                self.assertFalse(compared)
                self.assertEqual(1, len(lines))
                self.assertIn('ROMD_ADVISORY_BASE ignored', lines[0])

    def repository(self, temporary):
        """A checkout under `temporary` whose HEAD^1 committed 'base' and whose HEAD committed 'head'."""
        root = Path(temporary) / 'checkout'
        root.mkdir()

        def git(*arguments):
            subprocess.run(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.test',
                            '-c', 'commit.gpgsign=false', *arguments], cwd=root, check=True, capture_output=True)
        git('init', '--quiet')
        (root / '.gitignore').write_text('/.artifacts/\n')
        for content in ('base', 'head'):
            (root / 'lock').write_text(content)
            git('add', '.')
            git('commit', '--quiet', '-m', content)
        return root, git

    def test_base_checkout_is_lazy_shares_the_scanner_cache_and_is_removed(self):
        with tempfile.TemporaryDirectory() as temporary:
            root, _ = self.repository(temporary)
            with source.base_checkout(root, 'HEAD^1') as checkout:
                self.assertEqual(['checkout'], [path.name for path in Path(temporary).iterdir()])
                base = checkout()
                self.assertEqual(base, checkout())
                self.assertEqual(('base', 'head'), ((base / 'lock').read_text(), (root / 'lock').read_text()))
                self.assertEqual((root / '.artifacts/source-security').resolve(),
                                 (base / '.artifacts/source-security').resolve())
            self.assertFalse(base.exists())
            listed = subprocess.run(['git', 'worktree', 'list', '--porcelain'], cwd=root, check=True,
                                    capture_output=True, text=True).stdout
            self.assertEqual(1, listed.count('worktree '))
            with source.base_checkout(root, 'missing-revision') as checkout, self.assertRaises(source.ScanError):
                checkout()

    def test_base_revision_is_never_read_as_a_git_option(self):
        with tempfile.TemporaryDirectory() as temporary:
            root, git = self.repository(temporary)
            git('update-ref', 'refs/heads/-base', 'HEAD^1')
            with source.base_checkout(root, '-base') as checkout:
                self.assertEqual('base', (checkout() / 'lock').read_text())
            with source.base_checkout(root, '--all') as checkout, self.assertRaises(source.ScanError):
                checkout()

    def test_failed_base_checkout_is_not_retried(self):
        with tempfile.TemporaryDirectory() as temporary:
            root, _ = self.repository(temporary)
            with source.base_checkout(root, 'HEAD^1') as checkout:
                with patch.object(Path, 'symlink_to', side_effect=OSError('denied')), self.assertRaises(OSError):
                    checkout()
                with patch.object(source, 'run') as run, self.assertRaises(source.ScanError):
                    checkout()
                run.assert_not_called()

    def test_base_worktree_that_cannot_be_removed_does_not_change_the_result(self):
        spawn = subprocess.run

        def stuck(command, **options):
            if command[:3] == ['git', 'worktree', 'remove']:
                raise subprocess.TimeoutExpired(command, 120)
            return spawn(command, **options)
        with tempfile.TemporaryDirectory() as temporary:
            root, _ = self.repository(temporary)
            with patch.object(source.subprocess, 'run', side_effect=stuck):
                with source.base_checkout(root, 'HEAD^1') as checkout:
                    self.assertEqual('base', (checkout() / 'lock').read_text())
                with self.assertRaises(KeyError), source.base_checkout(root, 'HEAD^1') as checkout:
                    checkout()
                    raise KeyError('scan result')


class SourceToolTests(unittest.TestCase):
    def archive(self, directory):
        binary = bytearray(64)
        binary[:4] = b'\x7fELF'
        binary[18:20] = b'\x3e\x00'
        archive = directory / 'trivy.tar.gz'
        with tarfile.open(archive, 'w:gz') as bundle:
            member = tarfile.TarInfo('trivy')
            member.size = len(binary)
            bundle.addfile(member, io.BytesIO(binary))
        pins = directory / 'pins.json'
        pins.write_text(json.dumps({'trivy': {'sha256': hashlib.sha256(archive.read_bytes()).hexdigest()}}))
        return pins, binary

    def test_only_linux_x64_is_supported_and_never_silently_skipped(self):
        for system, machine in (('Darwin', 'x86_64'), ('Linux', 'aarch64'), ('Windows', 'AMD64')):
            with patch.object(source_tools.platform, 'system', return_value=system), \
                 patch.object(source_tools.platform, 'machine', return_value=machine), self.assertRaises(ValueError):
                source_tools.ensure_trivy(Path('/unused'))

    def test_cached_archive_and_executable_are_reverified_on_each_use(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            pins, binary = self.archive(directory)
            with patch.object(source_tools, 'PINS', pins), \
                 patch.object(source_tools.platform, 'system', return_value='Linux'), \
                 patch.object(source_tools.platform, 'machine', return_value='x86_64'):
                executable = source_tools.ensure_trivy(directory)
                self.assertEqual(binary, executable.read_bytes())
                executable.write_bytes(b'tampered')
                with self.assertRaises(ValueError):
                    source_tools.ensure_trivy(directory)
                executable.unlink()
                (directory / 'trivy.tar.gz').write_bytes(b'tampered')
                with self.assertRaises(ValueError):
                    source_tools.ensure_trivy(directory)


if __name__ == '__main__':
    unittest.main()
