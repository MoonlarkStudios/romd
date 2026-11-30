#!/usr/bin/env python3
"""Fail when a stable Consumer API operation changes incompatibly since the most recent release.

The compatibility gate of docs/decisions/consumer-api-stability.md, "Guardrails". Compares the
committed consumer-v1 snapshot with the one at the most recent release tag reachable from HEAD,
scoped to the operations that release published as stable. Requires the mise-pinned oasdiff and
a checkout with release tags.
"""
import argparse
import copy
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
SCHEMA_PATH = 'web/schemas/consumer-v1.json'
TIER = 'x-stability'
METHODS = ('get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace')
# Where oasdiff's default severity differs from "Incompatible And Compatible Changes" in the
# record: removing an optional response member is incompatible, and adding a response enum value
# is compatible. oasdiff's format takes no comments, so the file is written per run.
SEVERITY_LEVELS = ('response-optional-property-removed err\n'
                   'response-property-enum-value-added info\n')
REMEDIATION = ('Remediation: keep the stable operation compatible, or mark the affected operation, '
               'parameter or member deprecated in one release and change it in a later boundary release '
               '(docs/decisions/consumer-api-stability.md, "Compatibility Promise").')


def published(root):
    """The most recent release tag reachable from HEAD and the consumer document at it, if any."""
    tag = subprocess.run(['git', 'describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', 'HEAD'],
                         cwd=root, capture_output=True, text=True)
    if tag.returncode:
        raise ValueError('no release tag is reachable from HEAD; fetch tags and full history '
                         '(git fetch --tags, and --unshallow for a shallow clone)')
    name = tag.stdout.strip()
    document = subprocess.run(['git', 'show', f'{name}:{SCHEMA_PATH}'], cwd=root, capture_output=True)
    return name, None if document.returncode else json.loads(document.stdout)


def stable_operations(document):
    return {(path, method) for path, item in document.get('paths', {}).items()
            for method in METHODS if item.get(method, {}).get(TIER) == 'stable'}


def scoped(document, operations):
    """The document with only the given operations; components and security stay for resolution."""
    paths = {path for path, _ in operations}
    result = copy.deepcopy(document)
    result['paths'] = {path: {key: value for key, value in item.items()
                              if key not in METHODS or (path, key) in operations}
                       for path, item in result.get('paths', {}).items() if path in paths}
    return result


def without_deprecated_optional_members(node):
    """Drop optional members marked deprecated, so their later removal compares as compatible.

    oasdiff exempts deprecated operations, parameters and required members itself. It has no such
    exemption for an optional response member once its removal is raised to an error.
    """
    if isinstance(node, list):
        return [without_deprecated_optional_members(item) for item in node]
    if not isinstance(node, dict):
        return node
    result = {key: without_deprecated_optional_members(value) for key, value in node.items()}
    if isinstance(result.get('properties'), dict):
        required = node.get('required', [])
        result['properties'] = {name: member for name, member in result['properties'].items()
                                if name in required
                                or not (isinstance(member, dict) and member.get('deprecated') is True)}
    return result


def demoted(base, head, operations):
    """Stable operations that returned to experimental without a published deprecation."""
    result = []
    for path, method in sorted(operations):
        revised = head.get('paths', {}).get(path, {}).get(method)
        if (revised is not None and revised.get(TIER) != 'stable'
                and base['paths'][path][method].get('deprecated') is not True):
            result.append(f'{method.upper()} {path}')
    return result


def compare(base, head, oasdiff):
    """Run oasdiff over two documents; returns one line per breaking change."""
    with tempfile.TemporaryDirectory(prefix='romd-consumer-api-') as temporary:
        directory = Path(temporary)
        (directory / 'published.json').write_text(json.dumps(base))
        (directory / 'committed.json').write_text(json.dumps(head))
        (directory / 'severity-levels.txt').write_text(SEVERITY_LEVELS)
        result = subprocess.run([*oasdiff, 'breaking', 'published.json', 'committed.json', '--format', 'json',
                                 '--severity-levels', 'severity-levels.txt', '--allow-external-refs=false'],
                                cwd=directory, capture_output=True, text=True)
    # Parse the report instead of trusting an exit code, so a failing launcher is never a finding.
    try:
        changes = json.loads(result.stdout) if result.returncode == 0 else None
    except json.JSONDecodeError:
        changes = None
    if not isinstance(changes, list):
        raise ValueError(f'oasdiff failed (exit {result.returncode}):\n{(result.stdout + result.stderr).strip()}')
    return [f'{change["operation"]} {change["path"]}: {change["text"]} [{change["id"]}]' for change in changes]


def incompatibilities(base, head, oasdiff):
    """Incompatible changes between a published document and a committed one, as report lines."""
    operations = stable_operations(base)
    if not operations:
        return []
    changes = compare(without_deprecated_optional_members(scoped(base, operations)),
                      scoped(head, operations), oasdiff)
    return [f'{operation} returned to experimental' for operation in demoted(base, head, operations)] + changes


