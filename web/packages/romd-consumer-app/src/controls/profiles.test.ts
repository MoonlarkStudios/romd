import { parseBindingLayout } from '@romd/player-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountBindings, controlSystems } from './account';
import { shortcutKey } from './emulatorjs/actions';
import {
  acceptLegacy,
  controlAccount,
  controlProfile,
  editControls,
  gameOverrides,
  inheritControls,
  playbackLayout,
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

  it('keeps shortcuts independent of all system and game edits, resets and clears', () => {
    const global = controlProfile('account', shortcutKey);
    const defaults = readControls(global);
    const keys = accountBindings(shortcutKey, defaults).layout;
    const hardware = accountBindings('nes', readControls(first)).layout;
    const hotkey = editControls(global, defaults, keys, {
      ...keyChange(79),
      id: 24,
    });
    const combined = playbackLayout(readControls(first), hotkey);
    expect(combined?.[0].find((row) => row.id === 24)?.code).toBe(79);
    const session = hardware.map((rows, i) => [
      ...rows,
      ...(combined?.[i] ?? []),
    ]);
    const system = editControls(first, readControls(first), session, keyChange(80));
    const gameCopy = saveControls(first, session, true);
    expect(gameCopy.layout).toEqual(hardware);
    expect(system.layout?.flat().every((row) => row.id < 24)).toBe(true);
    const cleared = editControls(first, gameCopy, session, {
      action: 'clear',
    });
    expect(cleared.layout?.flat().every((row) => row.code === null && row.pad === null)).toBe(true);
    const reset = editControls(first, cleared, session, {
      action: 'reset',
    });
    const snes = game('snes', 'second');
    for (const controls of [
      system,
      cleared,
      reset,
      readControls(snes),
      inheritControls(first),
    ]) {
      expect(
        playbackLayout(controls, readControls(global))?.[0].find((row) => row.id === 24)?.code,
      ).toBe(79);
    }
    const noKeys = editControls(global, hotkey, session, {
      action: 'clear',
    });
    expect(noKeys.layout?.flat().every((row) => row.id >= 24 && !row.code && !row.pad)).toBe(true);
    expect(readControls(first).layout).toEqual(system.layout);
    expect(readControls(controlProfile('other', shortcutKey)).layout).toBeNull();
    expect(
      editControls(global, noKeys, session, {
        action: 'reset',
      }).layout,
    ).toEqual(keys);
  });

  it('preserves older per-game hotkeys until a shared set is saved and never promotes them implicitly', () => {
    const global = controlProfile('account', shortcutKey);
    const defaults = accountBindings(shortcutKey, readControls(global)).layout;
    const old = accountBindings('nes', readControls(first)).layout.map((rows, i) => [
      ...rows,
      ...structuredClone(defaults[i]),
    ]);
    const shortcut = old[0].find((row) => row.id === 24);
    if (!shortcut) throw new Error('Missing shortcut');
    shortcut.code = 70;
    const imported = acceptLegacy(first, readControls(first), old);
    const changed = editControls(first, imported, old, {
      action: 'reset',
    });
    expect(playbackLayout(changed, readControls(global))?.[0][0].code).toBe(70);
    expect(playbackLayout(readControls(second), readControls(global))).toBeNull();
    const shared = editControls(global, readControls(global), defaults, {
      action: 'reset',
    });
    expect(playbackLayout(readControls(first), shared)).toEqual(defaults);
  });

  it('keeps shortcuts missing from a core report and clears them on an explicit shortcut clear', () => {
    const global = controlProfile('account', shortcutKey);
    const defaults = accountBindings(shortcutKey, readControls(global)).layout;
    const previous = editControls(global, readControls(global), defaults, {
      ...keyChange(73),
      id: 29,
    });
    const partial = defaults.map((rows) => rows.filter((row) => row.id === 24));
    const changed = editControls(global, previous, partial, {
      ...keyChange(80),
      id: 24,
    });
    expect(changed.layout?.[0].find((row) => row.id === 29)?.code).toBe(73);
    const cleared = editControls(global, changed, partial, {
      action: 'clear',
    });
    expect(cleared.layout?.[0].find((row) => row.id === 29)?.code).toBeNull();
    expect(readControls(global).layout).toEqual(cleared.layout);
  });

  it('saves a signed stick pair together and keeps both keys and other players intact', () => {
    const profile = game('n64', 'race');
    const selection = readControls(profile);
    const defaults = accountBindings('n64', selection).layout;
    const input = {
      kind: 'axis',
      index: 3,
      direction: 1,
    } as const;
    const mapped = editControls(profile, selection, defaults, {
      action: 'axis',
      player: 0,
      id: 19,
      input,
    });
    expect(mapped.layout?.[0].find((row) => row.id === 19)).toEqual({
      id: 19,
      code: 84,
      pad: input,
    });
    expect(mapped.layout?.[0].find((row) => row.id === 18)).toEqual({
      id: 18,
      code: 71,
      pad: {
        ...input,
        direction: -1,
      },
    });
    expect(mapped.layout?.slice(1)).toEqual(defaults.slice(1));
    const single = editControls(profile, mapped, mapped.layout ?? [], {
      action: 'map',
      player: 0,
      id: 18,
      input: null,
    });
    expect(single.layout?.[0].find((row) => row.id === 19)?.pad).toEqual(input);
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
