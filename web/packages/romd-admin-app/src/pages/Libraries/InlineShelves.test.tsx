import type { CollectionSummary } from '@romd/admin-api-client';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { InlineShelves } from './InlineShelves';
import { type LibraryFormState, toFormState } from './libraryForm';

const stats = vi.hoisted(() => vi.fn());
vi.mock('@romd/admin-api-client', async () => ({
  ...(await vi.importActual('@romd/admin-api-client')),
  getLibraryPreviewStats: stats,
}));

const collections: CollectionSummary[] = [
  {
    id: 'a',
    name: 'Arcade',
    behavior: 'Curated',
  },
  {
    id: 'b',
    name: 'Racing',
    behavior: 'Curated',
  },
  {
    id: 'c',
    name: 'Puzzle',
    behavior: 'Smart',
  },
  {
    id: 'd',
    name: 'Adventure',
    behavior: 'Curated',
  },
];
const initial: LibraryFormState = {
  ...toFormState(null),
  titleSelectionMode: 'Builder',
  sourceCollectionIds: [
    'a',
    'b',
    'c',
  ],
  shelves: [
    {
      collectionId: 'a',
      isFeatured: true,
    },
    {
      collectionId: 'b',
      isFeatured: false,
    },
  ],
};

function arrange({
  form = initial,
  disabled = false,
  route = '?tab=sources',
  items = collections,
  eligible = {
    a: 5,
    b: 10,
  },
}: {
  form?: LibraryFormState;
  disabled?: boolean;
  route?: string;
  items?: CollectionSummary[];
  eligible?: Record<string, number>;
} = {}) {
  const onChange = vi.fn();
  function Editor() {
    const [current, set] = useState(form);
    return (
      <InlineShelves
        libraryId="kids"
        form={current}
        byId={
          new Map(
            items.map((item) => [
              item.id,
              item,
            ]),
          )
        }
        disabled={disabled}
        eligible={eligible}
        onChange={(next) => {
          set(next);
          onChange(next);
        }}
      />
    );
  }
  render(<Editor />, {
    routerOptions: {
      initialEntries: [
        `/libraries/kids${route}`,
      ],
    },
  });
  return onChange;
}
const button = (name: string) =>
  screen.getByRole('button', {
    name,
  });

beforeEach(() => {
  stats.mockReset().mockResolvedValue({
    data: {
      collections: initial.shelves.map((row, index) => ({
        ...row,
        draftCount: index ? 0 : 5,
        liveCount: 10,
        totalCount: 12,
      })),
    },
  });
});

it('teaches how to feature the first shelf and then explains the spotlight order', () => {
  arrange({
    form: {
      ...initial,
      shelves: initial.shelves.map((s) => ({
        ...s,
        isFeatured: false,
      })),
    },
  });
  expect(screen.getByText(/Star a shelf to feature it on Home/)).toBeVisible();
  fireEvent.click(button('Feature Racing on Home'));
  expect(screen.getByText(/The first leads the spotlight/)).toBeVisible();
});

it('saves once per keyboard move and keeps access, flags and focus on the moved shelf', () => {
  const changed = arrange();
  const grip = button('Move Racing to position');
  grip.focus();
  fireEvent.keyDown(grip, {
    key: 'ArrowUp',
  });
  expect(changed).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenLastCalledWith({
    ...initial,
    shelves: [
      ...initial.shelves,
    ].reverse(),
  });
  expect(grip).toHaveFocus();
  expect(screen.getByRole('status')).toHaveTextContent('Racing moved to position 1 of 2');
  fireEvent.keyDown(grip, {
    key: 'ArrowUp',
  });
  expect(changed).toHaveBeenCalledTimes(1);
  expect(stats).not.toHaveBeenCalled();
});

it('opens an exact position control on tap and changes only presentation when starring and removing a shelf', async () => {
  const changed = arrange();
  fireEvent.click(button('Move Racing to position'));
  fireEvent.click(button('First'));
  fireEvent.click(button('Move shelf'));
  expect(changed).toHaveBeenLastCalledWith({
    ...initial,
    shelves: [
      ...initial.shelves,
    ].reverse(),
  });
  fireEvent.click(button('Feature Racing on Home'));
  expect(button('Unfeature Racing')).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(button('Shelf options for Arcade'));
  fireEvent.click(
    await screen.findByRole('menuitem', {
      name: 'Remove shelf only',
    }),
  );
  expect(changed).toHaveBeenLastCalledWith({
    ...initial,
    shelves: [
      {
        collectionId: 'b',
        isFeatured: true,
      },
    ],
  });
  expect(
    screen.queryByRole('button', {
      name: 'Move Racing to position',
    }),
  ).toBeNull();
});

it('adds current sources as unfeatured shelves after displaying Dynamic review', async () => {
  const form = {
    ...initial,
    shelves: initial.shelves.slice(0, 1),
  };
  const changed = arrange({
    form,
  });
  fireEvent.click(button('Add shelf'));
  fireEvent.click(button('Select all 2 from this library'));
  expect(screen.getByText(/Dynamic shelves update this draft automatically.*Puzzle/)).toBeVisible();
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(button('Add 2 shelves'));
  expect(changed).toHaveBeenCalledWith({
    ...initial,
    shelves: [
      ...initial.shelves,
      {
        collectionId: 'c',
        isFeatured: false,
        confirmSmart: true,
      },
    ],
  });
});