def smoke_document():
    item = {'type': 'object', 'required': ['id'],
            'properties': {'id': {'type': 'string'}, 'note': {'type': ['null', 'string']},
                           'state': {'type': 'string', 'enum': ['ready']}}}
    ok = {'description': 'OK', 'content': {'application/json': {'schema': {'$ref': '#/components/schemas/Item'}}}}
    stable = {TIER: 'stable', 'responses': {'200': ok},
              'parameters': [{'name': 'filter', 'in': 'query', 'schema': {'type': 'string'}}]}
    return {'openapi': '3.1.1', 'info': {'title': 'smoke', 'version': '1'},
            'paths': {'/stable': {'get': stable},
                      '/experimental': {'get': {TIER: 'experimental', 'responses': {'200': {'description': 'OK'}}}}},
            'components': {'schemas': {'Item': item}}}


def smoke_cases():
    """(change, incompatible, edit) over a published and a committed copy of the smoke document."""
    def operation(document):
        return document['paths']['/stable']['get']

    def item(document):
        return document['components']['schemas']['Item']

    def remove_member(name):
        def edit(document):
            del item(document)['properties'][name]
            item(document)['required'] = [member for member in item(document)['required'] if member != name]
        return edit

    def deprecate_then(mark, change):
        return lambda base, head: (mark(base), mark(head), change(head))

    def committed(change):
        return lambda base, head: change(head)

    return [
        ('no change', False, committed(lambda d: None)),
        ('remove stable operation', True, committed(lambda d: d['paths'].pop('/stable'))),
        ('remove required response member', True, committed(remove_member('id'))),
        ('remove optional response member', True, committed(remove_member('note'))),
        ('change response member type', True, committed(lambda d: item(d)['properties'].update(id={'type': 'integer'}))),
        ('make response member nullable', True,
         committed(lambda d: item(d)['properties'].update(id={'type': ['null', 'string']}))),
        ('add required parameter', True, committed(lambda d: operation(d)['parameters'].append(
            {'name': 'device', 'in': 'query', 'required': True, 'schema': {'type': 'string'}}))),
        ('remove parameter', True, committed(lambda d: operation(d)['parameters'].clear())),
        ('change success status', True,
         committed(lambda d: operation(d)['responses'].update({'201': operation(d)['responses'].pop('200')}))),
        ('return stable operation to experimental', True, committed(lambda d: operation(d).update({TIER: 'experimental'}))),
        ('add response member', False, committed(lambda d: item(d)['properties'].update(added={'type': 'string'}))),
        ('add response enum value', False, committed(lambda d: item(d)['properties']['state']['enum'].append('queued'))),
        ('add optional parameter', False, committed(lambda d: operation(d)['parameters'].append(
            {'name': 'device', 'in': 'query', 'schema': {'type': 'string'}}))),
        ('remove experimental operation', False, committed(lambda d: d['paths'].pop('/experimental'))),
        ('remove deprecated stable operation', False,
         deprecate_then(lambda d: operation(d).update(deprecated=True), lambda d: d['paths'].pop('/stable'))),
        ('remove deprecated optional response member', False,
         deprecate_then(lambda d: item(d)['properties']['note'].update(deprecated=True), remove_member('note'))),
        ('remove deprecated parameter', False,
         deprecate_then(lambda d: operation(d)['parameters'][0].update(deprecated=True),
                        lambda d: operation(d)['parameters'].clear())),
    ]


def smoke_test(oasdiff):
    """Prove the installed oasdiff classifies the record's changes as the gate expects."""
    wrong = []
    cases = smoke_cases()
    for change, incompatible, edit in cases:
        base, head = smoke_document(), smoke_document()
        edit(base, head)
        found = incompatibilities(base, head, oasdiff)
        if bool(found) != incompatible:
            wrong.append(f'{change}: expected {"incompatible" if incompatible else "compatible"}; '
                         f'report: {found or "none"}')
    for line in wrong:
        print(line, file=sys.stderr)
    if not wrong:
        print(f'Consumer API compatibility smoke passed: oasdiff classified {len(cases)} changes as expected.')
    return 1 if wrong else 0


def verify(root, oasdiff):
    tag, base = published(root)
    operations = stable_operations(base) if base else set()
    if not operations:
        print(f'Consumer API compatibility: release {tag} published no stable operations; nothing to compare.')
        return 0
    found = incompatibilities(base, json.loads((root / SCHEMA_PATH).read_text()), oasdiff)
    if found:
        print(f'Incompatible change to a stable Consumer API operation since release {tag}:', file=sys.stderr)
        for line in found:
            print(line, file=sys.stderr)
        print(REMEDIATION, file=sys.stderr)
        return 1
    print(f'Consumer API compatibility: {len(operations)} stable operation(s) from release {tag} are compatible.')
    return 0


def main(root=ROOT, oasdiff=None, arguments=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--smoke-test', action='store_true',
                        help='Exercise the installed oasdiff on disposable fixtures instead of comparing.')
    args = parser.parse_args(arguments)
    if oasdiff is None:
        executable = shutil.which('oasdiff')
        if not executable:
            print('Consumer API compatibility: oasdiff is not on PATH; run mise install, then use mise run '
                  'or mise exec (the pin is in .mise.toml).', file=sys.stderr)
            return 2
        oasdiff = [executable]
    try:
        return smoke_test(oasdiff) if args.smoke_test else verify(root, oasdiff)
    except (ValueError, OSError) as error:
        print(f'Consumer API compatibility: {error}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
