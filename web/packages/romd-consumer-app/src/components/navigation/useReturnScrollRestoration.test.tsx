import { act, fireEvent, screen } from '@testing-library/react';
import { Link, useLocation, useNavigate } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { TitleCardContext } from './TitleCardContext';
import { TitleLink } from './TitleLink';
import { readReturnContext } from './titleNavigation';
import { useReturnScrollRestoration } from './useReturnScrollRestoration';

function Restoration() {
  useReturnScrollRestoration();
  return null;
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('starts Browse at the toolbar when navigating from a scrolled Home shelf', () => {
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  render(
    <>
      <Restoration />
      <Link to="/library">Browse</Link>
    </>,
  );
  vi.spyOn(window, 'scrollY', 'get').mockReturnValue(820);
  fireEvent.click(screen.getByText('Browse'));
  expect(scroll).toHaveBeenCalledWith(0, 0);
});

it('returns to the active feature when Home is selected again from a shelf', () => {
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  render(
    <>
      <Restoration />
      <Link to="/">Home</Link>
      <div data-controller-spotlight>
        <div inert>
          <button
            type="button"
            data-controller-default
          >
            Previous
          </button>
        </div>
        <button
          type="button"
          data-controller-default
        >
          View game
        </button>
      </div>
    </>,
  );
  vi.spyOn(window, 'scrollY', 'get').mockReturnValue(820);
  fireEvent.click(screen.getByText('Home'));
  expect(screen.getByText('View game')).toHaveFocus();
  expect(scroll).toHaveBeenCalledWith(
    expect.objectContaining({
      top: 0,
    }),
  );
});

it.each([
  [
    'Consoles link',
    '/systems',
  ],
  [
    'Browser back',
    '/systems',
  ],
  [
    'Consoles navigation',
    '/systems',
  ],
  [
    'Browser back',
    '/systems/genesis',
  ],
])('restores the console scroll and originating focus through %s to %s', (returnAction, source) => {
  function ConsoleNavigation() {
    useReturnScrollRestoration();
    const navigate = useNavigate();
    const location = useLocation();
    const isList = location.pathname === '/systems';
    return (
      <>
        <Link
          to="/systems/snes"
          data-console-card={isList ? 'snes' : undefined}
          state={
            isList
              ? {
                  consoleCardReturn: {
                    systemKey: 'snes',
                    entryKey: location.key,
                  },
                }
              : undefined
          }
        >
          Open console
        </Link>
        <Link
          to="/systems"
          state={{
            restoreConsoleList: true,
            restoreConsoleCard: location.state?.consoleCardReturn,
          }}
        >
          Consoles link
        </Link>
        <Link to="/systems">Consoles navigation</Link>
        <button
          type="button"
          onClick={() => void navigate(-1)}
        >
          Browser back
        </button>
      </>
    );
  }

  let y = 0;
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y);
  vi.spyOn(window, 'scrollTo').mockImplementation((_x, top) => {
    y = Number(top);
  });
  render(<ConsoleNavigation />, {
    withAuth: false,
    routerOptions: {
      initialEntries: [
        source,
      ],
    },
  });

  y = 280;
  fireEvent.click(screen.getByText('Open console'));
  expect(y).toBe(0);
  fireEvent.click(screen.getByText(returnAction));
  act(() => vi.runOnlyPendingTimers());
  expect(y).toBe(280);
  if (source === '/systems') expect(screen.getByText('Open console')).toHaveFocus();
});

