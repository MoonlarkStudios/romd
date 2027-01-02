import { ActionIcon, AppShell, Box, Burger, Group, Modal, Stack, Text } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { romdLayout } from '@romd/foundation';
import romdWordmark from '@romd/foundation/brand/romd-wordmark.svg';
import romdWordmarkDark from '@romd/foundation/brand/romd-wordmark-cream.svg';
import { IconArrowRight, IconKeyboard, IconSearch } from '@tabler/icons-react';
import { type FormEvent, type MouseEvent, Suspense, useEffect, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../../contexts/AuthContext';
import { useLibrarySelection } from '../../contexts/LibrarySession';
import { useBrowserPlaybackCapability } from '../../hooks/useBrowserPlaybackCapability';
import { InstantSearch } from '../discovery/SearchResults';
import { useRecentSearches } from '../discovery/useRecentSearches';
import { ControllerKeyboard } from '../navigation/ControllerKeyboard';
import { PortalNavigation } from '../navigation/PortalNavigation';
import { QuickMenu } from '../navigation/QuickMenu';
import { captureBrowseOrigin, readReturnContext } from '../navigation/titleNavigation';
import { useReturnScrollRestoration } from '../navigation/useReturnScrollRestoration';
import { StatusState } from '../status/StatusState';
import { AccountMenu } from './AccountMenu';

const navItems = [
  {
    label: 'Home',
    path: '/',
  },
  {
    label: 'Browse',
    path: '/library',
  },
  {
    label: 'Collections',
    path: '/collections',
  },
  {
    label: 'Consoles',
    path: '/systems',
  },
  {
    label: 'My Games',
    path: '/my-games',
  },
];

const mainContentId = 'main-content';

const titleSectionPaths = {
  home: '/',
  browse: '/library',
  collections: '/collections',
  systems: '/systems',
  personal: '/my-games',
} as const;

function isNavActive(path: string, pathname: string, state: unknown): boolean {
  if (pathname.startsWith('/titles/'))
    return path === titleSectionPaths[readReturnContext(state).section];
  if (pathname === '/play-later' || pathname === '/activity' || pathname.startsWith('/activity/'))
    return path === '/my-games';

  return pathname === path || pathname.startsWith(`${path}/`);
}

export function AppLayout({ accountOnly = false }: { accountOnly?: boolean }) {
  const libraries = useLibrarySelection();
  const searchLibrary =
    libraries && libraries.choices.length > 1 ? libraries.current.name : undefined;
  const searchTitle = searchLibrary ? `Search ${searchLibrary}` : 'Search games and collections';
  const [opened, { toggle, close }] = useDisclosure();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // Discovery belongs to the authenticated browsing session. Cards can move
  // between shelves when play history arrives without cancelling its transfer.
  useBrowserPlaybackCapability();
  useReturnScrollRestoration();
  const [keyboard, setKeyboard] = useState<HTMLInputElement>();
  const history = useRecentSearches();
  const [searchOpened, setSearchOpened] = useState(false);
  const [search, setSearch] = useState('');
  const featuredGame = useState<ConsumerTitleCard | null>(null);
  const [scrolled, setScrolled] = useState(() => window.scrollY > 16);

  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 16);
    window.addEventListener('scroll', update, {
      passive: true,
    });
    return () => window.removeEventListener('scroll', update);
  }, []);

  const openSearch = () => {
    setSearch(
      location.pathname === '/library' ? (new URLSearchParams(location.search).get('q') ?? '') : '',
    );
    setSearchOpened(true);
  };

  const handleLogout = () => {
    logout();
    navigate('/login', {
      replace: true,
    });
  };

  // Focus the content directly: a fragment link would add a history entry the router reads as navigation.
  const skipToContent = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    document.getElementById(mainContentId)?.focus();
  };

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    showResults(search.trim());
  };

  const showResults = (query: string) => {
    history.remember(query);
    navigate(query ? `/library?q=${encodeURIComponent(query)}` : '/library', {
      state: {
        catalogSearch: true,
        browseOrigin: location.pathname === '/library' ? captureBrowseOrigin(location) : undefined,
      },
    });
    close();
    setSearchOpened(false);
  };

  return (
    <AppShell
      className="romd-consumer-shell"
      header={{
        height: romdLayout.headerHeight,
      }}
      navbar={{
        width: 220,
        breakpoint: 'sm',
        collapsed: {
          desktop: true,
          mobile: !opened,
        },
      }}
      padding={0}
      styles={{
        root: {
          background: 'transparent',
        },
        navbar: {
          background: 'color-mix(in srgb, var(--romd-bg) 97%, transparent)',
          borderColor: 'var(--romd-border-subtle)',
        },
      }}
    >
      <a
        className="romd-body romd-skip-link"
        data-controller-skip
        href={`#${mainContentId}`}
        onClick={skipToContent}
      >
        Skip to content
      </a>
      <PortalNavigation
        sections={navItems}
        sectionIndex={navItems.findIndex((item) =>
          isNavActive(item.path, location.pathname, location.state),
        )}
        closeDrawer={close}
        openKeyboard={setKeyboard}
      />
      <AppShell.Header
        data-controller-header
        className="romd-header"
        data-scrolled={scrolled || opened || undefined}
      >
        <Box
          h="100%"
          px="var(--romd-content-gutter)"
          style={{
            display: 'grid',
            gridTemplateColumns: 'auto minmax(0, 1fr) auto',
            alignItems: 'center',
            gap: romdLayout.headerControlGap,
          }}
        >
          {/* Left — brand + primary nav */}
          <Group
            gap="lg"
            wrap="nowrap"
            style={{
              justifySelf: 'start',
              minWidth: 0,
            }}
          >
            <Group
              gap={romdLayout.headerControlGap}
              wrap="nowrap"
            >
              <Burger
                data-controller-action="drawer"
                aria-label={opened ? 'Close navigation' : 'Open navigation'}
                opened={opened}
                onClick={toggle}
                hiddenFrom="sm"
                size="sm"
                w={romdLayout.headerControlSize}
                h={romdLayout.headerControlSize}
              />

              <Box
                component={Link}
                to="/"
                className="romd-brand"
                data-controller-skip
                aria-label="ROMD home"
                style={{
                  textDecoration: 'none',
                  color: 'inherit',
                }}
              >
                <span
                  className="romd-brand-icon"
                  aria-hidden="true"
                />
                <Box
                  component="span"
                  className="romd-brand-wordmark"
                  visibleFrom="xs"
                  aria-hidden="true"
                >
                  <img
                    className="romd-brand-wordmark-light"
                    src={romdWordmark}
                    alt=""
                  />
                  <img
                    className="romd-brand-wordmark-dark"
                    src={romdWordmarkDark}
                    alt=""
                  />
                </Box>
              </Box>
            </Group>

            <Box
              component="nav"
              aria-label="Main"
              visibleFrom="sm"
            >
              <Group
                component="ul"
                className="romd-plain-list"
                gap={4}
                wrap="nowrap"
              >
                {navItems.map((item) => (
                  <li key={item.path}>
                    <Text
                      className="romd-card-title romd-primary-nav"
                      aria-current={
                        isNavActive(item.path, location.pathname, location.state)
                          ? 'page'
                          : undefined
                      }
                      component={Link}
                      to={item.path}
                    >
                      {item.label}
                    </Text>
                  </li>
                ))}
              </Group>
            </Box>
          </Group>

          <Box />

          {/* Right — user */}
          <Group
            gap={romdLayout.headerControlGap}
            wrap="nowrap"
            style={{
              justifySelf: 'end',
            }}
          >
            <ActionIcon
              variant="subtle"
              color="gray"
              size={romdLayout.headerControlSize}
              aria-label={searchLibrary ? searchTitle : 'Search games'}
              aria-keyshortcuts="/"
              title={`${searchTitle} (/)`}
              className="romd-catalog-search"
              data-controller-action="search"
              onClick={openSearch}
            >
              <IconSearch size={20} />
              <span
                className="romd-catalog-search-label"
                aria-hidden
              >
                <span>
                  Search
                  {searchLibrary && <span className="romd-search-library"> {searchLibrary}</span>}
                </span>
                <kbd>/</kbd>
              </span>
            </ActionIcon>
            <QuickMenu />
            <AccountMenu
              key={user?.id}
              user={user}
              onSignOut={handleLogout}
            />
          </Group>
        </Box>
      </AppShell.Header>

      <Modal
        opened={searchOpened}
        onClose={() => setSearchOpened(false)}
        title={searchTitle}
        size="lg"
        centered
      >
        <search>
          <Box
            component="form"
            onSubmit={handleSearchSubmit}
            data-controller-search
            w="100%"
            style={{
              justifySelf: 'center',
            }}
          >
            <Group
              gap="sm"
              px="sm"
              h={40}
              wrap="nowrap"
              className="romd-header-search"
              style={{
                border: '1px solid var(--romd-border)',
                borderRadius: 'var(--mantine-radius-md)',
                background: 'var(--romd-panel)',
              }}
            >
              <IconSearch
                size={18}
                color="var(--mantine-color-dark-2)"
                aria-hidden
              />
              <Box
                component="input"
                type="search"
                enterKeyHint="search"
                data-autofocus
                value={search}
                onChange={(event) => setSearch(event.currentTarget.value)}
                placeholder="Find a game or collection"
                aria-label="Search"
                style={{
                  flex: 1,
                  minWidth: 0,
                  color: 'var(--mantine-color-dark-0)',
                  background: 'transparent',
                  border: 0,
                  outline: 0,
                  font: 'inherit',
                }}
              />
              <ActionIcon
                type="button"
                variant="subtle"
                color="gray"
                aria-label="Open on-screen keyboard"
                onClick={(event) => {
                  const input = event.currentTarget.form?.querySelector('input');
                  if (input) setKeyboard(input);
                }}
              >
                <IconKeyboard size={19} />
              </ActionIcon>
              <ActionIcon
                type="submit"
                variant="light"
                aria-label="Submit search"
              >
                <IconArrowRight size={18} />
              </ActionIcon>
            </Group>
          </Box>
        </search>
        {searchOpened && !accountOnly && (
          <Stack mt="md">
            <InstantSearch
              query={search}
              select={showResults}
              history={history}
              open={() => {
                history.remember(search);
                close();
                setSearchOpened(false);
              }}
            />
          </Stack>
        )}
      </Modal>

      {keyboard && (
        <ControllerKeyboard
          input={keyboard}
          onClose={() => setKeyboard(undefined)}
        />
      )}
      <AppShell.Navbar
        aria-label="Main"
        p="md"
        hiddenFrom="sm"
        inert={!opened}
        data-controller-drawer={opened || undefined}
      >
        <Stack
          component="ul"
          className="romd-plain-list"
          gap="xs"
        >
          {navItems.map((item) => (
            <li key={item.path}>
              <Text
                component={Link}
                to={item.path}
                aria-current={
                  isNavActive(item.path, location.pathname, location.state) ? 'page' : undefined
                }
                fw={600}
                p="sm"
                c={isNavActive(item.path, location.pathname, location.state) ? 'mint.4' : 'inherit'}
                style={{
                  borderRadius: 'var(--mantine-radius-sm)',
                  textDecoration: 'none',
                }}
                onClick={close}
              >
                {item.label}
              </Text>
            </li>
          ))}
        </Stack>
      </AppShell.Navbar>

      <AppShell.Main
        id={mainContentId}
        tabIndex={-1}
      >
        <Box
          px="var(--romd-content-gutter)"
          py="xl"
          maw={
            location.pathname === '/' ||
            location.pathname === '/library' ||
            location.pathname === '/collections' ||
            location.pathname === '/systems' ||
            /^\/titles\/[^/]+$/.test(location.pathname)
              ? 'none'
              : 'var(--romd-content-max)'
          }
          mx="auto"
        >
          <Suspense
            fallback={
              <StatusState
                kind="loading"
                label="Loading page"
              />
            }
          >
            <Outlet context={featuredGame} />
          </Suspense>
        </Box>
      </AppShell.Main>
    </AppShell>
  );
}
