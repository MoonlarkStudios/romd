import type { Plugin } from 'vite';
import type { DolphinPin } from '../../tools/emulatorjs/dolphin.mjs';
import { runtimeSelector } from '../../tools/emulatorjs/lab.mjs';
import { dolphinPackageMiddleware } from './dolphinPackage';

// A reload picks up the CLI's atomic selection. Every module, worker and
// late dynamic import in this document keeps its original content address.
export function dolphinLab(directory: string, pin: DolphinPin): Plugin {
  const select = runtimeSelector(directory, pin);
  const handlers = new Map<string, ReturnType<typeof dolphinPackageMiddleware>>();
  const moduleId = '\0romd-dolphin-development';
  function activate() {
    const { variant, version, identity, diagnostics, snapshot } = select();
    if (snapshot && !handlers.has(identity)) {
      const prefix = `dolphin/${version}/`;
      const assets = new Map<string, Buffer>();
      for (const [path, bytes] of snapshot.assets) {
        if (!path.startsWith(prefix)) throw new Error('Mismatched Dolphin asset path.');
        assets.set(`dolphin/lab/${identity}/${path.slice(prefix.length)}`, bytes);
      }
      handlers.set(
        identity,
        dolphinPackageMiddleware({
          ...snapshot,
          assets,
        }),
      );
      // Evicted pages fail closed on a late request. Never serve newer
      // bytes to an older page or grow memory on every Rust rebuild.
      const oldest = handlers.keys().next().value;
      if (handlers.size > 4 && oldest) handlers.delete(oldest);
    }
    return [
      variant,
      version,
      identity,
      Number(diagnostics),
    ].join(':');
  }
  activate();
  return {
    name: 'romd-dolphin-development',
    apply: 'serve',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === './dolphinRuntime' && importer?.endsWith('/src/dolphin.ts')) {
        return moduleId;
      }
    },
    load(id) {
      if (id !== moduleId) return;
      return `
        const meta = document.querySelector('meta[name="romd-dolphin"]');
        const [variant,version,identity,diagnostics] = meta.content.split(':');
        export const dolphinRuntime = {
          lab: true,
          path: variant === 'release' ? '/dolphin/' + version + '/' : '/dolphin/lab/' + identity + '/',
          presentation: diagnostics === '1' ? {diagnostics:true} : {},
        };
      `;
    },
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: {
            name: 'romd-dolphin',
            content: activate(),
          },
          injectTo: 'head-prepend',
        },
      ];
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?', 1)[0];
        if (!path?.startsWith('/dolphin/lab/')) return next();
        const serve = handlers.get(path.split('/')[3]);
        if (serve) return serve(req, res, next);
        res.statusCode = 404;
        res.end();
      });
    },
  };
}
