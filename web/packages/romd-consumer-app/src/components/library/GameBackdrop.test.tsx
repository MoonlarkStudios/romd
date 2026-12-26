import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { act, fireEvent } from '@testing-library/react';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { GamePreview } from '../discovery/GamePreview';
import { GameBackdrop, HomeBackdrops, ShelfBackdrop } from './GameBackdrop';

function game(id: string, role = 'Backdrop'): ConsumerTitleCard {
  return {
    id,
    name: id,
    system: {
      compactLabel: 'NES',
      key: 'nes',
      name: 'Nintendo',
    },
    releaseCount: 1,
    artwork: [
      {
        role,
        url: `/media/${id}`,
        assetId: null,
        contentVersion: null,
        width: 1280,
        height: 720,
        originalWidth: null,
        originalHeight: null,
        fit: 'Cover',
        fallbackReason: 'None',
        variants: [],
      },
    ],
  };
}

const first = game('first');
const next = game('next', 'Hero');
function image(id: string) {
  const element = document.querySelector<HTMLImageElement>(`img[src$="/media/${id}"]`);
  assert.isNotNull(element);
  return element;
}
const active = () => document.querySelector('[data-active] img');

afterEach(() => vi.useRealTimers());

it('holds the visible landscape through slow loads and removes it only after the fade', async () => {
  const { rerender } = render(<GameBackdrop game={first} />);
  await act(async () => fireEvent.load(image('first')));
  const original = image('first');
  const layer = original.closest('[data-active]');
  assert.isNotNull(layer);
  rerender(<GameBackdrop game={game('skipped')} />);
  const pending = image('skipped');
  rerender(<GameBackdrop game={next} />);
  expect(pending).not.toBeInTheDocument();
  expect(active()).toBe(original);
  await act(async () => fireEvent.load(image('next')));
  expect(active()).toBe(image('next'));
  expect(original).toBeInTheDocument();
  fireEvent.transitionEnd(layer);
  expect(original).not.toBeInTheDocument();
});

it('shares one backdrop across shelves and fades it away when the user leaves', async () => {
  vi.useFakeTimers();
  function Rows({ row }: { row?: number }) {
    return (
      <HomeBackdrops>
        <ShelfBackdrop game={row === 1 ? first : undefined} />
        <ShelfBackdrop game={row === 2 ? next : undefined} />
      </HomeBackdrops>
    );
  }
  const { rerender } = render(<Rows row={1} />);
  await act(async () => fireEvent.load(image('first')));
  const original = image('first');
  rerender(<Rows />);
  act(() => vi.advanceTimersByTime(300));
  rerender(<Rows row={2} />);
  act(() => vi.advanceTimersByTime(600));
  expect(active()).toBe(original);
  await act(async () => fireEvent.load(image('next')));
  expect(document.querySelectorAll('.romd-game-backdrop')).toHaveLength(1);
  expect(active()).toBe(image('next'));
  rerender(<Rows />);
  act(() => vi.advanceTimersByTime(600));
  expect(active()).toBeNull();
});

it('falls back to the cover on failure and can retry the same game later', async () => {
  const { rerender, container } = render(<GamePreview game={first} />);
  await act(async () => fireEvent.error(image('first')));
  expect(container.querySelector('[data-cover]')).toBeInTheDocument();
  rerender(<GamePreview game={game('box', 'Poster')} />);
  expect(active()).toBeNull();
  rerender(<GamePreview game={first} />);
  await act(async () => fireEvent.load(image('first')));
  expect(active()).toBe(image('first'));
  expect(container.querySelector('[data-cover]')).toBeNull();
});

it('releases the previous art if the next landscape has no usable delivery URL', async () => {
  const { rerender } = render(<GameBackdrop game={first} />);
  await act(async () => fireEvent.load(image('first')));
  expect(active()).toBe(image('first'));
  const invalid = game('unavailable');
  rerender(
    <GameBackdrop
      game={{
        ...invalid,
        artwork: invalid.artwork?.map((art) => ({
          ...art,
          url: 'https://provider.test/scene.jpg',
        })),
      }}
    />,
  );
  expect(active()).toBeNull();
});
