import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Outlet, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TitlePreviewContext } from '../components/navigation/TitleCardContext';
import { AuthContext } from '../contexts/AuthContext';
import { useBrowserPlaybackCapability } from '../hooks/useBrowserPlaybackCapability';
import {
  issueReleaseManifest,
  useCatalogSearch,
  useCollectionDetail,
  useCollectionTitles,
  useIssueReleaseManifest,
  useTitleDetail,
} from '../hooks/useConsumerLibrary';
import { useTitleResume } from '../hooks/useTitleResume';
import { confirmExitSave } from '../services/exitSave';
import { ConsumerGameUnavailableError } from '../services/libraryErrors';
import * as playerBridge from '../services/playerBridge';
import { render } from '../test/utils/render';
import type { ConsumerTitleDetail } from '../types/consumerTitle';
import { TitleDetail } from './TitleDetail';

vi.mock('../components/library/DiscSetDownloads', () => ({
  DiscSetDownloads: () => null,
}));

vi.mock('../hooks/useConsumerLibrary', () => ({
  issueReleaseManifest: vi.fn(),
  useCatalogSearch: vi.fn(() => ({})),
  useCollectionTitles: vi.fn(() => ({})),
  useCollectionDetail: vi.fn(() => ({})),
  useIssueReleaseManifest: vi.fn(),
  useTitleDetail: vi.fn(),
}));

vi.mock('../hooks/useTitleResume', () => ({
  useTitleResume: vi.fn(),
}));

vi.mock('../hooks/useBrowserPlaybackCapability', () => ({
  useBrowserPlaybackCapability: vi.fn(),
}));

