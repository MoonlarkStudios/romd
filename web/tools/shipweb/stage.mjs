import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , option, localSource] = process.argv;
if (option !== undefined && (option !== '--from' || !localSource || process.argv.length !== 4)) {
  throw new Error('Usage: node tools/shipweb/stage.mjs [--from <ShipWeb build directory>]');
}

const pin = JSON.parse(await readFile(new URL('./pin.json', import.meta.url), 'utf8'));
const storageWarning =
  'console.warn("Couldn\'t load saved data from IndexedDB; changes won\'t persist this session.",err)';
const storageErrorHook = 'Module.romdStorageError();return';
const destination = fileURLToPath(
  new URL('../../packages/romd-player-app/public/shipweb', import.meta.url),
);
const marker = `${JSON.stringify({
  source: pin.source,
  buildRun: pin.buildRun,
})}\n`;
const ready = await readFile(join(destination, 'ready.json'), 'utf8').catch((error) => {
  if (error.code !== 'ENOENT') throw error;
});
if (ready && ready !== marker) {
  throw new Error(`Move the previously staged build from ${destination} before updating ShipWeb.`);
}
if (ready) {
  // Verify the installed files as well as the marker. Undo the one audited
  // edit before checking the identity of the installed runtime script.
  for (const [file, expectedSha256] of Object.entries(pin.sha256)) {
    const bytes = await readFile(join(destination, file));
    const original =
      file === 'soh.js' ? replaceStorageHook(bytes, storageErrorHook, storageWarning) : bytes;
    verifyHash(file, original, expectedSha256);
  }
}
if (!ready || localSource) {
  await stageFiles();
}
process.stdout.write(`ShipWeb is staged in ${destination}\n`);

async function stageFiles() {
  const staging = await mkdtemp(join(dirname(destination), '.shipweb-'));
  try {
    await mkdir(join(staging, 'yml'));
    const files = Object.entries(pin.sha256);
    for (let index = 0; index < files.length; index += 6) {
      const copies = await Promise.allSettled(
        files.slice(index, index + 6).map(async ([file, expectedSha256]) => {
          const bytes = localSource
            ? await readFile(join(localSource, file))
            : await fetchPinnedPath(file);
          verifyHash(file, bytes, expectedSha256);
          await writeFile(
            join(staging, file),
            file === 'soh.js' ? replaceStorageHook(bytes, storageWarning, storageErrorHook) : bytes,
          );
        }),
      );
      const failure = copies.find((copy) => copy.status === 'rejected');
      if (failure) throw failure.reason;
    }
    if (!ready) {
      await writeFile(join(staging, 'ready.json'), marker);
      await rename(staging, destination);
    }
  } finally {
    await rm(staging, {
      recursive: true,
      force: true,
    });
  }
}

async function fetchPinnedPath(file) {
  const response = await fetch(new URL(file, pin.assets), {
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`Could not download ShipWeb ${file} (${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}

function verifyHash(file, bytes, expected) {
  if (createHash('sha256').update(bytes).digest('hex') !== expected) {
    throw new Error(`ShipWeb checksum mismatch for ${file}`);
  }
}

function replaceStorageHook(bytes, before, after) {
  const source = bytes.toString('utf8');
  if (source.split(before).length !== 2) throw new Error('The ShipWeb startup hook has changed.');
  return Buffer.from(source.replace(before, after));
}
