import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { isDolphinAssetPath } from './dolphin.mjs';
import releasePin from './pin.json' with { type: 'json' };
import { requireDolphinReleasePin } from './release.mjs';
import { stageDolphinPackage } from './stage.mjs';

const archiveLimit = 128 * 1024 * 1024;
const releases = 'https://github.com/MoonlarkStudios/dolphin-web/releases/download/';

// A local rehearsal uses the same pinned archive as CI. A corrupt local file
// must never silently fall back to another source.
async function readArchive(root, { version, archiveUrl }) {
  const name = `dolphin-web-${version}.tar.gz`;
  const path = join(root, 'artifacts', name);
  const local = lstatSync(path, {
    throwIfNoEntry: false,
  });
  if (local) {
    if (!local.isFile() || local.size > archiveLimit) {
      throw new Error('Invalid local Dolphin archive.');
    }
    return readFileSync(path);
  }
  if (!archiveUrl) {
    throw new Error(`Missing artifacts/${name}. No published Dolphin archive is pinned.`);
  }
  const tag = archiveUrl.slice(releases.length, -name.length - 1);
  if (
    !/^[\w.-]+$/.test(tag) ||
    !tag.endsWith(version) ||
    archiveUrl !== `${releases}${tag}/${name}`
  ) {
    throw new Error('Invalid Dolphin release URL.');
  }
  const response = await fetch(archiveUrl, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok || !response.body || !response.url.startsWith('https://')) {
    throw new Error(`Cannot acquire Dolphin release (HTTP ${response.status}).`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > archiveLimit) throw new Error('Oversized Dolphin archive.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function extractArchive(bytes, directory) {
  // Inspect the exact authenticated bytes we extract. No links, duplicate
  // members, alternate roots, or unlisted files may enter the build.
  const input = gunzipSync(bytes, {
    maxOutputLength: 2 * archiveLimit,
  });
  const tar = (mode) =>
    execFileSync(
      'tar',
      [
        mode,
        '-',
      ],
      {
        cwd: directory,
        env: {
          PATH: process.env.PATH,
          LC_ALL: 'C',
        },
        input,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
      },
    );
  const names = tar('-tf').trimEnd().split('\n');
  const details = tar('-tvf').trimEnd().split('\n');
  if (
    !names.includes('manifest.json') ||
    names.length !== new Set(names).size ||
    names.some((name) => name !== 'manifest.json' && !isDolphinAssetPath(name)) ||
    details.length !== names.length ||
    details.some((line) => !line.startsWith('-'))
  ) {
    throw new Error('Invalid Dolphin archive members.');
  }
  tar('-xf');
  const { files } = JSON.parse(readFileSync(join(directory, 'manifest.json')));
  if (names.some((name) => name !== 'manifest.json' && !Object.hasOwn(files, name))) {
    throw new Error('Unlisted file in Dolphin archive.');
  }
}

export async function acquireDolphinPackage(root, pin) {
  requireDolphinReleasePin(pin);
  const bytes = await readArchive(root, pin.dolphin);
  if (createHash('sha256').update(bytes).digest('hex') !== pin.dolphin.archiveSha256) {
    throw new Error('Mismatched Dolphin archive.');
  }
  const temporary = mkdtempSync(join(tmpdir(), 'romd-dolphin-'));
  try {
    extractArchive(bytes, temporary);
    return stageDolphinPackage(temporary, root, pin);
  } finally {
    rmSync(temporary, {
      recursive: true,
      force: true,
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw new Error('Usage: pnpm dolphin:acquire');
  await acquireDolphinPackage(fileURLToPath(new URL('.', import.meta.url)), releasePin);
  process.stdout.write(`Verified EmulatorJS Dolphin ${releasePin.dolphin.version}\n`);
}
