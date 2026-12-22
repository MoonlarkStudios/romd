export const requiredDolphinAssets: readonly string[];
export function isDolphinAssetPath(file: string): boolean;

export interface DolphinPin {
  version: string;
  schemaVersion?: number;
  cores?: readonly string[];
  dolphin: {
    version: string;
    manifestSha256: string;
    sourceCommit?: string;
    archiveSha256?: string;
    archiveUrl?: string;
    sourceUrl?: string;
    sourceBytes?: number;
    sourceSha256?: string;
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
