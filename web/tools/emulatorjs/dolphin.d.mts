export const requiredDolphinAssets: readonly string[];

export interface DolphinPin {
  version: string;
  dolphin: {
    version: string;
    manifestSha256: string;
  };
}

export function loadDolphinPackage(
  directory: string,
  pin: DolphinPin,
): {
  assets: Map<string, Buffer>;
  manifest: Buffer;
  manifestSha256: string;
};
