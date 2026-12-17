import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadDolphinPackage } from './dolphin.mjs';
import pin from './pin.json' with { type: 'json' };

// The build context must contain only verified runtime assets. A local
// compiler workspace can also contain private discs and checkpoint data.
export function stageDolphinPackage(source, root) {
  const { assets, manifest, manifestSha256 } = loadDolphinPackage(source, pin);
  const target = join(root, 'dolphin', pin.dolphin.version);
  if (existsSync(target)) {
    if (loadDolphinPackage(target, pin).manifestSha256 !== manifestSha256) {
      throw new Error('A different build is already installed for this Dolphin version.');
    }
    return target;
  }
  mkdirSync(dirname(target), {
    recursive: true,
  });
  const temporary = mkdtempSync(join(root, 'dolphin', '.install-'));
  try {
    for (const [name, bytes] of assets) {
      const path = join(temporary, name);
      mkdirSync(dirname(path), {
        recursive: true,
      });
      writeFileSync(path, bytes, {
        flag: 'wx',
      });
    }
    const staged = join(temporary, 'dolphin', pin.dolphin.version);
    writeFileSync(join(staged, 'manifest.json'), manifest, {
      flag: 'wx',
    });
    renameSync(staged, target);
    return target;
  } finally {
    rmSync(temporary, {
      recursive: true,
      force: true,
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3)
    throw new Error('Usage: pnpm dolphin:stage <trusted-package-directory>');
  stageDolphinPackage(process.argv[2], fileURLToPath(new URL('.', import.meta.url)));
  process.stdout.write(`Installed EmulatorJS Dolphin ${pin.dolphin.version}\n`);
}
