import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { requiredDolphinAssets } from '../../web/tools/emulatorjs/dolphin.mjs';
import { inventory } from './frontend_inventory.mjs';

const tree = [{ name: 'romd-admin-app', dependencies: {
  '@romd/foundation': { version: 'link:../foundation', dependencies: {
    '@mantine/core': { version: '9.7.2', dependencies: { react: { version: '19.2.3' } } },
  } }, react: { version: '19.2.3' },
}, devDependencies: { vite: { version: '7.3.1' } } }];

test('installed workspace production closure includes transitive packages once and excludes build-only dependencies and local paths', () => {
  const sbom = inventory(tree, 'admin');
  assert.equal(sbom.components.length, 2);
  assert.equal(sbom.components.find((component) => component.name === '@mantine/core').purl, 'pkg:npm/%40mantine/core@9.7.2');
  assert.ok(!JSON.stringify(sbom).includes('vite'));
  assert.ok(!JSON.stringify(sbom).includes('../foundation'));
});

test('empty, mutable, wrong application and unresolved trees cannot produce a release inventory', () => {
  assert.throws(() => inventory([], 'admin'));
  assert.throws(() => inventory(tree, 'consumer'));
  assert.throws(() => inventory([{ name: 'romd-admin-app', dependencies: { react: { version: 'latest' } } }], 'admin'));
  assert.throws(() => inventory([{ name: 'romd-admin-app', dependencies: {} }], 'admin'));
});

test('dependency names cannot inject package URL delimiters while npm scopes remain separate', () => {
  const name = '@scope/package@extra?query#fragment%value';
  const sbom = inventory([{ name: 'romd-admin-app', dependencies: { [name]: { version: '1.2.3' } } }], 'admin');
  assert.equal(sbom.components[0].name, name);
  assert.equal(sbom.components[0].purl, 'pkg:npm/%40scope/package%40extra%3Fquery%23fragment%25value@1.2.3');
  assert.equal(sbom.components[0]['bom-ref'], sbom.components[0].purl);
});

const playerTree = [{ ...tree[0], name: 'romd-player-app' }];

test('player distinguishes pinned external EmulatorJS from image-carried frontend modules', () => {
  assert.throws(() => inventory(playerTree, 'player'));
  const sbom = inventory(playerTree, 'player', { schemaVersion: 2, version: '4.2.3' });
  const runtime = sbom.components.find((component) => component.name === 'EmulatorJS');
  assert.equal(runtime.scope, 'optional');
  assert.equal(runtime.properties[0].value, 'pinned-external-browser-runtime');
});

const deployment = fileURLToPath(new URL('../../deploy/player/', import.meta.url));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function imageFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'romd-player-image-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pin = { schemaVersion: 2, version: '4.2.3', cores: ['mgba', 'dolphin'], dolphin: { version: '4.2.3-3' } };
  const dist = join(root, 'dist');
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), '<script src="/assets/a.js"></script>');
  const bundle = join(dist, 'dolphin', pin.dolphin.version);
  function stage() {
    const files = {};
    for (const name of [...requiredDolphinAssets, 'data/compression/extract7z.js', 'licenses/dolphin.txt']) {
      const path = join(bundle, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, name);
      files[name] = digest(name);
    }
    const manifest = JSON.stringify({ version: pin.dolphin.version, files }) + '\n';
    writeFileSync(join(bundle, 'manifest.json'), manifest);
    pin.dolphin.manifestSha256 = digest(manifest);
    return pin.dolphin.manifestSha256;
  }
  function build() {
    writeFileSync(join(root, 'pin.json'), JSON.stringify(pin));
    execFileSync(process.execPath, [join(deployment, 'write-defaults.mjs'), 'pin.json', 'player-defaults.env',
      dist, 'image-pin.json'], { cwd: root, stdio: 'pipe' });
    return JSON.parse(readFileSync(join(root, 'image-pin.json'), 'utf8'));
  }

  // Exercise the shipped entrypoint with only the image paths relocated.
  const entrypoint = readFileSync(join(deployment, 'entrypoint.sh'), 'utf8')
    .replace('/etc/romd/player-defaults.env', './player-defaults.env')
    .replace('/usr/share/nginx/html', './dist')
    .replace('/etc/romd/default.conf.template', './default.conf.template')
    .replace('/etc/nginx/conf.d/default.conf', './default.conf');
  writeFileSync(join(root, 'default.conf.template'), readFileSync(join(deployment, 'default.conf.template')));
  function start(cores, parents = 'https://portal.example', settings = {}) {
    execFileSync('sh', ['-s'], { cwd: root, input: entrypoint, stdio: 'pipe', env: {
      PATH: process.env.PATH, ROMD_PLAYER_ALLOWED_PARENTS: parents, ROMD_PLAYER_CORES: cores,
      ...settings,
    } });
    return JSON.parse(readFileSync(join(dist, 'player-config.json'), 'utf8'));
  }
  return { root, pin, bundle, stage, build, start };
}

