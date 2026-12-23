import { client } from '@romd/consumer-api-client';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../test/utils/render';
import { Library } from './Library';

const originalConfig = client.getConfig();
const pages: Record<
  string,
  {
    name: string;
    next: string | null;
  }
> = {
  first: {
    name: 'Celeste',
    next: 'second',
  },
  second: {
    name: 'Metroid',
    next: 'third',
  },
  third: {
    name: 'Zelda',
    next: null,
  },
};

let requested: string[];
let failing: string | undefined;
let endInView: boolean;
let checkPosition: Set<() => void>;

function catalogPage(cursor: string) {
  const { name, next } = pages[cursor];
  return Response.json({
    items: [
      {
        id: cursor,
        name,
        system: {
          key: 'nes',
          name: 'NES',
          compactLabel: 'NES',
        },
        releaseCount: 1,
      },
    ],
    nextCursor: next,
    hasNextPage: next !== null,
  });
}

beforeEach(() => {
  requested = [];
  failing = undefined;
  endInView = false;
  checkPosition = new Set();
  client.setConfig({
    baseUrl: 'https://consumer.example.test',
    fetch: async (input, init) => {
      const url = new URL(new Request(input, init).url);
      if (url.pathname !== '/api/catalog')
        return Response.json({
          counts: {
            availableTitleCount: 3,
          },
          platforms: [],
          genres: [],
        });
      const cursor = url.searchParams.get('cursor') ?? 'first';
      requested.push(cursor);
      return cursor === failing
        ? Response.json(
            {},
            {
              status: 500,
            },
          )
        : catalogPage(cursor);
    },
  });
  // Like the browser, report the position once when observation starts and then only on change.
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly check: () => void;
      constructor(callback: IntersectionObserverCallback) {
        this.check = () =>
          callback(
            [
              {
                isIntersecting: endInView,
              } as IntersectionObserverEntry,
            ],
            this as unknown as IntersectionObserver,
          );
      }
      observe() {
        checkPosition.add(this.check);
        queueMicrotask(() => {
          if (checkPosition.has(this.check)) this.check();
        });
      }
      disconnect() {
        checkPosition.delete(this.check);
      }
    },
  );
});

afterEach(() => client.setConfig(originalConfig));

async function scrollToEnd() {
  endInView = true;
  await act(async () => {
    for (const check of [
      ...checkPosition,
    ])
      check();
  });
}

describe('Browse paging', () => {
  it('waits for the end of the list, then loads until the screen is full or no games remain', async () => {
    render(<Library />);
    await screen.findByRole('link', {
      name: 'Celeste',
    });
    expect(requested).toEqual([
      'first',
    ]);

    await scrollToEnd();

    expect(
      await screen.findByRole('link', {
        name: 'Zelda',
      }),
    ).toBeInTheDocument();
    expect(requested).toEqual([
      'first',
      'second',
      'third',
    ]);
    expect(
      screen.queryByRole('button', {
        name: 'Load more',
      }),
    ).not.toBeInTheDocument();
  });

  it('still loads more games from the button', async () => {
    render(<Library />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Load more',
      }),
    );
    expect(
      await screen.findByRole('link', {
        name: 'Metroid',
      }),
    ).toBeInTheDocument();
    expect(requested).toEqual([
      'first',
      'second',
    ]);
  });

  it('keeps loaded games and waits for a retry when more games fail to load', async () => {
    failing = 'second';
    render(<Library />);
    await screen.findByRole('link', {
      name: 'Celeste',
    });
    await scrollToEnd();

    expect(await screen.findByRole('alert')).toHaveTextContent('More games could not be loaded.');
    expect(
      screen.getByRole('link', {
        name: 'Celeste',
      }),
    ).toBeInTheDocument();
    await scrollToEnd();
    expect(requested).toEqual([
      'first',
      'second',
    ]);

    failing = undefined;
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Try again',
      }),
    );
    expect(
      await screen.findByRole('link', {
        name: 'Zelda',
      }),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});
