// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadDolphinPackage, requiredDolphinAssets } from '../../../tools/emulatorjs/dolphin.mjs';
import pin from '../../../tools/emulatorjs/pin.json';
import { stageDolphinPackage } from '../../../tools/emulatorjs/stage.mjs';
import { dolphinPackageMiddleware, dolphinPackagePlugin } from '../dolphinPackage';
import { DOLPHIN_PACKAGE_VERSION } from './dolphin';

// This suite builds tiny synthetic releases. Keep their hashes independent
// of the approved private build and exercise the real pin separately.
vi.mock('../../../tools/emulatorjs/pin.json', async (importOriginal) => {
  const { default: actual } = await importOriginal<{
    default: typeof pin;
  }>();
  return {
    default: {
      ...actual,
      dolphin: {
        version: actual.dolphin.version,
      },
    },
  };
});

it('pins the approved release and refuses a self-consistent replacement', async () => {
  const { default: approved } = await vi.importActual<{
    default: typeof pin;
  }>('../../../tools/emulatorjs/pin.json');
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
    writeFileSync(
      join(directory, 'manifest.json'),
      JSON.stringify({
        version,
        files,
      }),
    );
  }
  publish();
  return {
    directory,
    files,
    publish,
  };
}

it('declines a mismatched, incomplete, modified or out-of-package asset at startup', () => {
  const { directory, files, publish } = fixture();
  const load = () => loadDolphinPackage(directory, pin);
  publish('4.2.3');
  expect(load).toThrow(/incompatible/);
  files['data/../outside.js'] = '0'.repeat(64);
  publish();
  expect(load).toThrow(/path/);
  delete files['data/../outside.js'];
  files['disc.js'] = '0'.repeat(64);
  publish();
  expect(load).toThrow(/Mismatched/);
  delete files['data/src/GameManager.js'];
  publish();
  expect(load).toThrow(/Incomplete/);
});

it('serves only verified bytes on the versioned loopback route with worker isolation', async () => {
  const { directory } = fixture();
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
  const { directory, files, publish } = fixture();
  const { manifestSha256 } = loadDolphinPackage(directory, pin);
  const locked = {
    ...pin,
    dolphin: {
      ...pin.dolphin,
      manifestSha256,
    },
  };
  expect(loadDolphinPackage(directory, locked).assets.size).toBe(Object.keys(files).length);
  writeFileSync(join(directory, 'private.sav'), 'excluded');
  expect(
    [
      ...loadDolphinPackage(directory, locked).assets.keys(),
    ].some((path) => path.endsWith('private.sav')),
  ).toBe(false);
  for (const name of [
    'data/cores/dolphin-webgpu/mounted-regions.js',
    'data/cores/dolphin-webgpu/region-policy.wasm',
    'licenses/dolphin.txt',
    'sources.json',
  ]) {
    const entry = files[name];
    delete files[name];
    publish();
    expect(() => loadDolphinPackage(directory, pin)).toThrow(/Incomplete/);
    expect(() => loadDolphinPackage(directory, locked)).toThrow(/manifest/);
    files[name] = entry;
  }
});

it('distinguishes a missing distribution from an explicitly broken package', () => {
  const { directory } = fixture();
  const missing = join(directory, 'absent');
  expect(dolphinPackagePlugin(missing)).toBeUndefined();
  expect(() => dolphinPackagePlugin(missing, missing)).toThrow();
  expect(dolphinPackagePlugin(missing, directory)).toBeDefined();
});

it('stages only the verified runtime and keeps already-installed versions immutable', () => {
  const { directory, files, publish } = fixture();
  const root = join(directory, 'install');
  writeFileSync(join(directory, 'private.sav'), 'unlisted');
  const installed = stageDolphinPackage(directory, root);
  expect(installed).toBe(join(root, 'dolphin', DOLPHIN_PACKAGE_VERSION));
  expect(existsSync(join(installed, 'private.sav'))).toBe(false);
  expect(stageDolphinPackage(directory, root)).toBe(installed);
  writeFileSync(join(directory, 'disc.js'), 'changed');
  files['disc.js'] = createHash('sha256').update('changed').digest('hex');
  publish();
  expect(() => stageDolphinPackage(directory, root)).toThrow(/different build/);
  expect(
    loadDolphinPackage(installed, pin)
      .assets.get(`dolphin/${DOLPHIN_PACKAGE_VERSION}/disc.js`)
      ?.toString(),
  ).toBe('disc.js');
});
