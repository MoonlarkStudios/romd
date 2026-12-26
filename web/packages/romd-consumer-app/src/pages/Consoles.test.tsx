import { type ConsumerPlatformSummary, client } from '@romd/consumer-api-client';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render } from '../test/utils/render';
import { ConsoleDetail } from './ConsoleDetail';
import { Consoles } from './Consoles';

const originalConfig = client.getConfig();
const systems: ConsumerPlatformSummary[] = [
  {
    key: 'nes',
    name: 'Nintendo Entertainment System',
    shortName: 'NES',
    manufacturer: 'Nintendo',
    releaseYear: 1983,
    titleCount: 2,
  },
  {
    key: 'snes',
    name: 'Super Nintendo',
    shortName: 'SNES',
    manufacturer: 'Nintendo',
    releaseYear: 1990,
    titleCount: 5,
  },
  {
    key: 'genesis',
    name: 'Genesis',
    shortName: 'GEN',
    manufacturer: 'Sega',
    titleCount: 1,
  },
];
const sortKey = 'romd.consumer.consoles.sort';
let requests: URLSearchParams[];

beforeEach(() => {
  requests = [];
  client.setConfig({
    fetch: async (input, init) => {
      const { pathname, searchParams } = new URL(new Request(input, init).url);
      if (pathname === '/api/me/library/systems/snes') return Response.json(systems[1]);
      if (pathname === '/api/catalog')
        return Response.json({
          items: [],
          hasNextPage: false,
        });
      requests.push(searchParams);
      const page = Number(searchParams.get('cursor'));
      const next = page + 1 < systems.length;
      return Response.json({
        items: [
          systems[page],
        ],
        hasNextPage: next,
        nextCursor: next ? String(page + 1) : null,
      });
    },
  });
});

afterEach(() => client.setConfig(originalConfig));

describe('Consoles directory', () => {
  it('shows one row per console, keeps undated systems and remembers the timeline for release order', async () => {
    localStorage.setItem(sortKey, JSON.stringify('name'));
    const { unmount } = render(<Consoles />);
    await screen.findByRole('link', {
      name: /Genesis/,
    });
    const timeline = screen.getByRole('button', {
      name: 'Timeline view',
    });
    expect(timeline).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(timeline);
    await screen.findByText('Undated');
    expect(requests.at(-1)?.get('sortBy')).toBe('releaseYear');
    expect(
      screen.getByRole('region', {
        name: 'Console timeline',
      }),
    ).toBeVisible();
    const entries = screen.getAllByRole('link');
    expect(entries).toHaveLength(3);
    expect(entries[0]).toHaveTextContent('1983');
    expect(entries[1]).toHaveTextContent('1990');
    expect(entries[2]).toHaveTextContent('Undated');
    expect(entries[0]).toHaveAttribute('data-selected');
    fireEvent.focus(entries[1]);
    expect(entries[1]).toHaveAttribute('data-selected');
    expect(entries[0]).not.toHaveAttribute('data-selected');
    unmount();
    render(<Consoles />);
    await screen.findByText('Undated');
    expect(
      screen.getByRole('button', {
        name: 'Timeline view',
      }),
    ).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Grid view',
      }),
    );
    expect(
      screen.queryByRole('region', {
        name: 'Console timeline',
      }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole('link')).toHaveLength(3);
  });

  it('stages manufacturer, search and sort together and retains filters after visiting a console', async () => {
    render(
      <Routes>
        <Route
          path="/systems"
          element={<Consoles />}
        />
        <Route
          path="/systems/:systemKey"
          element={<ConsoleDetail />}
        />
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/systems',
          ],
        },
      },
    );
    await screen.findByRole('link', {
      name: /Genesis/,
    });
    expect(requests.map((params) => params.get('cursor'))).toEqual([
      null,
      '1',
      '2',
    ]);
    expect(
      screen.getByRole('link', {
        name: /Genesis/,
      }),
    ).toHaveTextContent('1 game');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Filters',
      }),
    );
    fireEvent.change(
      await screen.findByRole('searchbox', {
        name: 'Search consoles',
      }),
      {
        target: {
          value: 'SNES',
        },
      },
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Nintendo',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Most games',
      }),
    );
    expect(requests).toHaveLength(3);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Show consoles',
      }),
    );
    await waitFor(() => expect(requests.at(-1)?.get('sortBy')).toBe('titleCount'));
    expect(localStorage.getItem(sortKey)).toBe(JSON.stringify('titleCount'));
    const link = await screen.findByRole('link', {
      name: /Super Nintendo/,
    });
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(link).toHaveAttribute('data-console-card', 'snes');
    expect(link).toHaveAttribute('data-controller-default');
    expect(link).toHaveTextContent('5 games');
    fireEvent.click(link);
    const back = await screen.findByRole('link', {
      name: 'Consoles',
    });
    expect(back).toHaveAttribute('href', '/systems?q=SNES&manufacturer=Nintendo');
    fireEvent.click(back);
    await screen.findByRole('link', {
      name: /Super Nintendo/,
    });
    expect(screen.getAllByRole('link')).toHaveLength(1);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Clear search for SNES',
      }),
    );
    expect(screen.getAllByRole('link')).toHaveLength(2);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Remove Nintendo',
      }),
    );
    expect(screen.getAllByRole('link')).toHaveLength(3);
  });

  it('waits for all pages before reporting no matches and clears filters without losing saved order', async () => {
    localStorage.setItem(sortKey, JSON.stringify('name'));
    render(<Consoles />, {
      routerOptions: {
        initialEntries: [
          '/systems?q=missing',
        ],
      },
    });
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Show all consoles',
      }),
    );
    expect(requests).toHaveLength(3);
    expect(requests.every((params) => params.get('sortBy') === 'name')).toBe(true);
    await waitFor(() => expect(screen.getAllByRole('link')).toHaveLength(3));
    expect(screen.getAllByRole('link')[0]).toHaveFocus();
  });

  it('falls back to the console logo if the illustration fails', async () => {
    client.setConfig({
      fetch: async () =>
        Response.json({
          items: [
            {
              ...systems[0],
              consoleArtwork: {
                url: '/nes.webp',
              },
              icon: {
                url: '/nes.svg',
              },
            },
          ],
          hasNextPage: false,
        }),
    });
    render(<Consoles />);
    const card = await screen.findByRole('link', {
      name: /Nintendo Entertainment System/,
    });
    const image = card.querySelector('img');
    expect(image).toHaveAttribute('src', '/nes.webp');
    if (!image) throw new Error('Missing illustration');
    fireEvent.error(image);
    expect(card.querySelector('img')).toHaveAttribute('src', '/nes.svg');
    expect(card).toHaveTextContent('1983');
  });
});
