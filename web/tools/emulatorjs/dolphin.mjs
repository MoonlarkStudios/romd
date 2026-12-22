import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { verifyDolphinRelease } from './release.mjs';

export const requiredDolphinAssets = [
  'disc.js',
  'sources.json',
  'data/loader.js',
  'data/src/emulator.js',
  'data/src/GameManager.js',
  'data/src/compression.js',
  'data/src/nipplejs.js',
  'data/cores/dolphin-thread-wasm.data',
  'data/cores/reports/dolphin.json',
  'data/cores/dolphin-webgpu/host.js',
  'data/cores/dolphin-webgpu/replay.js',
  'data/cores/dolphin-webgpu/relaxed-madd-probe.js',
  'data/cores/dolphin-webgpu/mounted-regions.js',
  'data/cores/dolphin-webgpu/region-volume.js',
  'data/cores/dolphin-webgpu/region-planner.js',
  'data/cores/dolphin-webgpu/regions.js',
  'data/cores/dolphin-webgpu/region-queue.js',
  'data/cores/dolphin-webgpu/region-session.js',
  'data/cores/dolphin-webgpu/region-policy.wasm',
];

const license = /^licenses\/[a-z0-9-]+\.txt$/;
const runtime =
  /^(?:disc\.js|sources\.json|data\/(?:[\w.-]+\/)*[\w.-]+\.(?:js|css|json|data|wasm))$/;

export function isDolphinAssetPath(file) {
  return (
    (runtime.test(file) || license.test(file)) &&
    !file.split('/').some((part) => part === '.' || part === '..')
  );
}

// Both Vite and the image build consume this snapshot. No request can
// select a filesystem path or pick up a different build after startup.
export function loadDolphinPackage(directory, pin) {
  const { version: expectedVersion, manifestSha256: expectedDigest } = pin.dolphin;
  const release = 'sourceCommit' in pin.dolphin || 'archiveSha256' in pin.dolphin;
  const required = release
    ? requiredDolphinAssets
    : [
        ...requiredDolphinAssets,
        'data/compression/extract7z.js',
      ];
  if (
    !/^\d+\.\d+\.\d+-\d+$/.test(expectedVersion) ||
    !expectedVersion.startsWith(`${pin.version}-`)
  ) {
    throw new Error('Invalid Dolphin version pin.');
  }
  const prefix = `dolphin/${expectedVersion}/`;
  const root = realpathSync(directory);
  function read(file) {
    const path = join(root, file);
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) {
      throw new Error('Expected a regular Dolphin asset inside the package.');
    }
    return readFileSync(path);
  }
  const manifest = read('manifest.json');
  const manifestSha256 = createHash('sha256').update(manifest).digest('hex');
  if (manifestSha256 !== expectedDigest) {
    throw new Error('Mismatched Dolphin manifest.');
  }
  const { version, files } = JSON.parse(manifest.toString('utf8'));
  if (
    version !== expectedVersion ||
    !files ||
    required.some((name) => !Object.hasOwn(files, name)) ||
    !Object.keys(files).some((name) => license.test(name))
  ) {
    throw new Error('Incomplete or incompatible Dolphin package.');
  }
  const assets = new Map();
  for (const [file, sha256] of Object.entries(files)) {
    if (!isDolphinAssetPath(file)) {
      throw new Error('Invalid Dolphin package path.');
    }
    const bytes = read(file);
    if (!bytes.length && required.includes(file)) {
      throw new Error(`Incomplete Dolphin asset ${file}.`);
    }
    if (sha256 !== createHash('sha256').update(bytes).digest('hex')) {
      throw new Error(`Mismatched Dolphin asset ${file}.`);
    }
    assets.set(prefix + file, bytes);
  }
  if (release) {
    verifyDolphinRelease(assets, prefix, pin);
  }
  return {
    assets,
    manifest,
    manifestSha256,
  };
}
