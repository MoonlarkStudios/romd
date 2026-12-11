import { parseBindingLayout } from '@romd/player-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountBindings, controlSystems } from './account';
import {
  acceptLegacy,
  controlAccount,
  controlProfile,
  editControls,
  gameOverrides,
  inheritControls,
  readControls,
  saveControls,
} from './profiles';

const game = (key: string, id: string, account = 'account') =>
  controlProfile(account, key, {
    id,
    name: `Game ${id}`,
  });
const first = game('nes', 'one');
const second = game('nes', 'two');
const keyChange = (code: number) =>
  ({
    action: 'map',
    player: 0,
    id: 8,
    input: {
      kind: 'key',
      code,
    },
  }) as const;

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('browser control profiles', () => {
  it('inherits system edits, freezes an independent game copy and rejoins the latest system layout', () => {
    const original = accountBindings('nes', readControls(first)).layout;
    const firstEdit = editControls(first, readControls(first), original, keyChange(75));
    expect(readControls(second).layout).toEqual(firstEdit.layout);
    expect(firstEdit.layout?.[0][0]).toEqual({
      id: 8,
      code: 75,
      pad: {
        kind: 'button',
        index: 0,
      },
    });
    const copy = saveControls(second, firstEdit.layout, true);
    const custom = editControls(second, copy, copy.layout ?? [], keyChange(76));
    expect(readControls(first).layout).toEqual(firstEdit.layout);
    const updated = editControls(first, firstEdit, firstEdit.layout ?? [], keyChange(77));
    expect(readControls(second).layout).toEqual(custom.layout);
    expect(gameOverrides(first).map((item) => item.id)).toEqual([
      'two',
    ]);
    expect(inheritControls(second)).toMatchObject({
      layout: updated.layout,
      override: false,
      saved: true,
    });
    expect(gameOverrides(first)).toEqual([]);
    expect(readControls(second).importLegacy).toBe(false);
    editControls(first, updated, updated.layout ?? [], {
      action: 'reset',
    });
    expect(readControls(second).layout).toBeNull();
  });

  it('isolates systems sharing a core, different accounts and server installations', async () => {
    const account = await controlAccount('server', 'user');
    const profile = game('gb', 'a', account);
    const layout = accountBindings('gb', readControls(profile)).layout;
    saveControls(profile, layout, false);
    expect(readControls(game('gb', 'b', account)).layout).toEqual(layout);
    expect(readControls(game('gbc', 'a', account)).layout).toBeNull();
    expect(
      readControls(game('gb', 'a', await controlAccount('server', 'other'))).layout,
    ).toBeNull();
    expect(readControls(game('gb', 'a', await controlAccount('other', 'user'))).layout).toBeNull();
    expect(account).not.toContain('user');
  });

  it('adopts old custom controls once without promoting them to the system', () => {
    const defaults = accountBindings('nes', readControls(first)).layout;
    const old = structuredClone(defaults);
    old[0][0].code = 80;
    const imported = acceptLegacy(first, readControls(first), old);
    expect(imported.override).toBe(true);
    expect(readControls(second).layout).toBeNull();
    acceptLegacy(second, readControls(second));
    expect(gameOverrides(second)).toHaveLength(1);
    inheritControls(first);
    expect(acceptLegacy(first, readControls(first), old)).toMatchObject({
      override: false,
      layout: null,
    });
  });

  it('distinguishes an intentionally blank game from inheritance and leaves other players alone', () => {
    const layout = accountBindings('nes', readControls(first)).layout;
    const blank = editControls(first, saveControls(first, layout, true), layout, {
      action: 'clear',
    });
    const edited = editControls(first, blank, blank.layout ?? [], {
      action: 'map',
      player: 3,
      id: 8,
      input: {
        kind: 'axis',
        index: 2,
        direction: -1,
      },
    });
    expect(edited.layout?.[0][0]).toEqual({
      id: 8,
      code: null,
      pad: null,
    });
    expect(edited.layout?.[3][0].pad).toEqual({
      kind: 'axis',
      index: 2,
      direction: -1,
    });
    expect(readControls(first).override).toBe(true);
    expect(readControls(second).layout).toBeNull();
  });

  it('keeps old Genesis mappings by ID when editing a different button in account settings', () => {
    const profile = game('genesis', 'test');
    const legacy = Array.from(
      {
        length: 4,
      },
      () => [
        {
          id: 12,
          code: 71,
          pad: null,
        },
        {
          id: 8,
          code: 65,
          pad: null,
        },
        {
          id: 1,
          code: 72,
          pad: null,
        },
      ],
    );
    const selection = saveControls(profile, legacy, true);
    const account = accountBindings('genesis', selection);
    expect(account.players[0].rows.find((row) => row.name === 'A')?.key).toBe('H');
    expect(account.players[0].rows.find((row) => row.name === 'C')?.key).toBe('A');
    editControls(profile, selection, account.layout, keyChange(75));
    const saved = readControls(profile).layout;
    expect(saved?.[0].find((row) => row.id === 8)?.code).toBe(75);
    expect(saved?.[0].find((row) => row.id === 1)?.code).toBe(72);
    expect(saved?.[0].find((row) => row.id === 12)).toEqual(legacy[0][0]);
    expect(saved?.[1].find((row) => row.id === 8)).toEqual(legacy[1][1]);
  });

  it('rejects corrupted mappings and never reports a failed write as saved', () => {
    localStorage.setItem(first.system, '{"bad":true}');
    expect(readControls(first).issue).toBe('storage');
    vi.mocked(localStorage.setItem).mockImplementationOnce(() => {
      throw new Error('full');
    });
    const next = saveControls(second, accountBindings('nes', readControls(second)).layout, true);
    expect(next.issue).toBe('storage');
    expect(next.saved).toBeFalsy();
  });

  it('offers a valid default layout before launching every supported system', () => {
    for (const { key } of controlSystems) {
      const { layout, players } = accountBindings(key, readControls(game(key, 'fresh')));
      expect(parseBindingLayout(layout)).toEqual(layout);
      expect(players[0].rows.every((row) => row.name.length > 0)).toBe(true);
      expect(players[3].rows.every((row) => !row.key && !row.pad)).toBe(true);
    }
  });
});
