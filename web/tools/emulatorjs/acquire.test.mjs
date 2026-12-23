import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { acquireDolphinPackage } from './acquire.mjs';
import { loadDolphinPackage, requiredDolphinAssets } from './dolphin.mjs';
import { requiredReleaseAssets } from './release.mjs';

const version = '4.2.3-16';
const name = `dolphin-web-${version}.tar.gz`;
const gpu = 'data/cores/dolphin-webgpu/';
const sourceCommit = 'a'.repeat(40);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const defaults = fileURLToPath(
  new URL('../../../deploy/player/write-defaults.mjs', import.meta.url),
);

// Tiny valid modules with the requested import/export names. All stubs use
// one void function type, one memory, and single-byte section lengths.
function wasm(imports, functions) {
  const raw = (...values) => Buffer.from(values);
  const name = (value) => raw(value.length, ...Buffer.from(value));
  const section = (id, ...values) => raw(id, values.length, ...values);
  return Buffer.concat([
    raw(0, 97, 115, 109, 1, 0, 0, 0),
    section(1, 1, 96, 0, 0),
    section(
      2,
      imports.length,
      ...imports.flatMap((key) => {
        const [module, symbol] = key.split('.');
        return Array.from(raw(...name(module), ...name(symbol), 0, 0));
      }),
    ),
    section(3, 1, 0),
    section(5, 1, 0, 1),
    section(
      7,
      functions.length + 1,
      ...name('memory'),
      2,
      0,
      ...functions.flatMap((symbol) => Array.from(raw(...name(symbol), 0, imports.length))),
    ),
    section(10, 1, 2, 0, 11),
  ]);
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dolphin-acquire-'));
  writeFileSync(join(root, 'index.html'), '<html></html>');
  t.after(() =>
    rmSync(root, {
      recursive: true,
      force: true,
    }),
  );
  const source = join(root, 'source');
  const path = join(root, 'artifacts', name);
  mkdirSync(dirname(path));
  const contents = new Map(
    [
      ...requiredDolphinAssets,
      ...requiredReleaseAssets,
      'licenses/dolphin.txt',
      'licenses/nipplejs.txt',
      'licenses/ibxm.txt',
      'licenses/yxml.txt',
    ].map((path) => [
      path,
      path,
    ]),
  );
  contents.set(
    'sources.json',
    JSON.stringify({
      licenses: [
        'licenses/dolphin.txt',
        'licenses/nipplejs.txt',
        'licenses/ibxm.txt',
        'licenses/yxml.txt',
      ],
      components: {
        'dolphin-web': {
          commit: sourceCommit,
        },
      },
    }),
  );
  contents.set(
    `${gpu}region-policy.wasm`,
    wasm(
      [],
      [
        'region_bytes',
      ],
    ),
  );
  contents.set(
    `${gpu}compiler/region-worker.wasm`,
    wasm(
      [
        'region.read',
        'region.publish',
      ],
      [
        'batch_v1',
      ],
    ),
  );
  contents.set(
    `${gpu}compiler/paired-worker.wasm`,
    wasm(
      [
        'guard.read',
        'guard.publish',
        'census.read',
        'census.sites',
      ],
      [
        'paired_slot_v1',
        'paired_body_v1',
      ],
    ),
  );
  function manifest() {
    const files = {};
    for (const [file, bytes] of contents) {
      const target = join(source, file);
      mkdirSync(dirname(target), {
        recursive: true,
      });
      writeFileSync(target, bytes);
      files[file] = sha(bytes);
    }
    const json = JSON.stringify({
      version,
      files,
    });
    writeFileSync(join(source, 'manifest.json'), json);
    return {
      schemaVersion: 2,
      version: '4.2.3',
      cores: [
        'mgba',
        'dolphin',
      ],
      dolphin: {
        version,
        sourceCommit,
        manifestSha256: sha(json),
        archiveSha256: '0'.repeat(64),
      },
    };
  }
  function archive(...extra) {
    const pin = manifest();
    const bytes = gzipSync(
      execFileSync(
        'tar',
        [
          '-cf',
          '-',
          'manifest.json',
          ...contents.keys(),
          ...extra,
        ],
        {
          cwd: source,
        },
      ),
    );
    writeFileSync(path, bytes);
    pin.dolphin.archiveSha256 = sha(bytes);
    return pin;
  }
  function image(pin) {
    writeFileSync(join(root, 'pin.json'), JSON.stringify(pin));
    execFileSync(
      process.execPath,
      [
        defaults,
        'pin.json',
        'defaults.env',
        root,
        'image.json',
        '--require-dolphin',
      ],
      {
        cwd: root,
        stdio: 'pipe',
      },
    );
    return JSON.parse(readFileSync(join(root, 'image.json')));
  }
  return {
    root,
    path,
    source,
    contents,
    manifest,
    archive,
    image,
  };
}

