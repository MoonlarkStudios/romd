import { Select, Tabs } from '@mantine/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Link, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { Directory } from '../discovery/Directory';
import { SurpriseMe } from '../discovery/SurpriseMe';
import { AppLayout } from '../layout/AppLayout';
import { type PortalPadInput, usePortalGamepad } from '../player/useMenuGamepad';

vi.mock('../player/useMenuGamepad', () => ({
  usePortalGamepad: vi.fn(),
}));
vi.mock('../../hooks/useBrowserPlaybackCapability', () => ({
  useBrowserPlaybackCapability: vi.fn(),
}));

function press(input: PortalPadInput) {
  const args = vi.mocked(usePortalGamepad).mock.lastCall;
  if (!args?.[0]) throw new Error('Portal input disabled');
  act(() => args[1](input));
}
function Location() {
  const { pathname, search } = useLocation();
  return (
    <output data-testid="location">
      {pathname}
      {search}
    </output>
  );
}
function SeriesLink() {
  const current = useLocation();
  return (
    <Link
      to="/titles/one"
      state={{
        titleReturn: {
          href: current.pathname,
          titleCard: {
            titleId: 'one',
            entryKey: current.key,
            linkRole: 'title',
          },
        },
      }}
    >
      First game
    </Link>
  );
}
function ReturnToSeries() {
  const { state } = useLocation();
  return (
    <Link
      to={state.titleReturn.href}
      state={{
        restoreTitleReturn: state.titleReturn,
      }}
    >
      Back to series
    </Link>
  );
}

function Shell({ change = vi.fn() }: { change?: (value: string | null) => void }) {
  return (
    <>
      <Location />
      <Routes>
        <Route
          path="/"
          element={<AppLayout />}
        >
          <Route
            index
            element={
              <>
                <button
                  type="button"
                  data-controller-default
                  data-cell="0 0"
                >
                  Featured
                </button>
                <div data-controller-shelf="Friends">
                  <Link
                    to="/collections/friends"
                    data-controller-more
                    data-cell="0 1"
                  >
                    Friends
                  </Link>
                  <div data-navigation-rail="friends">
                    <Link
                      to="/titles/one"
                      data-cell="0 2"
                    >
                      One
                    </Link>
                    <button
                      type="button"
                      disabled
                      data-cell="1 2"
                    >
                      Disabled
                    </button>
                    <div inert>
                      <button
                        type="button"
                        data-cell="2 2"
                      >
                        Other slide
                      </button>
                    </div>
                    <Link
                      to="/titles/two"
                      data-cell="3 2"
                    >
                      Two
                    </Link>
                    <Link
                      to="/titles/far"
                      data-cell="14 2"
                    >
                      Off screen
                    </Link>
                  </div>
                </div>
                <div data-navigation-rail="classics">
                  <Link
                    to="/titles/one"
                    data-cell="0 3"
                  >
                    Another one
                  </Link>
                  <Link
                    to="/titles/two"
                    data-cell="3 3"
                  >
                    Another two
                  </Link>
                </div>
              </>
            }
          />
          <Route
            path="/titles/:id"
            element={
              <Link
                data-controller-default
                to="?tab=media"
              >
                Media
              </Link>
            }
          />
          <Route
            path="/collections/friends"
            element={<button type="button">First entry</button>}
          />
          <Route
            path="/collections"
            element={<button type="button">First collection</button>}
          />
          <Route
            path="/library"
            element={
              <>
                <input
                  type="search"
                  aria-label="Find games"
                />
                <Select
                  data={[
                    'Alpha',
                    'Beta',
                  ]}
                  aria-label="Genre"
                  onChange={change}
                />
                <button
                  type="button"
                  data-controller-default
                >
                  First result
                </button>
              </>
            }
          />
          <Route
            path="/my-games"
            element={
              <Link
                data-controller-default
                to="/titles/one"
              >
                Recent game
              </Link>
            }
          />
          <Route
            path="/player-controls"
            element={<button type="button">Editor</button>}
          />
        </Route>
      </Routes>
    </>
  );
}