it('adds a shelf-only collection without also granting access', async () => {
  const changed = arrange();
  fireEvent.click(button('Add shelf'));
  const dialog = within(await screen.findByRole('dialog'));
  const input = dialog.getByPlaceholderText('Search collections');
  await userEvent.type(input, 'Adventure');
  await userEvent.click(
    await screen.findByRole('option', {
      name: 'Adventure',
    }),
  );
  await userEvent.click(
    dialog.getByRole('button', {
      name: 'Add shelf',
    }),
  );
  expect(changed).toHaveBeenLastCalledWith({
    ...initial,
    shelves: [
      ...initial.shelves,
      {
        collectionId: 'd',
        isFeatured: false,
      },
    ],
  });
  expect(await screen.findByText(/Shelf only/)).toBeVisible();
});

it('shows saved draft diagnostics and disables reordering until the filter is cleared', async () => {
  const changed = arrange({
    route: '?tab=collections&placements=emptied',
  });
  expect(await screen.findByText('Omitted from draft')).toBeVisible();
  expect(screen.getByText('Live 10 visible')).toBeVisible();
  expect(
    screen.getByRole('link', {
      name: 'Preview Racing in Draft, 0 of 12',
    }),
  ).toHaveAttribute('href', expect.stringContaining('section=shelf&shelf=b'));
  expect(
    screen.getByRole('region', {
      name: 'Shelves',
    }),
  ).toHaveFocus();
  expect(
    screen.queryByRole('button', {
      name: 'Move Racing to position',
    }),
  ).toBeNull();
  fireEvent.click(button('Show all to reorder'));
  expect(button('Move Racing to position')).toBeEnabled();
  expect(changed).not.toHaveBeenCalled();
});

it('uses the owned draft count for shelves when eligible games can be missing', async () => {
  arrange({
    form: {
      ...initial,
      showMissingGames: true,
    },
  });
  expect(screen.queryByText('10 games')).toBeNull();
  expect((await screen.findByText('Omitted from draft')).closest('li')).toHaveTextContent('Racing');
  expect(screen.getByText('5 games').closest('li')).toHaveTextContent('Arcade');
  expect(stats).toHaveBeenCalledTimes(1);
});

it('counts only populated featured shelves toward the five Home slots', () => {
  const items = Array.from(
    {
      length: 7,
    },
    (_, index) => ({
      id: `id${index}`,
      name: `Shelf ${index}`,
    }),
  );
  arrange({
    form: {
      ...initial,
      sourceCollectionIds: items.map((i) => i.id),
      shelves: items.map((i) => ({
        collectionId: i.id,
        isFeatured: true,
      })),
    },
    items,
    eligible: Object.fromEntries(
      items.map((item, index) => [
        item.id,
        index,
      ]),
    ),
  });
  expect(screen.getByText('Omitted from draft')).toBeVisible();
  expect(screen.getByText(/Beyond first five/).closest('li')).toHaveTextContent('Shelf 6');
});

it('locks moves and actions while the draft is saving or stale', () => {
  const changed = arrange({
    disabled: true,
  });
  expect(button('Add shelf')).toBeDisabled();
  expect(button('Unfeature Arcade')).toBeDisabled();
  expect(button('Shelf options for Arcade')).toBeDisabled();
  const grip = button('Move Arcade to position');
  expect(grip).toBeDisabled();
  fireEvent.keyDown(grip, {
    key: 'ArrowDown',
  });
  expect(changed).not.toHaveBeenCalled();
});

it('uses the insertion line to commit a touch drag only on release, with cancellation', () => {
  const changed = arrange();
  const grip = button('Move Arcade to position');
  const [first, second] = screen.getAllByRole('listitem');
  const list = screen.getByRole('list', {
    name: 'Shelf order',
  });
  const capture = vi.fn();
  Object.defineProperty(grip, 'setPointerCapture', {
    value: capture,
  });
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 140));
  vi.spyOn(second, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 70, 320, 70));
  const pointer = {
    pointerId: 2,
    pointerType: 'touch',
    button: 0,
  };
  function drag() {
    fireEvent.pointerDown(grip, {
      ...pointer,
      clientY: 15,
    });
    fireEvent.pointerMove(grip, {
      ...pointer,
      clientY: 110,
    });
  }
  drag();
  expect(capture).toHaveBeenCalledWith(2);
  expect(first).toHaveAttribute('data-dragging');
  expect(second).toHaveAttribute('data-drop', 'after');
  fireEvent.pointerCancel(grip, pointer);
  expect(second).not.toHaveAttribute('data-drop');
  drag();
  expect(changed).not.toHaveBeenCalled();
  fireEvent.pointerUp(grip, {
    ...pointer,
    clientX: 24,
    clientY: 110,
  });
  expect(changed).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenLastCalledWith({
    ...initial,
    shelves: [
      ...initial.shelves,
    ].reverse(),
  });
});
