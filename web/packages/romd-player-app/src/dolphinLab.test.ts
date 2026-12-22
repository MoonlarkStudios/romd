// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { requiredDolphinAssets } from '../../../tools/emulatorjs/dolphin.mjs';
import { runtimeSelector, selectRuntime } from '../../../tools/emulatorjs/lab.mjs';
import pin from '../../../tools/emulatorjs/pin.json';
import { dolphinLab } from '../dolphinLab';
import { dolphinRuntime } from './dolphinRuntime';

const gpu = 'data/cores/dolphin-webgpu/';
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
// Stub with a memory, batch_v1 and the two permitted host imports.
const worker = Buffer.from(
  '0061736d0100000001040160000002200206726567696f6e077075626c697368000006726567696f6e04726561640000030201000503010001071502066d656d6f727902000862617463685f763100020a040102000b',
  'hex',
);

function fixture({ mismatch = false, module = worker } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dolphin-lab-'));
  onTestFinished(() =>
    rmSync(dir, {
      recursive: true,
      force: true,
    }),
  );
  const version = '4.2.3-12';
  const file = `${gpu}qualification/region-worker.wasm`;
  function publish(rust: boolean, isolated = false) {
    const stage = join(dir, 'stage');
    const files: Record<string, string> = {};
    function add(path: string, data: string | Buffer) {
      const target = join(stage, path);
      mkdirSync(dirname(target), {
        recursive: true,
      });
      writeFileSync(target, data);
      files[path] = sha(data);
    }
    for (const name of [
      ...requiredDolphinAssets,
      'data/compression/extract7z.js',
      'licenses/dolphin.txt',
    ]) {
      add(
        name,
        rust && (name === `${gpu}regions.js` || (mismatch && name === 'disc.js'))
          ? isolated
            ? 'isolated planner'
            : 'changed'
          : name,
      );
    }
    if (rust) {
      add(file, module);
      if (isolated) add(`${gpu}qualification/assembly.js`, 'assembly');
      for (const name of [
        'adapter',
        'pipeline',
        'lower',
        'relocations',
        'swap',
      ])
        add(`${gpu}qualification/${name}.js`, name);
    }
    const manifest = JSON.stringify({
      version,
      files,
    });
    writeFileSync(join(stage, 'manifest.json'), manifest);
    const directory = sha(manifest);
    renameSync(stage, join(dir, directory));
    return {
      directory,
      manifestSha256: directory,
    };
  }
  const pair = {
    schemaVersion: 1,
    developmentOnly: true,
    version,
    emulatorJsVersion: pin.version,
    stateVersion: '4.2.3-1',
    coreSha256: sha('data/cores/dolphin-thread-wasm.data'),
    baseline: publish(false),
    rust: publish(true),
    worker: {
      file,
      sha256: sha(module),
      abi: 'region.batch_v1',
    },
  };
  const update = () => writeFileSync(join(dir, 'qualification.json'), JSON.stringify(pair));
  update();
  return {
    dir,
    pair,
    publish,
    update,
  };
}

it('pins the current pair while a new worker is published and restores the approved path', () => {
  const { dir, pair, update } = fixture();
  const current = runtimeSelector(dir, pin);
  selectRuntime(dir, pin, 'baseline');
  const previous = current();
  expect(previous.identity).toBe(pair.baseline.directory);
  const candidate = selectRuntime(dir, pin, 'rust', true);
  expect(current()).toMatchObject({
    ...candidate,
    identity: pair.rust.directory,
    diagnostics: true,
  });
  expect(previous.snapshot?.assets.has(`dolphin/${pair.version}/${pair.worker.file}`)).toBe(false);
  pair.worker.abi = 'invalid';
  update();
  expect(() => selectRuntime(dir, pin, 'rust')).toThrow(/contract/);
  expect(runtimeSelector(dir, pin)().identity).toBe(candidate.identity);
  selectRuntime(dir, pin, 'release');
  expect(current()).toEqual({
    variant: 'release',
    diagnostics: false,
    version: pin.dolphin.version,
    identity: pin.dolphin.manifestSha256,
  });
  expect(dolphinRuntime).toEqual({
    lab: false,
    path: `/dolphin/${pin.dolphin.version}/`,
    presentation: {},
  });
  expect(dolphinLab(dir, pin).apply).toBe('serve');
});
it('rejects mismatched assets and incompatible modules even with correct per-file hashes', () => {
  expect(() =>
    selectRuntime(
      fixture({
        mismatch: true,
      }).dir,
      pin,
      'rust',
    ),
  ).toThrow(/shared/);
  const module = Buffer.from('0061736d01000000', 'hex');
  expect(() =>
    selectRuntime(
      fixture({
        module,
      }).dir,
      pin,
      'rust',
    ),
  ).toThrow(/ABI/);
});
it('fails closed on changed bytes, descriptor links and incompatible savestates', () => {
  const { dir, pair, update } = fixture();
  pair.stateVersion = 'unknown';
  update();
  expect(() => selectRuntime(dir, pin, 'baseline')).toThrow(/contract/);
  pair.stateVersion = '4.2.3-1';
  update();
  writeFileSync(join(dir, pair.rust.directory, pair.worker.file), 'bad worker');
  expect(() => selectRuntime(dir, pin, 'rust')).toThrow(/asset/);
  symlinkSync(join(dir, 'qualification.json'), join(dir, 'active.json'));
  expect(() => runtimeSelector(dir, pin)()).toThrow(/regular/);
});

