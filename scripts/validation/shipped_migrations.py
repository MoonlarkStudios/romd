#!/usr/bin/env python3
"""Fail when the current source would migrate a database differently than the release it upgrades.

A database upgraded in place already ran every migration of the release it came from, while a fresh
installation runs the current source's copy of the same migrations. They stay identical only when each
shipped migration still generates byte-identical SQL and every later migration sorts after the last
shipped one. This compares the generated scripts rather than the migration files, so SQL that
migrations load from embedded resources or shared members is covered too
(docs/development/dotnet-development.md, "PostgreSQL schema").

Releases whose source contains this file promise in-place upgrades; older tags are not compared. Builds
the worker host at the most recent release tag reachable from HEAD and in the working tree, then runs
each tree's repository-pinned EF CLI. Requires the .NET SDK and a checkout with release tags.
"""
import argparse
import difflib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[2]
# Keep this path stable: its presence in a release's source is what makes that release protected.
MARKER = 'scripts/validation/shipped_migrations.py'
PROJECT = 'src/Romd.Persistence'
STARTUP = 'src/Romd.Worker.Host'
CONFIGURATION = 'Release'
HISTORY_TABLE = re.compile(r'CREATE TABLE IF NOT EXISTS [^\n]*"__EFMigrationsHistory" \(.*?\n\);', re.DOTALL)
HISTORY_ROW = re.compile(r'INSERT INTO [^\n]*"__EFMigrationsHistory" \("MigrationId", "ProductVersion"\)\n'
                         r"VALUES \('([^']+)', '[^']*'\);")
DIFF_LINES = 40
REMEDIATION = ('Remediation: shipped migrations are immutable. Restore the SQL the release runs, and put the '
               'change in a new migration whose timestamp sorts after the last shipped migration '
               '(docs/development/dotnet-development.md, "PostgreSQL schema").')


def git(root, *arguments, check=True):
    result = subprocess.run(['git', *arguments], cwd=root, capture_output=True, text=True)
    if check and result.returncode:
        raise ValueError(f'git {" ".join(arguments)} failed: {result.stderr.strip()}')
    return result


def release(root, explicit=None):
    """The release tag to compare with, and whether its source promises in-place upgrades."""
    if explicit:
        if git(root, 'rev-parse', '--verify', '--quiet', f'refs/tags/{explicit}^{{commit}}', check=False).returncode:
            raise ValueError(f'release tag {explicit} does not exist; fetch tags (git fetch --tags)')
        tag = explicit
    else:
        found = git(root, 'describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', 'HEAD', check=False)
        if found.returncode:
            raise ValueError('no release tag is reachable from HEAD; fetch tags and full history '
                             '(git fetch --tags, and --unshallow for a shallow clone)')
        tag = found.stdout.strip()
    return tag, not git(root, 'cat-file', '-e', f'{tag}:{MARKER}', check=False).returncode


def extract(root, tag, destination):
    """Write the tag's tracked source into destination, without running anything from it."""
    with subprocess.Popen(['git', 'archive', '--format=tar', tag], cwd=root, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE) as archive:
        with tarfile.open(fileobj=archive.stdout, mode='r|') as source:
            source.extractall(destination, filter='data')
        error = archive.stderr.read().decode(errors='replace')
    if archive.returncode:
        raise ValueError(f'git archive {tag} failed: {error.strip()}')


def segments(script):
    """Each migration's generated SQL, keyed by migration ID, in script order.

    EF writes one history row after each migration's statements, so the text before a row belongs
    to that migration. The history rows carry the EF product version, which is not migration SQL,
    and the history table preamble is EF-owned; both are left out.
    """
    script = script.lstrip('﻿').replace('\r\n', '\n')
    preamble = HISTORY_TABLE.search(script)
    start = preamble.end() if preamble else 0
    result = {}
    for row in HISTORY_ROW.finditer(script, start):
        result[row.group(1)] = script[start:row.start()].strip()
        start = row.end()
    return result


def compare(tag, shipped, current):
    """Report lines and diffs for shipped migrations the current source no longer reproduces."""
    findings = []
    last = next(reversed(shipped), None)
    for migration, sql in shipped.items():
        if migration not in current:
            findings.append(f'{migration}: shipped in {tag} but deleted or renamed.')
        elif current[migration] != sql:
            diff = list(difflib.unified_diff(sql.splitlines(), current[migration].splitlines(),
                                             f'{tag}/{migration}', f'HEAD/{migration}', lineterm='', n=2))
            shown = diff[:DIFF_LINES] + ([f'... {len(diff) - DIFF_LINES} more diff line(s)']
                                         if len(diff) > DIFF_LINES else [])
            findings.append(f'{migration}: generates different SQL than {tag}.\n' + '\n'.join(shown))
    for migration in current:
        if migration not in shipped:
            findings.append(f'{migration}: sorts before {last}, the last migration {tag} shipped, so an '
                            'upgraded database would run it out of order. Give it a later timestamp.')
    return findings