test('release builds require a complete pin, an authenticated archive and a matching player distribution', async (t) => {
  const { root, path, archive, image } = fixture(t);
  const pin = archive();
  const legacy = structuredClone(pin);
  delete legacy.dolphin.archiveSha256;
  await assert.rejects(acquireDolphinPackage(root, legacy), /release pin/);
  assert.throws(() => image(legacy), /release pin/);
  assert.throws(() => image(pin), /requires the pinned/);
  const installed = await acquireDolphinPackage(root, pin);
  assert.equal(await acquireDolphinPackage(root, pin), installed);
  assert.deepEqual(image(pin), pin);
  writeFileSync(join(installed, gpu, 'compiler/region-worker.wasm'), 'stale');
  assert.throws(() => image(pin), /Mismatched Dolphin asset/);
  await assert.rejects(acquireDolphinPackage(root, pin), /Mismatched Dolphin asset/);
  writeFileSync(path, 'not an archive');
  await assert.rejects(acquireDolphinPackage(root, pin), /Mismatched Dolphin archive/);
});

test('missing archives require a versioned URL and downloads still require the exact digest', async (t) => {
  const { root, path, archive } = fixture(t);
  const pin = archive();
  const bytes = readFileSync(path);
  rmSync(path);
  await assert.rejects(acquireDolphinPackage(root, pin), /No published/);
  pin.dolphin.archiveUrl = `https://github.com/MoonlarkStudios/dolphin-web/releases/download/latest/${name}`;
  await assert.rejects(acquireDolphinPackage(root, pin), /release URL/);
  pin.dolphin.archiveUrl = pin.dolphin.archiveUrl.replace('/latest/', `/v${version}/`);
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    url,
    body: [
      bytes,
    ],
  }));
  await assert.rejects(
    acquireDolphinPackage(root, {
      ...pin,
      dolphin: {
        ...pin.dolphin,
        archiveSha256: '0'.repeat(64),
      },
    }),
    /Mismatched Dolphin archive/,
  );
  assert.equal(await acquireDolphinPackage(root, pin), join(root, 'dolphin', version));
  assert.equal(fetch.mock.calls[1].arguments[0], pin.dolphin.archiveUrl);
});

test('a pinned tarball cannot add links, duplicate members or unlisted files', async (t) => {
  const { source, root, archive } = fixture(t);
  await assert.rejects(acquireDolphinPackage(root, archive('disc.js')), /archive members/);
  symlinkSync('loader.js', join(source, 'data/alias.js'));
  await assert.rejects(acquireDolphinPackage(root, archive('data/alias.js')), /archive members/);
  writeFileSync(join(source, 'data/unlisted.js'), 'extra');
  await assert.rejects(acquireDolphinPackage(root, archive('data/unlisted.js')), /Unlisted file/);
  assert.equal(existsSync(join(root, 'dolphin')), false);
});

test('the source index and the nonempty license files in the manifest must match exactly', (t) => {
  const { source, contents, manifest } = fixture(t);
  const load = () => loadDolphinPackage(source, manifest());
  const index = JSON.parse(contents.get('sources.json'));
  contents.set('licenses/extra.txt', 'notice');
  assert.throws(load, /license notices/);
  index.licenses.push('licenses/dolphin.txt');
  contents.set('sources.json', JSON.stringify(index));
  assert.throws(load, /license notices/);
  index.licenses[index.licenses.length - 1] = 'licenses/extra.txt';
  contents.set('sources.json', JSON.stringify(index));
  load();
  contents.set('licenses/extra.txt', '');
  assert.throws(load, /license notices/);
  contents.delete('licenses/extra.txt');
  assert.throws(load, /license notices/);
});

test('a self-consistent manifest cannot omit a required worker or mix in lab, stale or diagnostic modules', (t) => {
  const { source, contents, manifest } = fixture(t);
  const load = () => loadDolphinPackage(source, manifest());
  for (const file of [
    ...requiredReleaseAssets,
    `${gpu}region-policy.wasm`,
  ]) {
    const original = contents.get(file);
    contents.delete(file);
    assert.throws(load, /Incomplete/, file);
    contents.set(file, original);
  }
  const replay = `${gpu}replay.js`;
  const worker = contents.get(replay);
  contents.set(replay, '');
  assert.throws(load, /Incomplete Dolphin asset/);
  contents.set(replay, worker);
  const lab = `${gpu}qualification/adapter.js`;
  contents.set(lab, 'dev');
  assert.throws(load, /incompatible/);
  contents.delete(lab);
  for (const name of [
    'data/compression/extract7z.js',
    'data/src/socket.io.min.js',
    'data/src/shaders.js',
  ]) {
    contents.set(name, 'unapproved');
    assert.throws(load, /incompatible/);
    contents.delete(name);
  }
  const pin = manifest();
  pin.dolphin.sourceCommit = 'b'.repeat(40);
  assert.throws(() => loadDolphinPackage(source, pin), /source commit/);
  contents.set(
    `${gpu}compiler/region-worker.wasm`,
    wasm(
      [
        'region.read',
        'region.publish',
      ],
      [
        'batch_v1',
        'probe',
      ],
    ),
  );
  assert.throws(load, /compiler ABI/);
  contents.set(
    `${gpu}compiler/region-worker.wasm`,
    wasm(
      [
        'guard.publish',
        'region.read',
      ],
      [
        'batch_v1',
      ],
    ),
  );
  assert.throws(load, /compiler ABI/);
});