test('player discovery follows the built HTML across upgrades and rollbacks', (t) => {
  const { root, build, start } = imageFixture(t);
  const path = join(root, 'dist', 'index.html');
  const original = readFileSync(path);
  for (const bytes of [original, '<script src="/assets/b.js"></script>', original]) {
    writeFileSync(path, bytes);
    build();
    assert.equal(start().entrySha256, digest(bytes));
  }
  writeFileSync(path, '');
  assert.throws(build, /entry document is empty/);
});

test('without an installed Dolphin package neither the image nor an operator override can offer GameCube', (t) => {
  const { build, start } = imageFixture(t);
  const imagePin = build();
  assert.deepEqual(imagePin.cores, ['mgba']);
  assert.equal(imagePin.dolphin, undefined);
  assert.ok(!inventory(playerTree, 'player', imagePin).components.some((c) => c.name === 'dolphin-web'));
  assert.deepEqual(start().cores, ['mgba']);
  assert.equal(start(undefined, undefined, { ROMD_PLAYER_GAMECUBE_ENABLED: 'true' }).dolphinRustEnabled, undefined);
  assert.throws(() => start('dolphin'), /not in the image pin/);
  assert.throws(() => start('dolphin', undefined, { ROMD_PLAYER_GAMECUBE_ENABLED: 'false' }), /not in the image pin/);
});

test('a verified package joins the default core list, retains parent and subset limits, and carries its digest into the SBOM', (t) => {
  const { root, build, start, stage, pin } = imageFixture(t);
  const manifestSha256 = stage();
  const imagePin = build();
  assert.deepEqual(imagePin.dolphin, { version: pin.dolphin.version, manifestSha256 });
  const runtime = inventory(playerTree, 'player', imagePin).components.find((c) => c.name === 'dolphin-web');
  assert.equal(runtime.purl, 'pkg:generic/MoonlarkStudios/dolphin-web@4.2.3-3');
  assert.equal(runtime.properties.find((p) => p.name === 'romd:manifest-sha256').value, manifestSha256);
  const config = start();
  assert.deepEqual(config.cores, ['mgba', 'dolphin']);
  assert.equal(config.dolphinRustEnabled, true);
  assert.equal(config.discMedia, true);
  assert.deepEqual(config.allowedParents, ['https://portal.example']);
  const rendered = readFileSync(join(root, 'default.conf'), 'utf8');
  assert.match(rendered, /frame-ancestors https:\/\/portal\.example;/);
  assert.deepEqual(start('mgba').cores, ['mgba']);
  assert.equal(start('mgba').dolphinRustEnabled, undefined);
  assert.deepEqual(start('dolphin').cores, ['dolphin']);
  const cpp = start(undefined, undefined, { ROMD_PLAYER_DOLPHIN_RUST_ENABLED: 'false' });
  assert.deepEqual(cpp, { ...config, dolphinRustEnabled: false });
  const off = { ROMD_PLAYER_GAMECUBE_ENABLED: 'false' };
  assert.deepEqual(start(undefined, undefined, off), start('mgba'));
  assert.throws(() => start('dolphin', undefined, off), /no enabled player cores/);
  assert.throws(() => start('mgba,dolphin,dolphin', undefined, off), /duplicate/);
  for (const name of ['ROMD_PLAYER_GAMECUBE_ENABLED', 'ROMD_PLAYER_DOLPHIN_RUST_ENABLED']) {
    for (const value of ['', 'TRUE', '0', 'false ']) {
      assert.throws(() => start(undefined, undefined, { [name]: value }), /must be true or false/);
    }
  }
  assert.throws(() => start('dolphin,unknown'), /not in the image pin/);
  assert.throws(() => start('dolphin', 'https://portal.example;'), /invalid characters in ROMD_PLAYER_ALLOWED_PARENTS/);
});

