import type { DolphinPin,loadDolphinPackage } from './dolphin.mjs';

export interface Selection {
  variant: 'release' | 'baseline' | 'rust';
  version:string;
  identity:string;
  diagnostics:boolean;
}
export function selectRuntime(directory:string,pin:DolphinPin,variant:string,diagnostics?:boolean):Selection;
export function runtimeSelector(directory:string,pin:DolphinPin):()=>Selection & {
  snapshot?:ReturnType<typeof loadDolphinPackage>;
};
