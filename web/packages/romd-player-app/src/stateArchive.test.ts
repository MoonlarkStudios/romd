// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { packState, unpackState } from './stateArchive';

describe('state archive', () => {
  it('packs a state smaller and unpacks the same bytes', async () => {
    const state = new Uint8Array(64 * 1024).map((_, index) => (index % 512 < 500 ? 0 : index));
    const packed = await packState(state);
    expect(packed.byteLength).toBeLessThan(state.byteLength / 4);
    expect(await unpackState(packed)).toEqual(state);
  });
});
