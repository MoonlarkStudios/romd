// Development only. A local operator publishes the selection, and Vite
// captures it for each new document. No URL or portal message selects code.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadDolphinPackage } from './dolphin.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const digest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const gpu = 'data/cores/dolphin-webgpu/';
const extra = [
  'adapter.js',
  'lower.js',
  'pipeline.js',
  'relocations.js',
  'swap.js',
  'region-worker.wasm',
].map((name) => `${gpu}qualification/${name}`);

function read(root, name) {
  const file = join(root, name);
  if (realpathSync(file) !== file || !lstatSync(file).isFile()) {
    throw new Error('Expected a regular local Dolphin descriptor.');
  }
  return readFileSync(file);
}

function validatePair(root, pin, pair) {
  if (
    pair?.schemaVersion !== 1 ||
    pair.developmentOnly !== true ||
    (pair.assembly !== undefined && pair.assembly !== 'worker') ||
    pair.version !== '4.2.3-12' ||
    pair.emulatorJsVersion !== pin.version ||
    pair.stateVersion !== '4.2.3-1' ||
    !digest(pair.coreSha256) ||
    pair.worker?.abi !== 'region.batch_v1' ||
    pair.worker.file !== extra.at(-1) ||
    !digest(pair.worker.sha256)
  )
    throw new Error('Incompatible Dolphin development contract.');

  function snapshot(member) {
    if (!digest(member?.manifestSha256) || member.manifestSha256 !== member.directory) {
      throw new Error('Expected an immutable Dolphin build identity.');
    }
    const directory = join(root, member.directory);
    if (realpathSync(directory) !== directory) throw new Error('Dolphin build must be local.');
    return loadDolphinPackage(directory, {
      version: pin.version,
      dolphin: {
        version: pair.version,
        manifestSha256: member.manifestSha256,
      },
    });
  }

  const baseline = snapshot(pair.baseline);
  const rust = snapshot(pair.rust);
  const a = JSON.parse(baseline.manifest).files;
  const b = JSON.parse(rust.manifest).files;
  const planner = `${gpu}regions.js`;
  const extras =
    pair.assembly === 'worker'
      ? [
          ...extra,
          `${gpu}qualification/assembly.js`,
        ]
      : extra;
  if (
    a['data/cores/dolphin-thread-wasm.data'] !== pair.coreSha256 ||
    a[planner] === b[planner] ||
    !b[planner] ||
    Object.keys(a).some(
      (key) => key.startsWith(`${gpu}qualification/`) || (key !== planner && a[key] !== b[key]),
    ) ||
    Object.keys(b).some((key) => !Object.hasOwn(a, key) && !extras.includes(key)) ||
    extras.some((key) => !Object.hasOwn(b, key)) ||
    b[pair.worker.file] !== pair.worker.sha256
  )
    throw new Error('Dolphin controls disagree on shared runtime assets.');
  if (pair.assembly === 'worker') {
    const inline = JSON.parse(snapshot(pair.inline).manifest).files;
    const helper = `${gpu}qualification/assembly.js`;
    if (
      Object.hasOwn(inline, helper) ||
      !inline[planner] ||
      inline[planner] === b[planner] ||
      inline[planner] === a[planner] ||
      Object.keys(b).length !== Object.keys(inline).length + 1 ||
      Object.keys(b).some((name) => name !== planner && name !== helper && b[name] !== inline[name])
    )
      throw new Error('Dolphin assembly controls must use identical compiler assets.');
  }
  const bytes = rust.assets.get(`dolphin/${pair.version}/${pair.worker.file}`);
  const module = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(module);
  const exports = WebAssembly.Module.exports(module);
  if (
    imports.length !== 2 ||
    ![
      'read',
      'publish',
    ].every((name) =>
      imports.some((e) => e.module === 'region' && e.kind === 'function' && e.name === name),
    ) ||
    !exports.some((e) => e.kind === 'memory' && e.name === 'memory') ||
    !exports.some((e) => e.kind === 'function' && e.name === 'batch_v1')
  ) {
    throw new Error('Incompatible Dolphin worker ABI.');
  }
  return {
    baseline,
    rust,
  };
}

function open(root, pin, selection) {
  const { variant, diagnostics, pair } = selection;
  if (
    typeof diagnostics !== 'boolean' ||
    ![
      'release',
      'rust',
      'baseline',
    ].includes(variant)
  ) {
    throw new Error('Unknown Dolphin development selection.');
  }
  if (variant === 'release') {
    return {
      variant,
      diagnostics,
      version: pin.dolphin.version,
      identity: pin.dolphin.manifestSha256,
    };
  }
  const snapshot = validatePair(root, pin, pair)[variant];
  return {
    variant,
    diagnostics,
    version: pair.version,
    identity: snapshot.manifestSha256,
    snapshot,
  };
}

export function selectRuntime(directory, pin, request, diagnostics = false) {
  const root = realpathSync(directory);
  const variant = request === 'rust-inline' ? 'rust' : request;
  const selection = {
    variant,
    diagnostics,
  };
  if (variant !== 'release') selection.pair = JSON.parse(read(root, 'qualification.json'));
  if (request === 'rust-inline') {
    const { assembly, inline, ...pair } = selection.pair;
    if (assembly !== 'worker' || !inline) throw new Error('Missing inline assembly control.');
    // Validate the full experiment before projecting the standalone inline pair.
    validatePair(root, pin, selection.pair);
    selection.pair = {
      ...pair,
      rust: inline,
    };
  }
  const { version, identity } = open(root, pin, selection);
  // Pin the full descriptor, so publishing the next build never changes a running session.
  const file = join(root, `.selection-${randomUUID()}`);
  writeFileSync(file, JSON.stringify(selection), {
    flag: 'wx',
    mode: 0o600,
  });
  renameSync(file, join(root, 'active.json'));
  return {
    variant,
    version,
    identity,
    diagnostics,
  };
}

export function runtimeSelector(directory, pin) {
  if (!isAbsolute(directory)) throw new Error('Expected an absolute Dolphin lab directory.');
  const root = realpathSync(directory);
  let key, current;
  return () => {
    const bytes = read(root, 'active.json');
    const next = sha256(bytes);
    if (key !== next) {
      current = open(root, pin, JSON.parse(bytes));
      key = next;
    }
    return current;
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [directory, variant, flag] = process.argv.slice(2);
  if (!directory || !variant || process.argv.length > 5 || (flag && flag !== '--diagnostics')) {
    throw new Error('Expected LAB_DIRECTORY release|baseline|rust|rust-inline [--diagnostics]');
  }
  const pin = JSON.parse(readFileSync(new URL('./pin.json', import.meta.url)));
  process.stdout.write(
    `${JSON.stringify(selectRuntime(directory, pin, variant, flag === '--diagnostics'))}\n`,
  );
}
