export const requiredDolphinAssets: readonly string[];

export function loadDolphinPackage(
  directory: string,
  pin: { version: string; dolphin: { version: string; manifestSha256?: string } },
): {
  assets: Map<string, Buffer>;
  manifest: Buffer;
  manifestSha256: string;
};
