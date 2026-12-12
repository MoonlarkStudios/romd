import { systemKeys } from '@romd/foundation/catalog';
import type { BindingRow } from '@romd/player-protocol';
import { describe, expect, it } from 'vitest';
import catalog from '../../../../../../reference-data/controls/layouts.json';
import { accountBindings, controlSystems } from '../account';
import { emulatorGroups, groupBindings, shortcutKey } from './actions';

const input = (id: number, name: string): BindingRow => ({
  id,
  name,
  key: 'K',
  pad: null,
});

describe('console layouts', () => {
  it('resolves unique groups and actions for canonical systems without browser action IDs', () => {
    expect(catalog.schemaVersion).toBe(1);
    for (const [system, keys] of Object.entries(catalog.systems)) {
      expect(Object.values(systemKeys)).toContain(system);
      expect(new Set(keys).size).toBe(keys.length);
      const actions = keys.flatMap((key) => {
        const group = catalog.groups[key as keyof typeof catalog.groups];
        expect(group.label.trim()).not.toBe('');
        expect(group.actions.length).toBeGreaterThan(0);
        return group.actions;
      });
      expect(new Set(actions).size).toBe(actions.length);
      for (const action of actions)
        expect(catalog.actions[action as keyof typeof catalog.actions].trim()).not.toBe('');
    }
  });

  it.each(
    controlSystems,
  )('matches account and live controls for $name regardless of report order or language', ({
    key,
  }) => {
    const { players } = accountBindings(key, {
      layout: null,
      override: false,
      importLegacy: false,
    });
    expect(emulatorGroups(key).length).toBeGreaterThan(1);
    for (const { rows } of players) {
      const raw = rows
        .map((row) => ({
          ...row,
          name: 'Localized runtime label',
        }))
        .reverse();
      const groups = groupBindings(key, raw);
      expect(groups.map((group) => group.label)).not.toContain('Player shortcuts');
      expect(rows.every((row) => row.id < 24)).toBe(true);
      expect(groups.flatMap((group) => group.rows)).toEqual(rows);
    }
  });

  it('only includes hotkeys in the shortcuts editor, even for unidentified hardware', () => {
    const rows = [
      input(24, 'Quick save'),
      input(0, 'Game button'),
    ];
    for (const system of [
      'unknown',
      'nes',
      'n64',
    ])
      expect(
        groupBindings(system, rows).flatMap((group) => group.rows.map((row) => row.id)),
      ).toEqual([
        0,
      ]);
    expect(groupBindings(shortcutKey, rows)).toEqual([
      {
        label: 'Player shortcuts',
        rows: [
          input(24, 'Quick save state'),
        ],
      },
    ]);
  });

  it('translates Genesis Plus GX by ID and omits generic stick and extra trigger rows', () => {
    const generic = [
      'B',
      'Y',
      'SELECT',
      'START',
      'UP',
      'DOWN',
      'LEFT',
      'RIGHT',
      'A',
      'X',
      'L',
      'R',
      'L2',
      'R2',
      'L3',
      'R3',
    ];
    const rows = Array.from(
      {
        length: 24,
      },
      (_, id) => input(id, generic[id] ?? 'Stick'),
    );
    const groups = groupBindings('genesis', rows);
    expect(groups.map((group) => group.label)).toEqual([
      'Buttons',
      'D-pad',
    ]);
    expect(
      Object.fromEntries(
        groups[0].rows.map((row) => [
          row.name,
          row.id,
        ]),
      ),
    ).toEqual({
      A: 1,
      B: 0,
      C: 8,
      X: 10,
      Y: 9,
      Z: 11,
      Start: 3,
      Mode: 2,
    });
    expect(rows[8].name).toEqual('A');
    expect(
      groupBindings('gg', [
        rows[8],
      ])[0].rows[0].name,
    ).toBe('Button 2');
    expect(
      groupBindings('snes', [
        rows[8],
      ])[0].rows[0].name,
    ).toBe('A');
  });

  it('separates N64 C buttons, stick, trigger and D-pad, showing only available actions', () => {
    const groups = groupBindings(
      'N64',
      [
        12,
        4,
        23,
        19,
        0,
        1,
      ].map((id) => input(id, 'raw')),
    );
    expect(
      Object.fromEntries(
        groups.flatMap((group) =>
          group.rows.map((row) => [
            row.name,
            row.id,
          ]),
        ),
      ),
    ).toEqual({
      A: 0,
      B: 1,
      Z: 12,
      'C up': 23,
      'Stick up': 19,
      'D-pad up': 4,
    });
    expect(groups).toHaveLength(5);
  });

  it('keeps unrecognized runtime controls accessible without assuming a layout', () => {
    const extra = input(11, 'Microphone');
    for (const system of [
      'gb',
      'unknown',
    ])
      expect(
        groupBindings(system, [
          extra,
        ]),
      ).toEqual([
        {
          label: 'Other controls',
          rows: [
            extra,
          ],
        },
      ]);
  });
});