test('a complete Dolphin installation requires an independently pinned manifest digest', (t) => {
  const { stage, build, pin } = imageFixture(t);
  stage();
  delete pin.dolphin.manifestSha256;
  assert.throws(build, /Dolphin manifest/);
});

test('a modified, partial, unlisted or stale package fails the image build', (t) => {
  const { stage, build, pin, bundle } = imageFixture(t);
  const expected = stage();
  pin.dolphin.manifestSha256 = '0'.repeat(64);
  assert.throws(build, /Mismatched Dolphin manifest/);
  pin.dolphin.manifestSha256 = expected;
  assert.equal(build().dolphin.manifestSha256, expected);
  const core = join(bundle, 'data/cores/dolphin-thread-wasm.data');
  writeFileSync(core, 'changed');
  assert.throws(build, /Mismatched Dolphin asset/);
  rmSync(core);
  assert.throws(build, /ENOENT/);
  stage();
  writeFileSync(join(bundle, 'leftover.js'), 'old');
  assert.throws(build, /Unexpected asset/);
  mkdirSync(join(dirname(bundle), '4.2.3-1'));
  assert.throws(build, /only the pinned/);
});

test('Dolphin release provenance is complete and survives the player inventory', () => {
  const sourceCommit = '1'.repeat(40);
  const archiveSha256 = digest('archive');
  const dolphin = { version: '4.2.3-16', manifestSha256: digest('manifest'), sourceCommit, archiveSha256 };
  const component = (overrides) => inventory(playerTree, 'player', {
    schemaVersion: 2, version: '4.2.3', cores: ['dolphin'], dolphin: { ...dolphin, ...overrides },
  }).components.find((item) => item.name === 'dolphin-web');
  const properties = Object.fromEntries(component({}).properties.map(({ name, value }) => [name, value]));
  assert.equal(properties['romd:source-commit'], sourceCommit);
  assert.equal(properties['romd:archive-sha256'], archiveSha256);
  assert.equal(properties['romd:manifest-sha256'], dolphin.manifestSha256);
  for (const patch of [{ sourceCommit: undefined }, { archiveSha256: undefined },
    { sourceCommit: 'main' }, { archiveSha256: 'short' }]) {
    assert.throws(() => component(patch), /archive and source identity/);
  }
});

test('the player inventory rejects absent, contradictory or mutable Dolphin metadata', (t) => {
  const { pin, build, stage } = imageFixture(t);
  assert.throws(() => inventory(playerTree, 'player', pin), /verified Dolphin/);
  stage();
  const installed = build();
  assert.throws(() => inventory(playerTree, 'player', { ...installed, cores: ['mgba'] }), /verified Dolphin/);
  installed.dolphin.version = 'latest';
  assert.throws(() => inventory(playerTree, 'player', installed), /verified Dolphin/);
});
