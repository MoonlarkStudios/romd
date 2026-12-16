import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { Connect, Plugin } from 'vite';
import { DOLPHIN_PACKAGE_VERSION } from './src/dolphin';

const contentTypes: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.data': 'application/octet-stream',
  '.wasm': 'application/wasm',
};

const required = [
  'disc.js',
  'data/loader.js',
  'data/src/emulator.js',
  'data/src/GameManager.js',
  'data/compression/extract7z.js',
  'data/cores/dolphin-thread-wasm.data',
  'data/cores/reports/dolphin.json',
  'data/cores/dolphin-webgpu/host.js',
  'data/cores/dolphin-webgpu/relaxed-madd-probe.js',
];

// Snapshot a trusted local build once. No request can select a filesystem
// path or silently pick up a different build between startup and restore.
export function dolphinPackageMiddleware(directory: string): Connect.NextHandleFunction {
  const root = realpathSync(directory);
  function read(file: string) {
    const path = join(root, file);
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) {
      throw new Error('Expected a regular Dolphin asset inside the package.');
    }
    return readFileSync(path);
  }
  const { version, files } = JSON.parse(read('manifest.json').toString('utf8'));
  if (
    version !== DOLPHIN_PACKAGE_VERSION ||
    !files ||
    required.some((name) => !Object.hasOwn(files, name))
  ) {
    throw new Error('Incomplete or incompatible Dolphin package.');
  }
  const prefix = `/dolphin/${version}/`;
  const assets = new Map<string, Buffer>();
  for (const [file, sha256] of Object.entries(files)) {
    if (
      !/^(?:disc\.js|data\/(?:[\w.-]+\/)*[\w.-]+\.(?:js|css|json|data|wasm))$/.test(file) ||
      file.split('/').some((part) => part === '.' || part === '..')
    ) {
      throw new Error('Invalid Dolphin package path.');
    }
    const bytes = read(file);
    if (sha256 !== createHash('sha256').update(bytes).digest('hex')) {
      throw new Error(`Mismatched Dolphin asset ${file}.`);
    }
    assets.set(prefix + file, bytes);
  }
  return (req, res, next) => {
    const path = req.url?.split('?', 1)[0];
    if (!path?.startsWith('/dolphin/')) return next();
    const bytes = assets.get(path);
    if (!bytes || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader('Content-Type', contentTypes[extname(path)]);
    res.setHeader('Content-Length', bytes.length);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    res.end(req.method === 'HEAD' ? undefined : bytes);
  };
}

export function dolphinPackagePlugin(): Plugin {
  return {
    name: 'romd-local-dolphin-package',
    apply: 'serve',
    configureServer(server) {
      const directory = process.env.ROMD_DOLPHIN_PACKAGE;
      if (!directory)
        throw new Error('Set ROMD_DOLPHIN_PACKAGE to the trusted local package directory.');
      server.middlewares.use(dolphinPackageMiddleware(directory));
    },
  };
}
