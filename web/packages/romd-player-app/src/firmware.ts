import type { FirmwareSpec } from '@romd/player-protocol';

function mountFirmware(spec: FirmwareSpec, bios: Blob, files: Record<string, Blob>) {
  for (const path of spec.paths) files[path] = bios;
}

// 4.2.3 reads the externalFiles object by reference on Start, after local selection.
export function createExternalFiles(
  spec: FirmwareSpec,
  bios: Blob | undefined,
  signal: AbortSignal,
): Record<string, Blob> {
  const files: Record<string, Blob> = {};
  if (signal.aborted) return files;
  if (bios) mountFirmware(spec, bios, files);
  signal.addEventListener(
    'abort',
    () => {
      for (const path of Object.keys(files)) delete files[path];
    },
    {
      once: true,
    },
  );
  return files;
}

export function requestLocalFirmware(
  spec: FirmwareSpec,
  start: HTMLElement,
  files: Record<string, Blob>,
  signal: AbortSignal,
  onReady: () => void,
): HTMLInputElement | undefined {
  if (signal.aborted) return;
  const document = start.ownerDocument;

  const label = document.createElement('label');
  label.className = 'romd-firmware';
  label.textContent = `${spec.label} (${spec.bytes / 1024} KiB, this session only)`;
  const input = document.createElement('input');
  input.type = 'file';
  const error = document.createElement('span');
  error.setAttribute('role', 'alert');
  label.append(input, error);
  start.replaceWith(label);
  signal.addEventListener(
    'abort',
    () => {
      label.remove();
    },
    {
      once: true,
    },
  );

  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (!file || signal.aborted) return;
    if (file.size !== spec.bytes) {
      error.textContent = `Choose a BIOS file of exactly ${spec.bytes.toLocaleString('en-US')} bytes.`;
      input.value = '';
      return;
    }
    mountFirmware(spec, file.slice(), files);
    input.value = '';
    label.replaceWith(start);
    onReady();
    start.focus();
  });
  return input;
}