const oldScroll = HTMLElement.prototype.scrollIntoView;
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  // jsdom does not lay out a grid. Give controls real row and column positions.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const [col, row] = (this.dataset.cell ?? '0 0').split(' ').map(Number);
    return new DOMRect(col * 100, row * 80, 90, 70);
  });
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (
    this: HTMLElement,
  ) {
    return (this.isConnected
      ? [
          this.getBoundingClientRect(),
        ]
      : []) as unknown as DOMRectList;
  });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  return () => {
    HTMLElement.prototype.scrollIntoView = oldScroll;
  };
});
describe('Portal navigation', () => {
  it('moves into shelves on the first Down and accepts another move before scrolling finishes', () => {
    render(
      <Routes>
        <Route element={<AppLayout />}>
          <Route
            path="/"
            element={
              <div className="romd-home">
                <div data-controller-spotlight>
                  <button
                    type="button"
                    data-cell="0 0"
                    data-controller-default
                  >
                    View game
                  </button>
                </div>
                <div data-home-shelves>
                  <div
                    data-controller-shelf="One"
                    data-cell="0 10"
                  >
                    <button
                      type="button"
                      data-cell="0 11"
                      data-controller-default
                    >
                      First cover
                    </button>
                  </div>
                  <div
                    data-controller-shelf="Two"
                    data-cell="0 15"
                  >
                    <button
                      type="button"
                      data-cell="0 16"
                      data-controller-default
                    >
                      Second cover
                    </button>
                  </div>
                </div>
              </div>
            }
          />
        </Route>
      </Routes>,
    );
    const main = within(screen.getByRole('main'));
    press('down');
    expect(main.getByText('First cover')).toHaveFocus();
    expect(window.scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({
        behavior: 'smooth',
      }),
    );
    press('down');
    expect(main.getByText('Second cover')).toHaveFocus();
    press('up');
    press('up');
    expect(main.getByText('View game')).toHaveFocus();
    expect(window.scrollTo).toHaveBeenLastCalledWith({
      top: 0,
      behavior: 'smooth',
    });
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'ArrowDown',
    });
    expect(main.getByText('First cover')).toHaveFocus();
    press('back');
    expect(main.getByText('View game')).toHaveFocus();
  });

  it('enters a sticky release list and backs out to the tab and game action before leaving', () => {
    render(
      <Routes>
        <Route element={<AppLayout />}>
          <Route
            path="/titles/one"
            element={
              <>
                <button
                  type="button"
                  data-controller-default
                  data-cell="0 0"
                >
                  Play Now
                </button>
                <Tabs
                  data-controller-tabs
                  defaultValue="details"
                  keepMounted={false}
                >
                  <Tabs.List>
                    <Tabs.Tab
                      value="details"
                      data-cell="0 2"
                    >
                      Details
                    </Tabs.Tab>
                    <Tabs.Tab
                      value="releases"
                      data-cell="1 2"
                    >
                      Releases
                    </Tabs.Tab>
                  </Tabs.List>
                  <Tabs.Panel value="details">Description</Tabs.Panel>
                  <Tabs.Panel value="releases">
                    {/* After scrolling, the first row sits above the sticky tabs. */}
                    <button
                      type="button"
                      data-cell="0 1"
                    >
                      First release
                    </button>
                    <button
                      type="button"
                      data-cell="0 3"
                    >
                      Last release
                    </button>
                  </Tabs.Panel>
                </Tabs>
              </>
            }
          />
          <Route
            path="/library"
            element={<span>Game list</span>}
          />
        </Route>
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/titles/one',
          ],
        },
      },
    );
    const main = within(screen.getByRole('main'));
    press('down');
    press('down');
    press('right');
    const tab = main.getByRole('tab', {
      name: 'Releases',
    });
    expect(tab).toHaveFocus();
    press('select');
    expect(main.getByText('First release')).toHaveFocus();
    press('up');
    expect(tab).toHaveFocus();
    press('down');
    press('down');
    expect(main.getByText('Last release')).toHaveFocus();
    press('back');
    expect(tab).toHaveFocus();
    press('back');
    expect(main.getByText('Play Now')).toHaveFocus();
    expect(tab).toHaveAttribute('aria-selected', 'true');
    press('back');
    expect(main.getByText('Game list')).toBeVisible();
  });

  it('skips the departed game when mixing explicit return links and controller Back', async () => {
    render(
      <>
        <Location />
        <Routes>
          <Route element={<AppLayout />}>
            <Route
              path="/"
              element={<Link to="/collections?q=classics">Explore</Link>}
            />
            <Route
              path="/collections"
              element={<Link to="/collections/series">A series</Link>}
            />
            <Route
              path="/collections/series"
              element={<SeriesLink />}
            />
            <Route
              path="/titles/one"
              element={<ReturnToSeries />}
            />
          </Route>
        </Routes>
      </>,
    );
    press('down');
    for (const label of [
      'Explore',
      'A series',
      'First game',
      'Back to series',
    ]) {
      await waitFor(() =>
        expect(
          screen.getByRole('link', {
            name: label,
          }),
        ).toHaveFocus(),
      );
      press('select');
    }
    await waitFor(() =>
      expect(
        screen.getByRole('link', {
          name: 'First game',
        }),
      ).toHaveFocus(),
    );
    press('back');
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/collections?q=classics'),
    );
    press('back');
    await waitFor(() =>
      expect(
        screen.getByRole('link', {
          name: 'Explore',
        }),
      ).toHaveFocus(),
    );
  });

  it('collapses a replaced activity detail when returning to the same list', async () => {
    render(
      <Routes>
        <Route element={<AppLayout />}>
          <Route
            path="/"
            element={<Link to="/activity">History</Link>}
          />
          <Route
            path="/activity"
            element={<Link to="/activity/sessions/one">Session</Link>}
          />
          <Route
            path="/activity/sessions/one"
            element={
              <Link
                replace
                to="/activity"
              >
                Finish
              </Link>
            }
          />
        </Route>
      </Routes>,
    );
    press('down');
    for (const name of [
      'History',
      'Session',
      'Finish',
    ]) {
      await waitFor(() =>
        expect(
          screen.getByRole('link', {
            name,
          }),
        ).toHaveFocus(),
      );
      press('select');
    }
    await waitFor(() =>
      expect(
        screen.getByRole('link', {
          name: 'Session',
        }),
      ).toHaveFocus(),
    );
    press('back');
    await waitFor(() =>
      expect(
        screen.getByRole('link', {
          name: 'History',
        }),
      ).toHaveFocus(),
    );
  });
  it('reads a long shortcut guide without activating an offscreen menu link', async () => {
    render(<Shell />);
    press('start');
    const menu = await screen.findByRole('dialog', {
      name: 'Quick menu',
    });
    const guide = within(menu).getByRole('table', {
      name: 'Navigation shortcuts',
    });
    expect(
      within(guide).getByRole('row', {
        name: 'Filters & sort LT Left trigger F',
      }),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        within(menu).getByRole('link', {
          name: 'All collections',
        }),
      ).toHaveFocus(),
    );
    Object.defineProperties(menu, {
      scrollHeight: {
        value: 620,
      },
      clientHeight: {
        value: 320,
      },
      scrollBy: {
        value: ({ top }: { top: number }) => {
          menu.scrollTop = Math.max(0, Math.min(300, menu.scrollTop + top));
        },
      },
    });
    press('down');
    press('down');
    expect(guide).toHaveFocus();
    expect(menu.scrollTop).toBe(300);
    press('select');
    expect(screen.getByTestId('location').textContent).toBe('/');
    press('up');
    press('up');
    expect(
      within(menu).getByRole('link', {
        name: 'Player controls',
      }),
    ).toHaveFocus();
    press('back');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('opens and closes the account menu with a pad without invoking its first action', async () => {
    render(<Shell />);
    const trigger = screen.getByRole('button', {
      name: 'Account',
    });
    act(() => trigger.focus());
    press('select');
    const menu = await screen.findByRole('menu');
    await waitFor(() =>
      expect(
        within(menu).getByRole('menuitem', {
          name: 'Connections',
        }),
      ).toHaveFocus(),
    );
    press('back');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(screen.getByTestId('location').textContent).toBe('/');
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('scrolls through static content and yields to pointer input after a shortcut', async () => {
    render(<Shell />);
    press('down');
    press('down');
    press('down');
    press('down');
    expect(window.scrollBy).toHaveBeenCalledWith(
      expect.objectContaining({
        top: window.innerHeight * 0.6,
      }),
    );
    fireEvent.pointerDown(document.body);
    expect(document.documentElement.dataset.navigationInput).toBeUndefined();
    expect(
      fireEvent.keyDown(document.body, {
        key: 'x',
      }),
    ).toBe(true);
    expect(screen.getByTestId('location').textContent).toBe('/');
  });

  it('handles a drawer and a scoped Quick menu without activating the page underneath', async () => {
    render(<Shell />);
    const burger = screen.getByLabelText('Open navigation');
    fireEvent.click(burger);
    const drawer = document.querySelector<HTMLElement>('[data-controller-drawer]');
    if (!drawer) throw new Error('Missing drawer');
    const home = within(drawer).getByText('Home');
    act(() => home.focus());
    fireEvent.keyDown(home, {
      key: 'Escape',
    });
    expect(screen.getByLabelText('Open navigation')).toHaveFocus();
    fireEvent.keyDown(document.body, {
      key: '?',
      shiftKey: true,
    });
    const menu = await screen.findByRole('dialog', {
      name: 'Quick menu',
    });
    fireEvent.click(
      within(menu).getByRole('link', {
        name: 'All collections',
      }),
    );
    await waitFor(() =>
      expect(within(screen.getByRole('main')).getByText('First collection')).toHaveFocus(),
    );
  });

  it('steps over redundant shelf actions, skips disabled items, follows columns and restores the exact card on Back', async () => {
    render(<Shell />);
    expect(document.documentElement.dataset.navigationInput).toBeUndefined();
    press('down');
    expect(within(screen.getByRole('main')).getByText('Featured')).toHaveFocus();
    press('down');
    expect(within(screen.getByRole('main')).getByText('One')).toHaveFocus();
    press('right');
    expect(within(screen.getByRole('main')).getByText('Two')).toHaveFocus();
    press('right');
    expect(within(screen.getByRole('main')).getByText('Off screen')).toHaveFocus();
    press('left');
    press('down');
    expect(within(screen.getByRole('main')).getByText('Another two')).toHaveFocus();
    press('select');
    await waitFor(() => expect(within(screen.getByRole('main')).getByText('Media')).toHaveFocus());
    press('select');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('?tab=media'));
    press('back');
    await waitFor(() =>
      expect(within(screen.getByRole('main')).getByText('Another two')).toHaveFocus(),
    );
    press('up');
    press('alternate');
    await waitFor(() =>
      expect(within(screen.getByRole('main')).getByText('First entry')).toHaveFocus(),
    );
    press('back');
    await waitFor(() => expect(within(screen.getByRole('main')).getByText('Two')).toHaveFocus());
  });

  it('opens universal search over a collection filter with the pad and preserves the local draft', async () => {
    render(
      <Routes>
        <Route element={<AppLayout />}>
          <Route
            path="/collections"
            element={
              <input
                type="search"
                aria-label="Filter collections"
                defaultValue="old"
              />
            }
          />
        </Route>
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/collections',
          ],
        },
      },
    );
    press('search');
    const keyboard = await screen.findByRole('dialog', {
      name: 'Find a game or collection',
    });
    expect(within(keyboard).getByLabelText('Keyboard entry')).toHaveValue('');
    expect(
      screen.getByRole('dialog', {
        name: 'Search games and collections',
        hidden: true,
      }),
    ).toBeInTheDocument();
    press('back');
    await waitFor(() =>
      expect(
        screen.getByRole('searchbox', {
          name: 'Search',
        }),
      ).toHaveFocus(),
    );
    press('back');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Filter collections')).toHaveValue('old');
  });

  it('allows a controller to reroll and return to the picker without opening a game', async () => {
    const games = [
      'first',
      'next',
      'last',
    ].map((id) => ({
      id,
      name: id,
      releaseCount: 1,
      system: {
        key: 'nes',
        name: 'NES',
        compactLabel: 'NES',
      },
    }));
    render(
      <Routes>
        <Route element={<AppLayout />}>
          <Route
            path="/library"
            element={
              <SurpriseMe
                source={{
                  filters: {},
                }}
                games={games}
                label="All games"
              />
            }
          />
        </Route>
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/library',
          ],
        },
      },
    );
    const trigger = screen.getByRole('button', {
      name: 'Surprise me',
    });
    press('down');
    expect(trigger).toHaveFocus();
    press('select');
    const link = await screen.findByRole('link', {
      name: 'View game',
    });
    await waitFor(() => expect(link).toHaveFocus());
    const first = link.getAttribute('href');
    const another = screen.getByRole('button', {
      name: 'Pick another',
    });
    another.dataset.cell = '1 0';
    press('right');
    expect(another).toHaveFocus();
    press('select');
    expect(link).not.toHaveAttribute('href', first);
    expect(another).toHaveFocus();
    press('back');
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('opens a gamepad keyboard from Home, supports erase and submits once with Start', async () => {
    render(<Shell />);
    press('search');
    const draft = await screen.findByLabelText('Keyboard entry');
    await waitFor(() =>
      expect(
        screen.getByRole('button', {
          name: 'a',
        }),
      ).toHaveFocus(),
    );
    press('select');
    expect(draft).toHaveValue('a');
    press('alternate');
    expect(draft).toHaveValue('');
    press('select');
    press('start');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/library?q=a'));
    await waitFor(() =>
      expect(within(screen.getByRole('main')).getByText('First result')).toHaveFocus(),
    );
  });

  it('dismisses only the top layer and restores the launching control', async () => {
    render(<Shell />);
    press('down');
    press('down');
    press('start');
    const menu = await screen.findByRole('dialog', {
      name: 'Quick menu',
    });
    await waitFor(() =>
      expect(
        within(menu).getByRole('link', {
          name: 'All collections',
        }),
      ).toHaveFocus(),
    );
    press('later');
    expect(screen.getByTestId('location').textContent).toBe('/');
    press('back');
    await waitFor(() => expect(within(screen.getByRole('main')).getByText('One')).toHaveFocus());
    press('search');
    await screen.findByLabelText('Keyboard entry');
    press('back');
    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus());
    press('back');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('wraps to My Games with the shoulder and returns to its focused cover', async () => {
    render(<Shell />);
    press('earlier');
    await waitFor(() =>
      expect(within(screen.getByRole('main')).getByText('Recent game')).toHaveFocus(),
    );
    press('select');
    await waitFor(() => expect(within(screen.getByRole('main')).getByText('Media')).toHaveFocus());
    press('back');
    await waitFor(() =>
      expect(within(screen.getByRole('main')).getByText('Recent game')).toHaveFocus(),
    );
    press('later');
    await waitFor(() =>
      expect(within(screen.getByRole('main')).getByText('Featured')).toHaveFocus(),
    );
  });

  it('opens global search and uses Left for filters only at the grid edge', async () => {
    const open = vi.fn();
    render(
      <Routes>
        <Route element={<AppLayout />}>
          <Route
            path="/library"
            element={
              <>
                <button
                  type="button"
                  onClick={open}
                  data-controller-action="filters"
                >
                  Filters
                </button>
                <div className="romd-browse-results">
                  <button
                    type="button"
                    data-controller-default
                    data-cell="0 1"
                  >
                    First
                  </button>
                  <button
                    type="button"
                    data-controller-default
                    data-cell="2 1"
                  >
                    Third
                  </button>
                </div>
              </>
            }
          />
        </Route>
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            '/library',
          ],
        },
      },
    );
    fireEvent.keyDown(document.body, {
      key: '/',
    });
    const search = await screen.findByRole('searchbox');
    await waitFor(() => expect(search).toHaveFocus());
    expect(
      fireEvent.keyDown(search, {
        key: 'f',
      }),
    ).toBe(true);
    expect(open).not.toHaveBeenCalled();
    fireEvent.keyDown(search, {
      key: 'Escape',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const first = screen.getByText('First');
    act(() => screen.getByText('Third').focus());
    press('left');
    expect(first).toHaveFocus();
    expect(open).not.toHaveBeenCalled();
    press('left');
    expect(open).toHaveBeenCalledOnce();
    open.mockClear();
    fireEvent.keyDown(first, {
      key: 'f',
    });
    expect(open).toHaveBeenCalledTimes(1);
    press('filters');
    expect(open).toHaveBeenCalledTimes(2);
    expect(first).toHaveFocus();
  });

  it.each([
    'Collections',
    'Consoles',
  ] as const)('keeps %s focus on the row until Left reaches filters and applies with Start', async (title) => {
    const apply = vi.fn();
    const path = title === 'Collections' ? '/collections' : '/systems';
    render(
      <Routes>
        <Route element={<AppLayout />}>
          <Route
            path={path}
            element={
              <Directory
                title={title}
                filters={{
                  query: '',
                  facet: '',
                  sort: 'name',
                }}
                onApply={apply}
                facet={{
                  label: 'Selection',
                  options: [
                    {
                      value: 'one',
                      label: 'One',
                    },
                  ],
                }}
                sorts={[
                  {
                    value: 'name',
                    label: 'Name',
                  },
                ]}
                count={2}
              >
                <Link
                  to={`${path}/a`}
                  data-controller-default
                  data-cell="0 1"
                >
                  First card
                </Link>
                <Link
                  to={`${path}/b`}
                  data-controller-default
                  data-cell="1 1"
                >
                  Second card
                </Link>
              </Directory>
            }
          />
        </Route>
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            path,
          ],
        },
      },
    );
    press('down');
    press('right');
    const second = screen.getByText('Second card');
    expect(second).toHaveFocus();
    press('filters');
    await waitFor(() =>
      expect(
        screen.getByRole('button', {
          name: 'One',
        }),
      ).toHaveFocus(),
    );
    press('select');
    press('back');
    await waitFor(() => expect(second).toHaveFocus());
    expect(apply).not.toHaveBeenCalled();
    press('left');
    expect(screen.getByText('First card')).toHaveFocus();
    press('left');
    await waitFor(() =>
      expect(
        screen.getByRole('button', {
          name: 'One',
        }),
      ).toHaveFocus(),
    );
    press('select');
    press('start');
    expect(apply).toHaveBeenCalledExactlyOnceWith({
      query: '',
      facet: 'one',
      sort: 'name',
    });
  });

  it('moves through offscreen filter options before the fixed actions and applies with Start or a keyboard shortcut', () => {
    const apply = vi.fn();
    render(
      <>
        <AppLayout />
        <div
          role="dialog"
          aria-label="Filter & sort"
        >
          <div data-controller-filter-options>
            <button
              type="button"
              data-cell="0 1"
            >
              Adventure
            </button>
            <button
              type="button"
              data-cell="0 3"
            >
              Rating
            </button>
          </div>
          <button
            type="button"
            data-cell="0 2"
            data-controller-action="apply-filters"
            onClick={apply}
          >
            Show games
          </button>
        </div>
      </>,
    );
    act(() =>
      screen
        .getByRole('button', {
          name: 'Adventure',
        })
        .focus(),
    );
    press('down');
    expect(
      screen.getByRole('button', {
        name: 'Rating',
      }),
    ).toHaveFocus();
    press('down');
    expect(
      screen.getByRole('button', {
        name: 'Show games',
      }),
    ).toHaveFocus();
    press('up');
    expect(
      screen.getByRole('button', {
        name: 'Rating',
      }),
    ).toHaveFocus();
    press('start');
    expect(apply).toHaveBeenCalledOnce();
    fireEvent.keyDown(
      screen.getByRole('button', {
        name: 'Rating',
      }),
      {
        key: 'Enter',
        metaKey: true,
      },
    );
    fireEvent.keyDown(
      screen.getByRole('button', {
        name: 'Rating',
      }),
      {
        key: 'Enter',
        ctrlKey: true,
      },
    );
    expect(apply).toHaveBeenCalledTimes(3);
  });

  it.each([
    'New result',
    'Filters',
  ])('returns from global search with focus on %s to the selected Browse game', async (destination) => {
    function Browse() {
      const { search } = useLocation();
      if (search.includes('q=') && destination === 'Filters')
        return (
          <button
            type="button"
            data-controller-action="filters"
          >
            Filters
          </button>
        );
      return search.includes('q=') ? (
        <div className="romd-browse-results">
          <button
            type="button"
            data-controller-default
          >
            New result
          </button>
        </div>
      ) : (
        <>
          <Link
            to="/titles/first"
            data-title-card-link="first"
            data-controller-default
          >
            First game
          </Link>
          <Link
            to="/titles/selected"
            data-title-card-link="selected"
            data-title-card-link-role="cover"
            data-controller-default
          >
            Selected game
          </Link>
          <div data-browse-selection="selected" />
        </>
      );
    }
    render(
      <>
        <Location />
        <Routes>
          <Route element={<AppLayout />}>
            <Route
              path="/library"
              element={<Browse />}
            />
          </Route>
        </Routes>
      </>,
      {
        routerOptions: {
          initialEntries: [
            '/library?systemKey=snes',
          ],
        },
      },
    );
    act(() =>
      screen
        .getByRole('link', {
          name: 'Selected game',
        })
        .focus(),
    );
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: '/',
    });
    const field = await screen.findByRole('searchbox');
    fireEvent.keyDown(field, {
      key: 'm',
    });
    fireEvent.change(field, {
      target: {
        value: 'moon',
      },
    });
    const form = field.closest('form');
    if (!form) throw new Error('Missing global search form');
    fireEvent.submit(form);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('location').textContent).toBe('/library?q=moon');
    const result = screen.getByRole('button', {
      name: destination,
    });
    act(() => result.focus());
    fireEvent.keyDown(result, {
      key: 'Escape',
    });
    await waitFor(() =>
      expect(
        screen.getByRole('link', {
          name: 'Selected game',
        }),
      ).toHaveFocus(),
    );
    expect(screen.getByTestId('location').textContent).toBe('/library?systemKey=snes');
  });

  it('cycles sections, hands listbox keys to Mantine, and keeps Back local to an open list', async () => {
    const change = vi.fn();
    render(<Shell change={change} />);
    press('later');
    await waitFor(() =>
      expect(within(screen.getByRole('main')).getByText('First result')).toHaveFocus(),
    );
    const combo = screen.getByRole('combobox', {
      name: 'Genre',
    });
    act(() => combo.focus());
    press('select');
    await screen.findByRole('listbox');
    press('down');
    press('select');
    expect(change).toHaveBeenCalledWith('Alpha', expect.anything());
    press('select');
    await screen.findByRole('listbox');
    press('back');
    expect(screen.getByTestId('location')).toHaveTextContent('/library');
    press('later');
    await waitFor(() =>
      expect(within(screen.getByRole('main')).getByText('First collection')).toHaveFocus(),
    );
  });

  it('relinquishes focus to Shift+Tab, editing, mouse and the controls editor', async () => {
    render(<Shell />);
    fireEvent.keyDown(document.body, {
      key: 'ArrowDown',
    });
    expect(within(screen.getByRole('main')).getByText('Featured')).toHaveFocus();
    expect(document.documentElement.dataset.navigationInput).toBe('arrows');
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Tab',
      shiftKey: true,
    });
    expect(document.documentElement.dataset.navigationInput).toBeUndefined();
    press('later');
    const field = await screen.findByLabelText('Find games');
    act(() => field.focus());
    expect(
      fireEvent.keyDown(field, {
        key: 'ArrowLeft',
      }),
    ).toBe(true);
    expect(field).toHaveFocus();
    expect(document.documentElement.dataset.navigationInput).toBeUndefined();
    press('down');
    fireEvent.pointerDown(field);
    expect(document.documentElement.dataset.navigationInput).toBeUndefined();
    press('start');
    fireEvent.click(
      await screen.findByRole('link', {
        name: 'Player controls',
      }),
    );
    await screen.findByText('Editor');
    await waitFor(() => expect(vi.mocked(usePortalGamepad).mock.lastCall?.[0]).toBe(false));
  });
});
