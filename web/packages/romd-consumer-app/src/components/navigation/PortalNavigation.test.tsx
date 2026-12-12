import { Select } from '@mantine/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Link, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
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
