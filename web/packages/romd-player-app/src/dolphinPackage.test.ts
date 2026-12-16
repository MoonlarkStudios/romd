// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { dolphinPackageMiddleware } from '../dolphinPackage';
import { DOLPHIN_PACKAGE_VERSION } from './dolphin';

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
    'disc.js',
    'data/loader.js',
    'data/src/GameManager.js',
    'data/src/emulator.js',
    'data/compression/extract7z.js',
    'data/cores/dolphin-thread-wasm.data',
    'data/cores/reports/dolphin.json',
    'data/cores/dolphin-webgpu/host.js',
    'data/cores/dolphin-webgpu/relaxed-madd-probe.js',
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
  const load = () => dolphinPackageMiddleware(directory);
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
  const handle = dolphinPackageMiddleware(directory);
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
