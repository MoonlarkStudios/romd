// Release-only requirements. Legacy lab snapshots have a separate, development-only
// worker contract and must not qualify as the packaged browser player.
const gpu = 'data/cores/dolphin-webgpu/';
export const requiredReleaseAssets = [
  'devices/aot-assembler-worker.js',
  'devices/aot-compiler-worker.js',
  'devices/aot-orchestrator.js',
  'devices/aot-plan-worker.js',
  'translation-pacing.js',
  'region-warmup.js',
  'region-compiler.js',
  'compiler/index.js',
  'compiler/batch.js',
  'compiler/direct/index.js',
  'compiler/direct/emit.js',
  'compiler/region-worker.wasm',
  'compiler/paired-worker.wasm',
].map((file) => gpu + file);

export function requireDolphinReleasePin(pin) {
  const { version, archiveSha256, manifestSha256, sourceCommit } = pin.dolphin ?? {};
  if (
    pin.schemaVersion !== 2 ||
    !Array.isArray(pin.cores) ||
    !pin.cores.includes('dolphin') ||
    typeof version !== 'string' ||
    !/^\d+\.\d+\.\d+-\d+$/.test(version) ||
    !version.startsWith(`${pin.version}-`) ||
    !/^[a-f0-9]{64}$/.test(archiveSha256) ||
    !/^[a-f0-9]{64}$/.test(manifestSha256) ||
    !/^[a-f0-9]{40}$/.test(sourceCommit)
  ) {
    throw new Error('Missing or invalid Dolphin release pin.');
  }
}

function checkModule(bytes, imports, functions) {
  const module = new WebAssembly.Module(bytes);
  const actualImports = WebAssembly.Module.imports(module);
  const exports = WebAssembly.Module.exports(module);
  if (
    actualImports.length !== imports.length ||
    !imports.every((key) =>
      actualImports.some(
        (entry) => entry.kind === 'function' && `${entry.module}.${entry.name}` === key,
      ),
    ) ||
    !exports.some((entry) => entry.kind === 'memory' && entry.name === 'memory') ||
    exports.some(
      (entry) =>
        entry.kind !== 'function' &&
        !(entry.kind === 'memory' && entry.name === 'memory') &&
        !(entry.kind === 'global' && (entry.name === '__heap_base' || entry.name === '__data_end')),
    ) ||
    exports.filter((entry) => entry.kind === 'function').length !== functions.length ||
    !functions.every((name) =>
      exports.some((entry) => entry.kind === 'function' && entry.name === name),
    )
  ) {
    throw new Error('Incompatible Dolphin compiler ABI.');
  }
}

export function verifyDolphinRelease(assets, prefix, pin) {
  requireDolphinReleasePin(pin);
  const read = (file) => assets.get(prefix + file);
  if (
    requiredReleaseAssets.some((name) => !read(name)?.length) ||
    assets
      .keys()
      .some(
        (name) =>
          name.startsWith(`${prefix}${gpu}qualification/`) ||
          name.startsWith(`${prefix}data/compression/`),
      ) ||
    read('data/src/socket.io.min.js') ||
    read('data/src/shaders.js')
  ) {
    throw new Error('Incomplete or incompatible Dolphin release package.');
  }
  const { components, licenses } = JSON.parse(read('sources.json'));
  if (components?.['dolphin-web']?.commit !== pin.dolphin.sourceCommit) {
    throw new Error('Mismatched Dolphin source commit.');
  }
  const notices = assets
    .keys()
    .filter((name) => name.startsWith(`${prefix}licenses/`))
    .toArray();
  if (
    !Array.isArray(licenses) ||
    [
      'nipplejs',
      'ibxm',
      'yxml',
    ].some((name) => !read(`licenses/${name}.txt`)?.length) ||
    licenses.length !== notices.length ||
    new Set(licenses).size !== licenses.length ||
    notices.some(
      (name) => !licenses.includes(name.slice(prefix.length)) || !assets.get(name).length,
    )
  ) {
    throw new Error('Mismatched Dolphin license notices.');
  }
  checkModule(
    read(`${gpu}region-policy.wasm`),
    [],
    [
      'region_bytes',
    ],
  );
  checkModule(
    read(`${gpu}compiler/region-worker.wasm`),
    [
      'region.publish',
      'region.read',
    ],
    [
      'batch_v1',
    ],
  );
  checkModule(
    read(`${gpu}compiler/paired-worker.wasm`),
    [
      'census.read',
      'census.sites',
      'guard.read',
      'guard.publish',
    ],
    [
      'paired_body_v1',
      'paired_slot_v1',
    ],
  );
}