it('returns to the latest collection after using a breadcrumb and then browser Back', () => {
  function CollectionNavigation() {
    useReturnScrollRestoration();
    const location = useLocation();
    const navigate = useNavigate();
    return (
      <>
        {[
          'first',
          'second',
        ].map((collectionId) => (
          <Link
            key={collectionId}
            to={`/collections/${collectionId}`}
            data-collection-card={collectionId}
            state={{
              collectionCardReturn: {
                collectionId,
                entryKey: location.key,
              },
            }}
          >
            {collectionId}
          </Link>
        ))}
        <Link
          to="/collections?featured=1"
          state={{
            restoreCollectionList: true,
            restoreCollectionCard: location.state?.collectionCardReturn,
          }}
        >
          Directory
        </Link>
        <button
          type="button"
          onClick={() => void navigate(-1)}
        >
          Back
        </button>
      </>
    );
  }
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  render(<CollectionNavigation />, {
    routerOptions: {
      initialEntries: [
        '/collections?featured=1',
      ],
    },
  });
  fireEvent.click(screen.getByText('first'));
  fireEvent.click(screen.getByText('Directory'));
  expect(screen.getByText('first')).toHaveFocus();
  fireEvent.click(screen.getByText('second'));
  fireEvent.click(screen.getByText('Back'));
  act(() => vi.runOnlyPendingTimers());
  expect(screen.getByText('second')).toHaveFocus();
});

it('restores page and rail positions after asynchronous content mounts', () => {
  let y = 0;
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {
    y = 350;
  });
  const result = render(<Restoration />, {
    withAuth: false,
    routerOptions: {
      initialEntries: [
        {
          pathname: '/',
          state: {
            restoreTitleReturn: {
              href: '/',
              label: 'Home',
              section: 'home',
              scroll: {
                y: 350,
                rails: {
                  favorites: 220,
                },
              },
            },
          },
        },
      ],
    },
  });
  const rail = document.createElement('div');
  rail.dataset.navigationRail = 'favorites';
  rail.scrollTo = (options?: ScrollToOptions | number) => {
    if (typeof options === 'object') rail.scrollLeft = options.left ?? 0;
  };
  document.body.append(rail);
  act(() => vi.advanceTimersByTime(50));
  expect(rail.scrollLeft).toBe(220);
  expect(y).toBe(350);
  result.unmount();
  rail.remove();
});

it.each([
  'Browse link',
  'Browser back',
])('restores the Browse query, scroll, and exact card link via %s', (action) => {
  function BrowseNavigation() {
    useReturnScrollRestoration();
    const location = useLocation();
    const navigate = useNavigate();
    const returnTo = readReturnContext(location.state);
    return location.pathname === '/library' ? (
      <TitleCardContext
        value={{
          id: 'game',
          name: 'A game',
          releaseCount: 1,
          system: {
            key: 'snes',
            name: 'Super Nintendo',
            compactLabel: 'SNES',
          },
        }}
      >
        <output>{location.search}</output>
        <TitleLink
          to="/titles/game"
          cardLinkRole="cover"
        >
          Cover
        </TitleLink>
        <TitleLink to="/titles/game">A game</TitleLink>
      </TitleCardContext>
    ) : (
      <>
        <Link
          to={returnTo.href}
          state={{
            restoreTitleReturn: returnTo,
          }}
        >
          Browse link
        </Link>
        <button
          type="button"
          onClick={() => void navigate(-1)}
        >
          Browser back
        </button>
      </>
    );
  }

  let y = 720;
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y);
  vi.spyOn(window, 'scrollTo').mockImplementation((_x, top) => {
    y = Number(top);
  });
  const href = '/library?q=platformer&systemKey=snes';
  render(<BrowseNavigation />, {
    withAuth: false,
    routerOptions: {
      initialEntries: [
        href,
      ],
    },
  });
  fireEvent.click(
    screen.getByRole('link', {
      name: 'A game',
    }),
  );
  expect(y).toBe(0);
  fireEvent.click(screen.getByText(action));
  expect(screen.getByText('?q=platformer&systemKey=snes')).toBeVisible();
  expect(
    screen.getByRole('link', {
      name: 'A game',
    }),
  ).toHaveFocus();
  expect(y).toBe(720);
});

