import { existsSync } from 'node:fs';
import { extname } from 'node:path';
import type { Connect, Plugin } from 'vite';
import { loadDolphinPackage } from '../../tools/emulatorjs/dolphin.mjs';
import pin from '../../tools/emulatorjs/pin.json';

const contentTypes: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.data': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain',
};

type DolphinPackage = ReturnType<typeof loadDolphinPackage>;

export function dolphinPackageMiddleware({ assets }: DolphinPackage): Connect.NextHandleFunction {
  return (req, res, next) => {
    const path = req.url?.split('?', 1)[0];
    if (!path?.startsWith('/dolphin/')) return next();
    const bytes = assets.get(path.slice(1));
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

export function dolphinPackagePlugin(directory: string, override?: string): Plugin | undefined {
  // An explicitly supplied build must exist. Public checkouts without a
  // staged package can still run all of the upstream CDN cores.
  if (!override && !existsSync(directory)) return;
  const snapshot = loadDolphinPackage(override || directory, pin);
  return {
    name: 'romd-dolphin-package',
    configureServer(server) {
      server.middlewares.use(dolphinPackageMiddleware(snapshot));
    },
    generateBundle() {
      for (const [fileName, source] of snapshot.assets) {
        this.emitFile({
          type: 'asset',
          fileName,
          source,
        });
      }
      this.emitFile({
        type: 'asset',
        fileName: `dolphin/${pin.dolphin.version}/manifest.json`,
        source: snapshot.manifest,
      });
    },
  };
}
