// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { build } from 'vite';
import { loadDolphinPackage, requiredDolphinAssets } from '../../../tools/emulatorjs/dolphin.mjs';
import approved from '../../../tools/emulatorjs/pin.json';
import { stageDolphinPackage } from '../../../tools/emulatorjs/stage.mjs';
import { dolphinPackageMiddleware, dolphinPackagePlugin } from '../dolphinPackage';
import { DOLPHIN_PACKAGE_VERSION } from './dolphin';

it('pins the approved release and refuses a self-consistent replacement', () => {
  expect(approved.dolphin.manifestSha256).toMatch(/^[a-f0-9]{64}$/);
  const { directory } = fixture();
  expect(() => loadDolphinPackage(directory, approved)).toThrow(/manifest/);
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'romd-dolphin-'));
  onTestFinished(() =>
    rmSync(directory, {
      recursive: true,
      force: true,
    }),
  );
  const files: Record<string, string> = {};
  for (const path of [
    ...requiredDolphinAssets,
    'data/compression/extract7z.js',
    'licenses/dolphin.txt',
  ]) {
    const file = join(directory, path);
    mkdirSync(dirname(file), {
      recursive: true,
    });
    writeFileSync(file, path);
    files[path] = createHash('sha256').update(path).digest('hex');
  }
  function publish(version = DOLPHIN_PACKAGE_VERSION) {
    const manifest = JSON.stringify({
      version,
      files,
    });
    writeFileSync(join(directory, 'manifest.json'), manifest);
    return {
      version: approved.version,
      dolphin: {
        version: DOLPHIN_PACKAGE_VERSION,
        manifestSha256: createHash('sha256').update(manifest).digest('hex'),
      },
    };
  }
  return {
    directory,
    files,
    pin: publish(),
    publish,
  };
}

it('declines a mismatched, incomplete, modified or out-of-package asset at startup', () => {
  const { directory, files, publish } = fixture();
  // Pin each synthetic manifest so validation reaches its contents.
  const load = () => loadDolphinPackage(directory, publish());
  expect(() => loadDolphinPackage(directory, publish('4.2.3'))).toThrow(/incompatible/);
  files['data/../outside.js'] = '0'.repeat(64);
  expect(load).toThrow(/path/);
  delete files['data/../outside.js'];
  files['disc.js'] = '0'.repeat(64);
  expect(load).toThrow(/Mismatched/);
  delete files['data/src/GameManager.js'];
  expect(load).toThrow(/Incomplete/);
});

it('serves only verified bytes on the versioned loopback route with worker isolation', async () => {
  const { directory, pin } = fixture();
  const handle = dolphinPackageMiddleware(loadDolphinPackage(directory, pin));
  writeFileSync(join(directory, 'disc.js'), 'later build');
  const server = createServer((req, res) =>
    handle(req, res, () => {
      res.writeHead(418).end();
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected local HTTP server.');
    const origin = `http://127.0.0.1:${address.port}`;
    const url = `${origin}/dolphin/${DOLPHIN_PACKAGE_VERSION}/`;
    const disc = await fetch(`${url}disc.js?cache`);
    expect(await disc.text()).toBe('disc.js');
    expect(disc.headers.get('content-type')).toBe('text/javascript');
    expect(disc.headers.get('cross-origin-embedder-policy')).toBe('credentialless');
    expect((await fetch(`${url}manifest.json`)).status).toBe(404);
    expect(
      (
        await fetch(`${url}disc.js`, {
          method: 'POST',
        })
      ).status,
    ).toBe(404);
    expect((await fetch(`${origin}/dolphin/older/disc.js`)).status).toBe(404);
    expect((await fetch(`${origin}/player-config.json`)).status).toBe(418);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('requires matching compiler, notices and release integrity before advertising a package', () => {
  const { directory, files, pin, publish } = fixture();
  expect(loadDolphinPackage(directory, pin).assets.size).toBe(Object.keys(files).length);
  writeFileSync(join(directory, 'private.sav'), 'excluded');
  expect(
    [
      ...loadDolphinPackage(directory, pin).assets.keys(),
    ].some((path) => path.endsWith('private.sav')),
  ).toBe(false);
  for (const name of [
    'data/cores/dolphin-webgpu/mounted-regions.js',
    'data/cores/dolphin-webgpu/replay.js',
    'data/cores/dolphin-webgpu/region-policy.wasm',
    'licenses/dolphin.txt',
    'sources.json',
  ]) {
    const entry = files[name];
    delete files[name];
    expect(() => loadDolphinPackage(directory, publish())).toThrow(/Incomplete/);
    expect(() => loadDolphinPackage(directory, pin)).toThrow(/manifest/);
    files[name] = entry;
  }
});

it('distinguishes a missing distribution from an explicitly broken package', () => {
  const { directory, pin } = fixture();
  const missing = join(directory, 'absent');
  expect(dolphinPackagePlugin(missing, pin)).toBeUndefined();
  expect(() => dolphinPackagePlugin(missing, pin, missing)).toThrow();
  expect(dolphinPackagePlugin(missing, pin, directory)).toBeDefined();
});

it('stages only the verified runtime and keeps already-installed versions immutable', () => {
  const { directory, files, pin, publish } = fixture();
  const root = join(directory, 'install');
  writeFileSync(join(directory, 'private.sav'), 'unlisted');
  const installed = stageDolphinPackage(directory, root, pin);
  expect(installed).toBe(join(root, 'dolphin', DOLPHIN_PACKAGE_VERSION));
  expect(existsSync(join(installed, 'private.sav'))).toBe(false);
  expect(stageDolphinPackage(directory, root, pin)).toBe(installed);
  writeFileSync(join(directory, 'disc.js'), 'changed');
  files['disc.js'] = createHash('sha256').update('changed').digest('hex');
  const replacement = publish();
  expect(() => stageDolphinPackage(directory, root, pin)).toThrow(/manifest/);
  expect(() => stageDolphinPackage(directory, root, replacement)).toThrow(/manifest/);
  expect(
    loadDolphinPackage(installed, pin)
      .assets.get(`dolphin/${DOLPHIN_PACKAGE_VERSION}/disc.js`)
      ?.toString(),
  ).toBe('disc.js');
});

it('builds only the verified snapshot and drops it again on a package-free rebuild', async () => {
  const { directory, pin, files } = fixture();
  const installed = stageDolphinPackage(directory, join(directory, 'install'), pin);
  writeFileSync(join(directory, 'index.html'), '<title>Player</title>');
  writeFileSync(join(installed, 'unlisted.js'), 'unlisted');
  const plugin = dolphinPackagePlugin(installed, pin);
  writeFileSync(join(installed, 'disc.js'), 'changed after verification');

  const config = {
    root: directory,
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
  } as const;
  await build({
    ...config,
    plugins: [
      plugin,
    ],
  });
  const output = join(directory, 'dist', 'dolphin');
  const version = join(output, pin.dolphin.version);
  expect(loadDolphinPackage(version, pin).assets.size).toBe(Object.keys(files).length);
  expect(existsSync(join(version, 'unlisted.js'))).toBe(false);

  await build({
    ...config,
    plugins: [
      dolphinPackagePlugin(join(directory, 'absent'), pin),
    ],
  });
  expect(existsSync(output)).toBe(false);
});