it('keeps worker assembly separate from the verified inline control', () => {
  const { dir, pair, publish } = fixture();
  expect(() => selectRuntime(dir, pin, 'rust-inline')).toThrow(/inline/);
  const workerPair = {
    ...pair,
    assembly: 'worker',
    inline: pair.rust,
    rust: publish(true, true),
  };
  const put = (value: unknown) =>
    writeFileSync(join(dir, 'qualification.json'), JSON.stringify(value));
  put(workerPair);
  expect(selectRuntime(dir, pin, 'rust').identity).toBe(workerPair.rust.directory);
  expect(selectRuntime(dir, pin, 'rust-inline').identity).toBe(workerPair.inline.directory);
  put({
    ...workerPair,
    assembly: undefined,
  });
  expect(() => selectRuntime(dir, pin, 'rust')).toThrow(/shared/);
  put({
    ...workerPair,
    rust: pair.rust,
  });
  expect(() => selectRuntime(dir, pin, 'rust')).toThrow(/shared/);
  expect(() => selectRuntime(dir, pin, 'rust-inline')).toThrow(/shared/);
  put({
    ...workerPair,
    inline: pair.baseline,
  });
  expect(() => selectRuntime(dir, pin, 'rust')).toThrow(/identical/);
  put({
    ...workerPair,
    assembly: 'unknown',
  });
  expect(() => selectRuntime(dir, pin, 'rust')).toThrow(/contract/);
});
it('keeps late imports pinned across switches and never serves unselected local paths', async () => {
  const { dir, pair } = fixture();
  const select = (variant: string) => selectRuntime(dir, pin, variant);
  const first = select('baseline');
  const vite = await createViteServer({
    configFile: false,
    root: dir,
    publicDir: false,
    logLevel: 'silent',
    server: {
      middlewareMode: true,
      watch: null,
      hmr: false,
    },
    optimizeDeps: {
      noDiscovery: true,
    },
    plugins: [
      dolphinLab(dir, pin),
    ],
  });
  const server = createServer(vite.middlewares);
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a local HTTP server.');
    const base = `http://127.0.0.1:${address.port}/dolphin/lab/`;
    const url = (id: string, file: string) => `${base}${id}/${file}`;
    const html = () => vite.transformIndexHtml('/', '<html><head></head><body></body></html>');
    expect(await html()).toContain(`baseline:${pair.version}:${first.identity}:0`);
    expect((await fetch(url(pair.rust.directory, pair.worker.file))).status).toBe(404);
    const second = select('rust');
    expect(await html()).toContain(`rust:${pair.version}:${second.identity}:0`);
    const asset = await fetch(url(second.identity, pair.worker.file));
    expect(asset.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(asset.headers.get('cache-control')).toBe('no-store');
    expect(Buffer.from(await asset.arrayBuffer())).toEqual(worker);
    select('release');
    expect(await html()).toContain(`release:${pin.dolphin.version}:`);
    const planner = `${gpu}regions.js`;
    expect(await (await fetch(url(first.identity, planner))).text()).toBe(planner);
    expect(await (await fetch(url(second.identity, planner))).text()).toBe('changed');
    expect((await fetch(url(first.identity, pair.worker.file))).status).toBe(404);
    expect((await fetch(url(first.identity, 'active.json'))).status).toBe(404);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await vite.close();
  }
});