it('stops retrying restoration when the user scrolls', () => {
  vi.spyOn(window, 'scrollY', 'get').mockReturnValue(0);
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const result = render(<Restoration />, {
    withAuth: false,
    routerOptions: {
      initialEntries: [
        {
          pathname: '/library',
          state: {
            restoreTitleReturn: {
              href: '/library',
              label: 'Browse',
              section: 'browse',
              scroll: {
                y: 350,
                rails: {},
              },
            },
          },
        },
      ],
    },
  });
  act(() => window.dispatchEvent(new Event('wheel')));
  act(() => vi.advanceTimersByTime(500));
  expect(scroll).toHaveBeenCalledTimes(1);
  result.unmount();
});

it('starts a new page at its main content and a return at the card that left', () => {
  function Pages() {
    useReturnScrollRestoration();
    const location = useLocation();
    const navigate = useNavigate();
    const returnTo = readReturnContext(location.state);
    return (
      <main tabIndex={-1}>
        {location.pathname === '/library' ? (
          [
            'A game',
            'B game',
          ].map((name, index) => (
            <TitleCardContext
              key={name}
              value={{
                id: String(index),
                name,
                releaseCount: 1,
                system: {
                  key: 'snes',
                  name: 'Super Nintendo',
                  compactLabel: 'SNES',
                },
              }}
            >
              <TitleLink to={`/titles/${index}`}>{name}</TitleLink>
            </TitleCardContext>
          ))
        ) : (
          <>
            <button
              type="button"
              onClick={() => void navigate(-1)}
            >
              Back
            </button>
            <Link
              to={returnTo.href}
              state={{
                restoreTitleReturn: returnTo,
              }}
            >
              Browse link
            </Link>
          </>
        )}
      </main>
    );
  }

  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  render(<Pages />, {
    withAuth: false,
    routerOptions: {
      initialEntries: [
        '/library',
      ],
    },
  });
  const card = screen.getByRole('link', {
    name: 'A game',
  });
  card.focus();
  fireEvent.click(card);
  expect(screen.getByRole('main')).toHaveFocus();
  fireEvent.click(
    screen.getByRole('link', {
      name: 'Browse link',
    }),
  );
  expect(
    screen.getByRole('link', {
      name: 'A game',
    }),
  ).toHaveFocus();
  vi.spyOn(window, 'scrollY', 'get').mockReturnValue(620);
  fireEvent.click(screen.getByText('B game'));
  fireEvent.click(screen.getByText('Back'));
  act(() => vi.runOnlyPendingTimers());
  expect(screen.getByText('B game')).toHaveFocus();
  expect(scroll).toHaveBeenCalledWith(0, 620);
});

it('returns focus to the name link when the clicked cover is out of the tab order', () => {
  function ListRowNavigation() {
    useReturnScrollRestoration();
    const location = useLocation();
    const navigate = useNavigate();
    return location.pathname === '/library' ? (
      <TitleCardContext
        value={{
          id: 'game',
          name: 'A game',
          releaseCount: 1,
          system: {
            key: 'snes',
            name: 'Super Nintendo',
            compactLabel: 'SNES',
          },
        }}
      >
        <TitleLink
          to="/titles/game"
          cardLinkRole="cover"
          tabIndex={-1}
          aria-hidden
        >
          Cover
        </TitleLink>
        <TitleLink to="/titles/game">A game</TitleLink>
      </TitleCardContext>
    ) : (
      <button
        type="button"
        onClick={() => void navigate(-1)}
      >
        Browser back
      </button>
    );
  }

  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  render(<ListRowNavigation />, {
    withAuth: false,
    routerOptions: {
      initialEntries: [
        '/library',
      ],
    },
  });
  fireEvent.click(screen.getByText('Cover'));
  fireEvent.click(screen.getByText('Browser back'));
  act(() => vi.runOnlyPendingTimers());
  expect(
    screen.getByRole('link', {
      name: 'A game',
    }),
  ).toHaveFocus();
});