class EfCli:
    """The SDK and repository-pinned EF CLI, run against one source tree at a time."""

    def __init__(self, root):
        self.dotnet, self.environment = sdk_host(root)

    def run(self, tree, *arguments):
        result = subprocess.run([self.dotnet, *arguments], cwd=tree, env=self.environment,
                                capture_output=True, text=True)
        if result.returncode:
            output = (result.stdout + result.stderr).strip().splitlines()
            raise ValueError(f'dotnet {" ".join(arguments[:3])} failed in {tree}:\n' + '\n'.join(output[-30:]))
        return result.stdout

    def prepare(self, tree, release_source):
        self.run(tree, 'tool', 'restore')
        # A release's source is compiled only to load its migrations; analyzers newer than the release
        # are not a finding, and no build server may outlive the disposable tree.
        lenient = ['-p:TreatWarningsAsErrors=false', '--disable-build-servers'] if release_source else []
        self.run(tree, 'build', STARTUP, '--configuration', CONFIGURATION, '--nologo', '--verbosity', 'quiet',
                 *lenient)

    def ef(self, tree, *arguments):
        return self.run(tree, 'ef', *arguments, '--no-build', '--configuration', CONFIGURATION,
                        '--project', PROJECT, '--startup-project', STARTUP, '--prefix-output')

    def migrations(self, tree):
        output = self.ef(tree, 'migrations', 'list', '--no-connect', '--json')
        data = '\n'.join(line[len('data:'):].strip() for line in output.splitlines() if line.startswith('data:'))
        return [migration['id'] for migration in json.loads(data)]

    def script(self, tree, target):
        with tempfile.TemporaryDirectory(prefix='romd-migration-script-') as temporary:
            path = Path(temporary) / 'script.sql'
            self.ef(tree, 'migrations', 'script', '0', target, '--output', str(path))
            return path.read_text(encoding='utf-8-sig')


def sdk_host(root):
    """The dotnet host owning the SDK global.json pins, so version-manager shims never read a release tree."""
    environment = {**os.environ, 'DOTNET_NOLOGO': '1', 'DOTNET_CLI_TELEMETRY_OPTOUT': '1'}
    pinned = json.loads((root / 'global.json').read_text())['sdk']['version']
    listed = subprocess.run(['dotnet', '--list-sdks'], cwd=root, env=environment, capture_output=True, text=True)
    for line in listed.stdout.splitlines():
        version, _, location = line.partition(' ')
        if version == pinned:
            home = Path(location.strip('[] ')).parent
            host = home / ('dotnet.exe' if os.name == 'nt' else 'dotnet')
            if host.is_file():
                return str(host), {**environment, 'DOTNET_ROOT': str(home)}
    raise ValueError(f'the .NET SDK {pinned} pinned by global.json is not installed '
                     f'(dotnet --list-sdks: {listed.stdout.strip() or listed.stderr.strip() or "nothing"})')


def generated(cli, tree, release_source, upto=None):
    """The tree's migration IDs and the generated SQL of those up to `upto` (default: all)."""
    cli.prepare(tree, release_source)
    migrations = cli.migrations(tree)
    included = [migration for migration in migrations if upto is None or migration <= upto]
    if not included:
        return migrations, {}
    return migrations, segments(cli.script(tree, max(included)))


def verify(root, tag, cli):
    with tempfile.TemporaryDirectory(prefix='romd-shipped-migrations-') as temporary:
        tree = Path(temporary) / 'release'
        extract(root, tag, tree)
        if (tree / 'global.json').read_bytes() != (root / 'global.json').read_bytes():
            # The installed SDK is the current pin; global.json disables roll-forward.
            (tree / 'global.json').write_bytes((root / 'global.json').read_bytes())
            print(f'Shipped migrations: building {tag} with the current global.json SDK pin.')
        _, shipped = generated(cli, tree, release_source=True)
    if not shipped:
        print(f'Shipped migrations: release {tag} shipped no migrations; nothing to compare.')
        return 0
    last = next(reversed(shipped))
    migrations, current = generated(cli, root, release_source=False, upto=last)
    findings = compare(tag, shipped, current)
    if findings:
        print(f'Migrations shipped by release {tag} would no longer upgrade databases identically:', file=sys.stderr)
        for finding in findings:
            print(finding, file=sys.stderr)
        print(REMEDIATION, file=sys.stderr)
        return 1
    later = sum(migration > last for migration in migrations)
    print(f'Shipped migrations: {len(shipped)} migration(s) from release {tag} generate identical SQL; '
          f'{later} later migration(s) follow {last}.')
    return 0


def main(root=ROOT, arguments=None, cli=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--tag', help='Compare with this release tag even if its source predates the '
                                      'upgrade promise (an audit; the gate uses the most recent reachable tag).')
    args = parser.parse_args(arguments)
    try:
        tag, protected = release(root, args.tag)
        if not protected and not args.tag:
            print(f'Shipped migrations: release {tag} predates the in-place upgrade promise '
                  f'(its source has no {MARKER}); nothing to compare.')
            return 0
        return verify(root, tag, cli or EfCli(root))
    except (ValueError, OSError, tarfile.TarError) as error:
        print(f'Shipped migrations: {error}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