describe('TitleDetail', () => {
  const issueManifest = vi.fn();

  beforeEach(() => {
    issueManifest.mockReset();
    vi.mocked(issueReleaseManifest).mockReset().mockImplementation(issueManifest);
    vi.mocked(useTitleResume).mockReturnValue({
      failedReleaseId: undefined,
      resume: null,
      checking: false,
      retry: undefined,
    });
    vi.mocked(useBrowserPlaybackCapability).mockReturnValue({
      data: {
        status: 'available',
        capability: {
          playerOrigin: 'http://player.localhost:5175',
          shipWeb: true,
          emulatorJs: {
            version: '4.2.3',
            source: 'cdn',
            dataPath: 'https://cdn.emulatorjs.org/4.2.3/data/',
          },
          discMedia: true,
          cores: [
            'genesis_plus_gx',
            'fceumm',
            'snes9x',
            'gambatte',
            'mgba',
            'mupen64plus_next',
            'dolphin',
          ],
        },
      },
      isLoading: false,
    } as ReturnType<typeof useBrowserPlaybackCapability>);
    vi.mocked(useIssueReleaseManifest).mockReturnValue({
      mutateAsync: issueManifest,
      isPending: false,
      isError: false,
    } as ReturnType<typeof useIssueReleaseManifest>);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    false,
    true,
  ])('draws the featured header while the title loads (%s reduced)', (reducedMotion) => {
    const matchMedia = window.matchMedia;
    window.matchMedia = (query) => ({
      ...matchMedia(query),
      matches: query === '(prefers-reduced-motion: reduce)' && reducedMotion,
    });
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      value: vi.fn(),
    });
    vi.mocked(useTitleDetail).mockReturnValue({
      isLoading: true,
    } as ReturnType<typeof useTitleDetail>);
    const card = {
      ...createTitle(),
      releaseCount: 1,
    };
    try {
      render(
        <Routes>
          <Route
            element={
              <Outlet
                context={[
                  card,
                  vi.fn(),
                ]}
              />
            }
          >
            <Route
              path="titles/:titleId"
              element={<TitleDetail />}
            />
          </Route>
        </Routes>,
        {
          routerOptions: {
            initialEntries: [
              {
                pathname: '/titles/title-1',
                state: {
                  featuredTitleId: card.id,
                },
              },
            ],
          },
        },
      );
      expect(
        screen.getByRole('heading', {
          name: card.name,
          level: 1,
        }),
      ).toBeVisible();
    } finally {
      window.matchMedia = matchMedia;
      Reflect.deleteProperty(document, 'startViewTransition');
    }
  });

  it.each([
    {
      href: '/',
      label: 'Home',
      section: 'home',
    },
    {
      href: '/library?q=Metroid&sortBy=rating',
      label: 'Browse',
      section: 'browse',
    },
    {
      href: '/collections/favorites',
      label: 'Favorites',
      section: 'collections',
    },
  ])('uses the explicit return destination after changing tabs: $label', (titleReturn) => {
    vi.mocked(useTitleDetail).mockReturnValue({
      data: createTitle(),
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    render(<TitleDetail />, {
      routerOptions: {
        initialEntries: [
          {
            pathname: '/titles/title-1',
            state: {
              titleReturn,
            },
          },
        ],
      },
    });
    expect(
      screen.getByRole('link', {
        name: titleReturn.label,
      }),
    ).toHaveAttribute('href', titleReturn.href);
    fireEvent.click(
      screen.getByRole('tab', {
        name: 'Releases',
      }),
    );
    expect(
      screen.getByRole('link', {
        name: titleReturn.label,
      }),
    ).toHaveAttribute('href', titleReturn.href);
  });

  it('groups credits and a calendar date with the description', () => {
    vi.mocked(useTitleDetail).mockReturnValue({
      data: createTitle(),
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    render(<TitleDetail />);
    const details = within(
      screen.getByRole('tabpanel', {
        name: 'Details',
      }),
    );
    expect(details.getByText('Explore planet Zebes.')).toBeVisible();
    expect(details.getAllByRole('term').map((term) => term.textContent)).toEqual([
      'Developer',
      'Publisher',
      'Released',
    ]);
    expect(details.getByText('Nintendo R&D1')).toBeVisible();
    expect(details.getByText('Nintendo')).toBeVisible();
    const date = details.getByRole('time');
    expect(date).toHaveAttribute('datetime', '1994-03-19');
    expect(date).toHaveTextContent(
      new Intl.DateTimeFormat(undefined, {
        dateStyle: 'long',
        timeZone: 'UTC',
      }).format(Date.UTC(1994, 2, 19)),
    );
  });

  it('draws the opened card as the header while the title loads', async () => {
    vi.mocked(useTitleDetail).mockReturnValue({
      isLoading: true,
    } as ReturnType<typeof useTitleDetail>);
    const card = {
      ...createTitle(),
      releaseCount: 1,
    };
    const { container } = render(
      <TitlePreviewContext
        value={{
          title: card,
          show: vi.fn(),
        }}
      >
        <Routes>
          <Route
            path="titles/:titleId"
            element={<TitleDetail />}
          />
        </Routes>
      </TitlePreviewContext>,
      {
        routerOptions: {
          initialEntries: [
            '/titles/title-1',
          ],
        },
      },
    );
    expect(
      screen.getByRole('heading', {
        name: card.name,
        level: 1,
      }),
    ).toBeVisible();
    expect(await screen.findByText('Loading game information')).toHaveAttribute('role', 'status');
    expect(container.querySelector('.romd-detail-actions [aria-hidden="true"]')).not.toBeNull();
    expect(
      screen.queryByRole('link', {
        name: 'Play Now',
      }),
    ).not.toBeInTheDocument();
    expect(document.title).toBe('Super Metroid · ROMD');
  });

  it('holds the header shape with a working back link when a direct link loads', async () => {
    vi.mocked(useTitleDetail).mockReturnValue({
      isLoading: true,
    } as ReturnType<typeof useTitleDetail>);
    const page = () => (
      <Routes>
        <Route
          path="titles/:titleId"
          element={<TitleDetail />}
        />
      </Routes>
    );
    const { container, rerender } = render(page(), {
      routerOptions: {
        initialEntries: [
          '/titles/title-1',
        ],
      },
    });
    expect(
      screen.getByRole('link', {
        name: 'Browse',
      }),
    ).toHaveAttribute('href', '/library');
    expect(await screen.findByText('Loading game information')).toHaveAttribute('role', 'status');
    expect(container.querySelector('.romd-detail-identity')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    const back = screen.getByRole('link', {
      name: 'Browse',
    });
    back.focus();
    vi.mocked(useTitleDetail).mockReturnValue({
      data: createTitle(),
      isLoading: false,
    } as ReturnType<typeof useTitleDetail>);
    rerender(page());
    expect(back).toHaveFocus();
  });

  it('keeps the back link when the game is unavailable or fails to load', () => {
    vi.mocked(useTitleDetail).mockReturnValue({
      isError: true,
      error: new ConsumerGameUnavailableError(),
    } as ReturnType<typeof useTitleDetail>);
    const { rerender } = render(<TitleDetail />);
    expect(screen.getByText('This game is no longer available in your library')).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: 'Browse',
      }),
    ).toHaveAttribute('href', '/library');

    vi.mocked(useTitleDetail).mockReturnValue({
      isError: true,
      error: new Error('Server error'),
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useTitleDetail>);
    rerender(<TitleDetail />);
    expect(screen.getByText('This title could not be loaded.')).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: 'Browse',
      }),
    ).toHaveAttribute('href', '/library');
  });

  it('names the tab after the game and keeps description paragraphs apart', () => {
    const title = createTitle();
    title.description = 'Explore planet Zebes.\n\nFind the Metroid\nbefore the pirates do.';
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    render(<TitleDetail />);
    const details = within(
      screen.getByRole('tabpanel', {
        name: 'Details',
      }),
    );
    const first = details.getByText('Explore planet Zebes.');
    const second = details.getByText('Find the Metroid before the pirates do.');
    expect(first.tagName).toBe('P');
    expect(second.tagName).toBe('P');
    expect(second.parentElement).toBe(first.parentElement);
    expect(document.title).toBe('Super Metroid · ROMD');
  });

  it('renders a playable default Release with Play and Download actions', async () => {
    vi.mocked(useTitleDetail).mockReturnValue({
      data: createTitle(),
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);

    render(<TitleDetail />, {
      routerOptions: {
        initialEntries: [
          '/titles/title-1',
        ],
      },
    });

    expect(
      screen.getByRole('heading', {
        name: /super metroid/i,
      }),
    ).toHaveProperty('tagName', 'H1');
    expect(
      screen.queryByRole('heading', {
        name: 'Versions',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: /play now/i,
      }),
    ).toHaveAttribute('href', '/titles/title-1/releases/release-1/play');
    expect(
      screen.getAllByRole('link', {
        name: /download/i,
      }).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.queryByRole('button', {
        name: /add to shelf/i,
      }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/your activity/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Choose version',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('tab', {
        name: 'Details',
      }),
    ).toHaveAttribute('aria-selected', 'true');
    await act(async () => {
      fireEvent.click(
        screen.getByRole('link', {
          name: 'Download',
        }),
      );
    });
    expect(
      screen.getByRole('tab', {
        name: /Releases/,
      }),
    ).toHaveAttribute('aria-selected', 'true');
    expect(
      screen.queryByRole('link', {
        name: 'Play',
        exact: true,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: /USA.*Files/,
      }),
    ).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByText(/USA/).length).toBeGreaterThanOrEqual(1);
  });

  it('offers ordinary Play Now for a full GameCube disc without requesting a grant', () => {
    const title = createTitle();
    title.system = {
      key: 'gc',
      name: 'GameCube',
      compactLabel: 'GC',
    };
    title.releases[0].sizeBytes = '1459978240';
    title.releases[0].originalRom = {
      fileExtension: '.iso',
      sha1: 'a'.repeat(40),
      sizeBytes: title.releases[0].sizeBytes,
    };
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    render(<TitleDetail />);
    const launch = screen.getByRole('link', {
      name: /play now/i,
    });
    expect(launch).toHaveAttribute('href', '/titles/title-1/releases/release-1/play');
    expect(launch).toHaveAccessibleDescription(/GameCube Preview/);
    expect(issueManifest).not.toHaveBeenCalled();
  });

  it('offers ShipWeb only for a compatible selected release without issuing a manifest', async () => {
    const title = createTitle();
    const rom = {
      sha1: 'ad69c91157f6705e8ab06c79fe08aad47bb57ba7',
      sizeBytes: '33554432',
      fileExtension: '.z64',
    };
    const release = {
      ...title.releases[0],
      name: 'The Legend of Zelda: Ocarina of Time',
      sizeBytes: rom.sizeBytes,
      originalRom: rom,
    };
    vi.mocked(useTitleDetail).mockReturnValue({
      data: {
        ...title,
        name: release.name,
        system: {
          key: 'n64',
          name: 'Nintendo 64',
          compactLabel: 'N64',
        },
        releases: [
          release,
          {
            ...release,
            id: 'release-2',
            regions: [
              'Europe',
            ],
            originalRom: {
              ...rom,
              sha1: 'b'.repeat(40),
            },
          },
        ],
      },
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    render(<TitleDetail />, {
      routerOptions: {
        initialEntries: [
          '/titles/title-1',
        ],
      },
    });
    const shipWebLink = {
      name: 'Play with Ship of Harkinian',
    };
    expect(screen.queryByRole('link', shipWebLink)).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('tab', {
        name: 'Releases',
      }),
    );
    expect(screen.getByRole('link', shipWebLink)).toHaveAttribute(
      'href',
      '/titles/title-1/releases/release-1/play?runtime=shipweb',
    );
    expect(issueManifest).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole('button', {
        name: /Europe/,
      }),
    );
    expect(
      await screen.findByRole('link', {
        name: 'Play Now',
        exact: true,
      }),
    ).toHaveAttribute('href', '/titles/title-1/releases/release-2/play');
    expect(screen.queryByRole('link', shipWebLink)).not.toBeInTheDocument();
    await waitFor(() => expect(issueManifest).toHaveBeenCalledWith('release-2'));
  });

  function DiscTitle({ account = 'person-a' }: { account?: string }) {
    return (
      <AuthContext.Provider
        value={{
          user: {
            id: account,
            username: account,
            email: 'test@example.invalid',
            roles: [],
          },
          isAuthenticated: true,
          isLoading: false,
          error: null,
          login: vi.fn(),
          logout: vi.fn(),
          retry: vi.fn(),
        }}
      >
        <TitleDetail />
      </AuthContext.Provider>
    );
  }

  function prepareDiscCheck(isDeliveryComplete: boolean) {
    const title = createTitle();
    title.system.key = 'segacd';
    title.releases[0].isComplete = false;
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    const item = {
      role: 'rom',
      isAvailable: true,
      sizeBytes: '100',
      sha256: 'a'.repeat(64),
      contentGrant: {
        downloadUrl: '/delivery/content/test',
        expiresAt: '2099-01-01',
      },
    };
    return {
      releaseId: 'release-1',
      titleId: 'title-1',
      systemKey: 'segacd',
      isComplete: false,
      isDeliveryComplete,
      runtime: {
        packaging: 'direct_files',
        launch: {
          type: 'file',
          relativePath: 'Game.cue',
        },
      },
      items: [
        {
          ...item,
          provenance: 'Derived',
          relativePath: 'Game.cue',
        },
        {
          ...item,
          provenance: 'Original',
          relativePath: 'Track.bin',
          isAvailable: isDeliveryComplete,
        },
      ],
    };
  }

  it.each([
    true,
    false,
  ])('checks an incomplete disc only on request before offering play (delivery complete: %s)', async (isDeliveryComplete) => {
    issueManifest.mockResolvedValueOnce(prepareDiscCheck(isDeliveryComplete));
    const cache = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });
    render(
      <QueryClientProvider client={cache}>
        <DiscTitle />
      </QueryClientProvider>,
      {
        routerOptions: {
          initialEntries: [
            '/titles/title-1',
          ],
        },
      },
    );
    const play = {
      name: 'Play Now',
    };
    expect(screen.queryByRole('link', play)).toBeNull();
    expect(issueManifest).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Check playability',
      }),
    );
    if (isDeliveryComplete) {
      expect(await screen.findByRole('link', play)).toHaveAttribute(
        'href',
        '/titles/title-1/releases/release-1/play',
      );
    } else {
      expect(await screen.findByText(/complete, supported single-disc/)).toBeInTheDocument();
      expect(screen.queryByRole('link', play)).toBeNull();
    }
    expect(issueManifest).toHaveBeenCalledExactlyOnceWith({
      accountId: 'person-a',
      releaseId: 'release-1',
      signal: expect.any(AbortSignal),
    });
    const decision = cache.getQueriesData({
      queryKey: [
        'consumer',
        'disc-playability',
      ],
    });
    expect(decision).toHaveLength(1);
    expect(decision[0][1]).toMatchObject({
      status: isDeliveryComplete ? 'playable' : 'download-only',
    });
    expect(JSON.stringify(decision)).not.toMatch(
      /contentGrant|delivery\/content|Game\.cue|Track\.bin/,
    );
  });

  async function useRealDiscoveryForTitle() {
    const actual = await vi.importActual<typeof import('../hooks/useBrowserPlaybackCapability')>(
      '../hooks/useBrowserPlaybackCapability',
    );
    vi.mocked(useBrowserPlaybackCapability).mockImplementation(actual.useBrowserPlaybackCapability);
    vi.mocked(useTitleDetail).mockReturnValue({
      data: createTitle(),
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
  }

  it.each([
    'portal',
    'player',
  ])('offers a fresh discovery after a rejected %s request without exposing transport details', async (stage) => {
    await useRealDiscoveryForTitle();
    const origin = () =>
      Response.json({
        playerOrigin: 'http://player.localhost:5175',
      });
    const requests = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', requests);
    if (stage === 'player') requests.mockResolvedValueOnce(origin());
    requests
      .mockRejectedValueOnce(new TypeError('https://private.invalid/?token=sensitive'))
      .mockResolvedValueOnce(origin())
      .mockResolvedValueOnce(
        Response.json({
          schemaVersion: 1,
          protocol: 2,
          emulatorJs: {
            version: '4.2.3',
            source: 'cdn',
            dataPath: '/data/',
          },
          cores: [
            'snes9x',
          ],
          allowedParents: [
            window.location.origin,
          ],
        }),
      );
    render(<TitleDetail />);
    const button = await screen.findByRole('button', {
      name: 'Check playability',
    });
    expect(screen.getByText(/could not check browser play availability/i)).toBeVisible();
    expect(screen.queryByText(/private\.invalid|sensitive/)).toBeNull();
    expect(requests).toHaveBeenCalledTimes(stage === 'player' ? 2 : 1);
    fireEvent.click(button);
    expect(
      await screen.findByRole('link', {
        name: 'Play Now',
      }),
    ).toBeVisible();
    expect(requests).toHaveBeenCalledTimes(stage === 'player' ? 4 : 3);
    expect(issueReleaseManifest).not.toHaveBeenCalled();
  });

  it('ends stalled discovery and retries from Check playability without requesting a grant', async () => {
    await useRealDiscoveryForTitle();
    const stale = Promise.withResolvers<playerBridge.PlayerCapabilityResult>();
    const discovery = vi
      .spyOn(playerBridge, 'fetchPlayerCapability')
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce({
        status: 'available',
        capability: {
          playerOrigin: 'http://player.localhost:5175',
          emulatorJs: {
            version: '4.2.3',
            source: 'bundled',
            dataPath: '/data/',
          },
          cores: [
            'snes9x',
          ],
        },
      });
    vi.useFakeTimers();
    render(<TitleDetail />);
    await act(() => vi.advanceTimersByTimeAsync(15_010));
    expect(discovery).toHaveBeenCalledOnce();
    expect(discovery.mock.calls[0][0]?.aborted).toBe(true);
    expect(screen.getByText(/could not check browser play availability/i)).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: 'Download',
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole('link', {
        name: 'Play Now',
      }),
    ).toBeNull();
    vi.useRealTimers();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Check playability',
      }),
    );
    expect(
      await screen.findByRole('link', {
        name: 'Play Now',
      }),
    ).toBeVisible();
    await act(async () =>
      stale.resolve({
        status: 'unavailable',
        reason: 'stale',
      }),
    );
    expect(
      screen.getByRole('link', {
        name: 'Play Now',
      }),
    ).toBeVisible();
    expect(discovery).toHaveBeenCalledTimes(2);
    expect(issueManifest).not.toHaveBeenCalled();
  });

  it('aborts a stalled disc check and ignores a late grant after a successful retry', async () => {
    const manifest = prepareDiscCheck(true);
    const stale = Promise.withResolvers<typeof manifest>();
    issueManifest.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(manifest);
    vi.useFakeTimers();
    render(<DiscTitle />);
    const check = {
      name: 'Check playability',
    };
    fireEvent.click(screen.getByRole('button', check));
    await act(() => vi.advanceTimersByTimeAsync(15_010));
    expect(issueManifest).toHaveBeenCalledOnce();
    expect(issueManifest.mock.calls[0][0].signal.aborted).toBe(true);
    expect(screen.getByText(/could not check this release/i)).toBeVisible();
    expect(
      screen.queryByRole('link', {
        name: 'Play Now',
      }),
    ).toBeNull();
    vi.useRealTimers();
    fireEvent.click(screen.getByRole('button', check));
    expect(
      await screen.findByRole('link', {
        name: 'Play Now',
      }),
    ).toBeVisible();
    await act(async () =>
      stale.resolve({
        ...manifest,
        isDeliveryComplete: false,
      }),
    );
    expect(
      screen.getByRole('link', {
        name: 'Play Now',
      }),
    ).toBeVisible();
    expect(issueManifest).toHaveBeenCalledTimes(2);
  });

  it('cancels pending disc checks on account changes and when leaving game details', async () => {
    prepareDiscCheck(true);
    issueManifest.mockImplementation(() => new Promise(() => {}));
    const view = render(<DiscTitle />);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Check playability',
      }),
    );
    const { signal } = issueManifest.mock.calls[0][0];
    expect(signal.aborted).toBe(false);
    view.rerender(<DiscTitle account="person-b" />);
    expect(signal.aborted).toBe(true);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Check playability',
      }),
    );
    const current = issueManifest.mock.calls[1][0];
    expect(current.accountId).toBe('person-b');
    expect(current.signal.aborted).toBe(false);
    view.unmount();
    expect(current.signal.aborted).toBe(true);
  });

  it('refuses a manifest issued for a different title', async () => {
    issueManifest.mockResolvedValueOnce({
      ...prepareDiscCheck(true),
      titleId: 'another',
    });
    render(<DiscTitle />);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Check playability',
      }),
    );
    expect(await screen.findByText(/could not check this release/i)).toBeVisible();
    expect(
      screen.queryByRole('link', {
        name: 'Play Now',
      }),
    ).toBeNull();
  });

  it('keeps unsupported platforms download-only after a failed capability check', () => {
    const title = createTitle();
    title.system.key = 'unsupported';
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
    } as ReturnType<typeof useTitleDetail>);
    vi.mocked(useBrowserPlaybackCapability).mockReturnValue({
      isLoading: false,
      isError: true,
    } as ReturnType<typeof useBrowserPlaybackCapability>);
    render(<TitleDetail />);
    expect(
      screen.queryByRole('button', {
        name: 'Check playability',
      }),
    ).toBeNull();
    expect(
      screen.getByRole('link', {
        name: 'Download',
      }),
    ).toBeVisible();
  });

  it('keeps unsupported platforms Download-only on detail actions', () => {
    vi.mocked(useTitleDetail).mockReturnValue({
      data: {
        ...createTitle(),
        system: {
          key: 'psx',
          name: 'PlayStation',
          compactLabel: 'PlayStation',
        },
      },
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);

    render(<TitleDetail />, {
      routerOptions: {
        initialEntries: [
          '/titles/title-1',
        ],
      },
    });

    expect(
      screen.queryByRole('link', {
        name: /play now/i,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByText(/not mapped to a browser emulator core/i).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByRole('link', {
        name: /download/i,
      }).length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('hides Play when the dedicated player is unavailable', () => {
    vi.mocked(useBrowserPlaybackCapability).mockReturnValue({
      data: {
        status: 'unavailable',
        reason: 'Browser playback is not configured for this portal origin.',
      },
      isLoading: false,
    } as ReturnType<typeof useBrowserPlaybackCapability>);
    vi.mocked(useTitleDetail).mockReturnValue({
      data: createTitle(),
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);

    render(<TitleDetail />, {
      routerOptions: {
        initialEntries: [
          '/titles/title-1',
        ],
      },
    });

    expect(
      screen.queryByRole('link', {
        name: /play now/i,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByText(/not configured for this portal origin/i).length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('hides the placeholder behind hero and Details covers unless the artwork fails', async () => {
    const title = createTitle();
    title.artwork = [
      {
        role: 'Poster',
        assetId: 'box',
        contentVersion: 'v1',
        url: '/artwork/box/poster/v1',
        width: 300,
        height: 450,
        originalWidth: 600,
        originalHeight: 900,
        fit: 'Contain',
        fallbackReason: 'None',
        variants: [],
      },
    ];
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
    } as ReturnType<typeof useTitleDetail>);
    const { container } = render(<TitleDetail />);
    const posters = [
      await screen.findByAltText('Super Metroid box art'),
      container.querySelector('.romd-detail-poster img'),
    ];
    for (const image of posters) {
      if (!image?.parentElement) throw new Error('Missing title poster');
      const frame = image.parentElement;
      const placeholder = within(frame).getByText('SM');
      expect(frame).toHaveStyle({
        aspectRatio: '2 / 3',
      });
      expect(image).toHaveStyle({
        objectFit: 'contain',
      });
      expect(placeholder).not.toBeVisible();
      fireEvent.load(image);
      expect(image).toBeVisible();
      expect(placeholder).not.toBeVisible();
      expect(frame.style.backgroundColor).toBe('');
      fireEvent.error(image);
      expect(placeholder).toBeVisible();
    }
  });

  it('uses a cinematic backdrop and falls back to poster composition after an image error', () => {
    const backdrop = {
      role: 'Backdrop',
      assetId: 'scene',
      contentVersion: 'v1',
      url: '/artwork/scene/backdrop/v1',
      width: 1920,
      height: 1080,
      originalWidth: 1920,
      originalHeight: 1080,
      fit: 'Cover',
      fallbackReason: 'None',
      variants: [],
    };
    vi.mocked(useTitleDetail).mockReturnValue({
      data: {
        ...createTitle(),
        artwork: [
          backdrop,
        ],
      },
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    const { container } = render(<TitleDetail />, {});
    const overview = screen.getByRole('region', {
      name: /Super Metroid overview/i,
    });
    expect(overview).toHaveAttribute('data-has-backdrop', 'true');
    const image = container.querySelector('img[src*="/artwork/scene/"]');
    if (!image) throw new Error('Missing overview artwork');
    expect(image).toHaveAttribute('fetchpriority', 'high');
    fireEvent.error(image);
    expect(overview).not.toHaveAttribute('data-has-backdrop');
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Super Metroid',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: 'Play Now',
      }),
    ).toBeInTheDocument();
  });

  it('marks the current version and only loads files when a release is opened', async () => {
    const title = createTitle();
    title.releases.push({
      ...title.releases[0],
      id: 'release-2',
      regions: [
        'Europe',
      ],
    });
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    render(<TitleDetail />, {
      routerOptions: {
        initialEntries: [
          '/titles/title-1?tab=releases',
        ],
      },
    });
    const usa = screen.getByRole('button', {
      name: /USA.*Rev 1.*Files/,
    });
    expect(usa).toHaveAttribute('aria-current', 'true');
    expect(usa).toHaveAttribute('aria-expanded', 'false');
    expect(issueManifest).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', {
        name: /Europe/,
      }),
    );
    expect(
      screen.getByRole('link', {
        name: 'Play Now',
      }),
    ).toHaveAttribute('href', '/titles/title-1/releases/release-2/play');
    const europe = screen.getByRole('button', {
      name: /Europe.*Files/,
    });
    expect(europe).toHaveAttribute('aria-expanded', 'true');
    expect(europe).toHaveAttribute('aria-current', 'true');
    await waitFor(() => expect(issueManifest).toHaveBeenCalledWith('release-2'));
    fireEvent.click(europe);
    expect(europe).toHaveAttribute('aria-expanded', 'false');
    expect(europe).toHaveAttribute('aria-current', 'true');
  });

  it('distinguishes same-region revisions and languages in the version menu', async () => {
    const title = createTitle();
    title.releases.push(
      {
        ...title.releases[0],
        id: 'release-2',
        revision: 'Rev 2',
      },
      {
        ...title.releases[0],
        id: 'release-3',
        revision: 'Rev 2',
        languages: [
          'French',
          'Japanese',
        ],
      },
    );
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    render(<TitleDetail />, {
      routerOptions: {
        initialEntries: [
          '/titles/title-1',
        ],
      },
    });
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Choose version',
        description: 'USA · Rev 1',
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole('menuitem', {
          name: /USA · Rev 1 Default English/,
        }),
      ).toBeVisible(),
    );
    expect(
      screen.getByRole('menuitem', {
        name: /USA · Rev 2 English/,
      }),
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole('menuitem', {
        name: /USA · Rev 2 French, Japanese/,
      }),
    );
    expect(
      await screen.findByRole('button', {
        name: 'Choose version',
        description: 'USA · Rev 2 · French, Japanese',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('link', {
        name: 'Play Now',
      }),
    ).toHaveAttribute('href', '/titles/title-1/releases/release-3/play');
    expect(
      screen.getByRole('link', {
        name: 'Play Now',
      }),
    ).toHaveAccessibleDescription('USA · Rev 2 · French, Japanese');
    expect(issueReleaseManifest).not.toHaveBeenCalled();
    expect(issueManifest).not.toHaveBeenCalled();
  });

  it('opens artwork-only titles and browses unique images with buttons and arrow keys', async () => {
    const title = createTitle();
    const asset = {
      role: 'Hero',
      assetId: 'landscape',
      contentVersion: 'scene-hash',
      url: '/artwork/landscape/hero/scene-hash',
      width: 960,
      height: 540,
      originalWidth: 960,
      originalHeight: 540,
      fit: 'Contain',
      fallbackReason: 'None',
      variants: [],
    };
    title.media = [];
    title.artwork = [
      asset,
      {
        ...asset,
        role: 'Backdrop',
        assetId: 'background',
        url: '/artwork/background/large/scene-hash',
      },
      {
        ...asset,
        role: 'Logo',
        assetId: 'mark',
        contentVersion: 'logo-hash',
        url: '/artwork/mark/logo/logo-hash',
      },
    ];
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
    } as ReturnType<typeof useTitleDetail>);
    render(<TitleDetail />, {
      routerOptions: {
        initialEntries: [
          '/titles/title-1?tab=media',
        ],
      },
    });
    const panel = within(
      screen.getByRole('tabpanel', {
        name: 'Media',
      }),
    );
    expect(
      panel.queryByRole('heading', {
        name: 'Screenshots',
      }),
    ).not.toBeInTheDocument();
    expect(panel.getAllByRole('button')).toHaveLength(2);
    fireEvent.click(
      panel.getByRole('button', {
        name: /view banner/i,
      }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Banner',
    });
    const next = within(dialog).getByRole('button', {
      name: 'Next image',
    });
    fireEvent.click(next);
    expect(dialog).toHaveAccessibleName('Logo');
    fireEvent.keyDown(next, {
      key: 'ArrowRight',
    });
    expect(dialog).toHaveAccessibleName('Banner');
    fireEvent.keyDown(next, {
      key: 'ArrowLeft',
    });
    expect(dialog).toHaveAccessibleName('Logo');
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'Previous image',
      }),
    );
    expect(dialog).toHaveAccessibleName('Banner');
  });

  it('puts screenshots first, includes the legacy cover once and skips unsupported media', () => {
    const title = createTitle();
    title.artwork = [
      {
        role: 'Poster',
        assetId: null,
        contentVersion: 'media-cover',
        url: '/media/cover',
        width: null,
        height: null,
        originalWidth: null,
        originalHeight: null,
        fit: 'Contain',
        fallbackReason: 'LegacyCover',
        variants: [],
      },
    ];
    title.media.push({
      id: 'clip',
      type: 'Video',
      url: '/media/clip',
      isPrimary: false,
    });
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
    } as ReturnType<typeof useTitleDetail>);
    render(<TitleDetail />, {
      routerOptions: {
        initialEntries: [
          '/titles/title-1?tab=media',
        ],
      },
    });
    const panel = within(
      screen.getByRole('tabpanel', {
        name: 'Media',
      }),
    );
    expect(panel.getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
      'Screenshots',
      'Artwork',
    ]);
    expect(
      panel.getAllByRole('region').map((region) => region.getAttribute('aria-labelledby')),
    ).toEqual(panel.getAllByRole('heading').map((heading) => heading.id));
    expect(panel.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(
      [
        'View screenshot',
        'View cover',
      ],
    );
  });

  it('honors release deep links and safely defaults an unavailable media tab', () => {
    const title = createTitle();
    title.media = [];
    title.releases.push({
      ...title.releases[0],
      id: 'release-2',
      regions: [
        'Europe',
      ],
    });
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    render(<TitleDetail />, {
      routerOptions: {
        initialEntries: [
          '/titles/title-1?release=release-2&tab=media',
        ],
      },
    });
    expect(
      screen.getByRole('link', {
        name: 'Play Now',
      }),
    ).toHaveAttribute('href', '/titles/title-1/releases/release-2/play');
    expect(
      screen.getByRole('tab', {
        name: 'Details',
      }),
    ).toHaveAttribute('aria-selected', 'true');
    expect(
      screen.queryByRole('tab', {
        name: /Media/,
      }),
    ).not.toBeInTheDocument();
  });

  it('promotes the saved version over the default, keeping a normal launch available', () => {
    const title = createTitle();
    title.releases.push({
      ...title.releases[0],
      id: 'release-2',
      regions: [
        'Europe',
      ],
    });
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
    } as ReturnType<typeof useTitleDetail>);
    vi.mocked(useTitleResume).mockReturnValue({
      failedReleaseId: undefined,
      checking: false,
      retry: undefined,
      resume: {
        saveId: 'a'.repeat(64),
        releaseId: 'release-2',
        point: {
          slot: 'quick',
          savedAt: 1760000000000,
        },
      },
    });
    function PlayerDestination() {
      const { state } = useLocation();
      return (
        <output>
          {state.resume.releaseId} {state.resume.slot} {state.titleReturn.href}
        </output>
      );
    }
    render(
      <Routes>
        <Route
          path="/titles/:titleId"
          element={<TitleDetail />}
        />
        <Route
          path="/titles/:titleId/releases/:releaseId/play"
          element={<PlayerDestination />}
        />
      </Routes>,
      {
        routerOptions: {
          initialEntries: [
            {
              pathname: '/titles/title-1',
              state: {
                titleReturn: {
                  href: '/collections/series',
                },
              },
            },
          ],
        },
      },
    );
    const resume = screen.getByRole('button', {
      name: 'Resume',
    });
    expect(resume).not.toHaveAttribute('href');
    expect(resume.textContent).toBe('Resume');
    const version = screen.getByRole('button', {
      name: 'Choose version',
      description: 'Europe · Rev 1',
    });
    expect(version).toHaveTextContent('Europe · Rev 1');
    expect(resume).toHaveAccessibleDescription(/Europe · Rev 1/);
    expect(screen.getByText(/Quick save/)).toBeVisible();
    expect(resume).toHaveAccessibleDescription(/Quick save/);
    expect(resume).toHaveAttribute('data-controller-select', 'Resume');
    expect(resume).toHaveAccessibleDescription(/This browser/);
    expect(
      screen.getByRole('link', {
        name: 'Start normally',
      }),
    ).toHaveAttribute('href', '/titles/title-1/releases/release-2/play');
    fireEvent.click(resume);
    expect(screen.getByText('release-2 quick /collections/series')).toBeVisible();
  });

  it('gives a transient browser save confirmation without replacing Resume or replaying it on return', () => {
    const cache = new QueryClient();
    const savedAt = Date.now();
    const saveId = '9'.repeat(64);
    confirmExitSave(cache, saveId, savedAt, 2520);
    vi.mocked(useTitleDetail).mockReturnValue({
      data: createTitle(),
    } as ReturnType<typeof useTitleDetail>);
    vi.mocked(useTitleResume).mockReturnValue({
      failedReleaseId: undefined,
      checking: false,
      retry: undefined,
      resume: {
        saveId,
        releaseId: 'release-1',
        point: {
          slot: 'resume',
          savedAt,
        },
      },
    });
    const visit = () =>
      render(
        <QueryClientProvider client={cache}>
          <TitleDetail />
        </QueryClientProvider>,
      );
    const first = visit();
    expect(
      screen.getByRole('button', {
        name: 'Resume',
      }),
    ).toHaveAccessibleDescription(/Saved in this browser · 42m played/);
    first.unmount();
    visit();
    expect(
      screen.getByRole('button', {
        name: 'Resume',
      }),
    ).toHaveAccessibleDescription(/This browser/);
    expect(screen.queryByText(/42m played/)).not.toBeInTheDocument();
  });
  it('keeps a numbered save out of the button label and omits the selector for one version', () => {
    vi.mocked(useTitleDetail).mockReturnValue({
      data: createTitle(),
    } as ReturnType<typeof useTitleDetail>);
    vi.mocked(useTitleResume).mockReturnValue({
      failedReleaseId: undefined,
      checking: false,
      retry: undefined,
      resume: {
        saveId: 'a'.repeat(64),
        releaseId: 'release-1',
        point: {
          slot: '3',
          savedAt: 1760000000000,
        },
      },
    });
    render(<TitleDetail />);
    const resume = screen.getByRole('button', {
      name: 'Resume',
    });
    expect(resume.textContent).toBe('Resume');
    expect(resume).toHaveAccessibleDescription(/Slot 3.*This browser/);
    expect(
      screen.queryByRole('button', {
        name: 'Choose version',
      }),
    ).not.toBeInTheDocument();
  });

  it('prevents a fresh start during a save check and offers an explicit retry on failure', () => {
    const title = createTitle();
    title.releases.push({
      ...title.releases[0],
      id: 'release-2',
      regions: [
        'Europe',
      ],
    });
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
    } as ReturnType<typeof useTitleDetail>);
    vi.mocked(useTitleResume).mockReturnValue({
      failedReleaseId: undefined,
      resume: null,
      checking: true,
      retry: undefined,
    });
    const { rerender } = render(<TitleDetail />);
    expect(
      screen.getByRole('button', {
        name: 'Checking browser save',
      }),
    ).toBeDisabled();
    expect(
      screen.queryByRole('link', {
        name: /Play Now|Start normally/,
      }),
    ).toBeNull();
    const retry = vi.fn();
    vi.mocked(useTitleResume).mockReturnValue({
      failedReleaseId: 'release-2',
      resume: null,
      checking: false,
      retry,
    });
    rerender(<TitleDetail />);
    const check = screen.getByRole('button', {
      name: 'Check again',
    });
    expect(check).toHaveAccessibleDescription(/Couldn’t check the save/);
    expect(
      screen.getByRole('link', {
        name: 'Start normally',
      }),
    ).toHaveAttribute('href', '/titles/title-1/releases/release-2/play');
    fireEvent.click(check);
    expect(retry).toHaveBeenCalledOnce();
  });

  it('offers the entire gallery from a named action and preserves the fifth thumbnail', async () => {
    const title = createTitle();
    for (let n = 2; n <= 7; n++)
      title.media.push({
        id: String(n),
        type: 'Screenshot',
        url: `/media/test${n}`,
        isPrimary: false,
      });
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
    } as ReturnType<typeof useTitleDetail>);
    render(<TitleDetail />);
    expect(
      screen.getAllByRole('button', {
        name: /View screenshot/,
      }),
    ).toHaveLength(5);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'View all 7 screenshots',
      }),
    );
    const viewer = within(await screen.findByRole('dialog'));
    expect(viewer.getByText('1 of 7')).toBeVisible();
    fireEvent.click(
      viewer.getByRole('button', {
        name: 'Previous image',
      }),
    );
    expect(viewer.getByText('7 of 7')).toBeVisible();
  });

  it('finds the next game across a collection page boundary while keeping Back on Home', () => {
    const title = createTitle();
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
    } as ReturnType<typeof useTitleDetail>);
    const before = {
      ...title,
      id: 'before',
      name: 'Earlier game',
      releaseCount: 1,
    };
    const after = {
      ...before,
      id: 'after',
      name: 'Next game',
    };
    const fetchNextPage = vi.fn();
    const members = (items: (typeof before)[], hasNextPage: boolean) =>
      vi.mocked(useCollectionTitles).mockReturnValue({
        data: {
          pages: [
            {
              items: [
                before,
              ],
            },
            {
              items,
            },
          ],
        },
        hasNextPage,
        fetchNextPage,
      } as unknown as ReturnType<typeof useCollectionTitles>);
    try {
      members([], true);
      const { rerender } = render(<TitleDetail />, {
        routerOptions: {
          initialEntries: [
            {
              pathname: '/titles/title-1',
              state: {
                titleReturn: {
                  href: '/',
                  collectionId: 'series',
                },
              },
            },
          ],
        },
      });
      expect(fetchNextPage).toHaveBeenCalledOnce();
      expect(screen.queryByText(/More from/)).toBeNull();
      members(
        [
          {
            ...title,
            releaseCount: 1,
          },
        ],
        true,
      );
      rerender(<TitleDetail />);
      expect(
        screen.getByRole('link', {
          name: 'Home',
        }),
      ).toHaveAttribute('href', '/');
      expect(
        screen.getByRole('link', {
          name: /More from/,
        }),
      ).toHaveAttribute('href', '/collections/series');
      members(
        [
          {
            ...title,
            releaseCount: 1,
          },
          after,
        ],
        false,
      );
      rerender(<TitleDetail />);
      expect(
        screen.getByRole('link', {
          name: 'Next game',
        }),
      ).toHaveAttribute('href', '/titles/after');
    } finally {
      vi.mocked(useCollectionTitles).mockReturnValue({} as ReturnType<typeof useCollectionTitles>);
    }
  });

  it('keeps the originating series in curator order, with its note and without the current title', () => {
    const title = createTitle();
    vi.mocked(useTitleDetail).mockReturnValue({
      data: title,
    } as ReturnType<typeof useTitleDetail>);
    vi.mocked(useCollectionDetail).mockReturnValue({
      data: {
        name: 'The series',
        description: 'Begin with the originals.',
      },
    } as ReturnType<typeof useCollectionDetail>);
    vi.mocked(useCatalogSearch).mockClear();
    const items = [
      'Third',
      'First',
      'Second',
    ].map((name, index) => ({
      ...title,
      name,
      id: `title-${index}`,
      releaseCount: 1,
    }));
    vi.mocked(useCollectionTitles).mockReturnValue({
      data: {
        pages: [
          {
            items,
          },
        ],
      },
    } as unknown as ReturnType<typeof useCollectionTitles>);
    try {
      render(<TitleDetail />, {
        routerOptions: {
          initialEntries: [
            {
              pathname: '/titles/title-1',
              state: {
                titleReturn: {
                  href: '/collections/series',
                  label: 'The series',
                },
              },
            },
          ],
        },
      });
      expect(screen.getByText('Begin with the originals.')).toBeVisible();
      expect(
        screen
          .getAllByRole('link', {
            name: /Third|First|Second/,
          })
          .map((link) => link.getAttribute('aria-label')),
      ).toEqual([
        'Third',
        'Second',
      ]);
      expect(useCatalogSearch).not.toHaveBeenCalled();
    } finally {
      vi.mocked(useCollectionDetail).mockReturnValue({} as ReturnType<typeof useCollectionDetail>);
      vi.mocked(useCollectionTitles).mockReturnValue({} as ReturnType<typeof useCollectionTitles>);
    }
  });

  it('does not offer play before the browser capability check completes', () => {
    vi.mocked(useTitleDetail).mockReturnValue({
      data: createTitle(),
      isLoading: false,
      isError: false,
    } as ReturnType<typeof useTitleDetail>);
    vi.mocked(useBrowserPlaybackCapability).mockReturnValue({
      isLoading: true,
    } as ReturnType<typeof useBrowserPlaybackCapability>);
    render(<TitleDetail />, {});
    expect(
      screen.getByRole('button', {
        name: 'Checking play availability',
      }),
    ).toBeDisabled();
    expect(
      screen.queryByRole('link', {
        name: 'Play Now',
      }),
    ).not.toBeInTheDocument();
  });
});

function createTitle(): ConsumerTitleDetail {
  return {
    id: 'title-1',
    system: {
      key: 'snes',
      name: 'Super Nintendo Entertainment System',
      compactLabel: 'SNES',
    },
    name: 'Super Metroid',
    description: 'Explore planet Zebes.',
    publisher: 'Nintendo',
    developer: 'Nintendo R&D1',
    genre: 'Action',
    releaseDate: '1994-03-19',
    players: '1',
    rating: '9.4',
    media: [
      {
        id: 'media-1',
        type: 'Cover',
        url: '/media/cover',
        isPrimary: true,
      },
      {
        id: 'media-2',
        type: 'Screenshot',
        url: '/media/screenshot',
        isPrimary: false,
      },
    ],
    defaultReleaseId: 'release-1',
    releases: [
      {
        id: 'release-1',
        name: 'Super Metroid',
        revision: 'Rev 1',
        regions: [
          'USA',
        ],
        languages: [
          'English',
        ],
        sizeBytes: '3145728',
        isComplete: true,
      },
    ],
  };
}
