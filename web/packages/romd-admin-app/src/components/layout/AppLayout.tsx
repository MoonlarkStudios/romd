import { AppShell } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { romdLayout } from '@romd/foundation';
import { Suspense, useEffect, useRef } from 'react';
import { Outlet, useLocation, useNavigationType } from 'react-router';
import { useDashboardStatusBar } from '../../hooks/api/useDashboardStatusBar';
import { JobSocketProvider } from '../../hooks/realtime/JobSocketContext';
import { SystemSocketProvider } from '../../hooks/realtime/SystemSocketContext';
import { usePermissions } from '../../hooks/usePermissions';
import { DraftGuardProvider } from '../Administration/DraftGuard';
import { LoadingState } from '../AsyncBoundary/LoadingState';
import { SpotlightSearch } from '../SpotlightSearch';
import { StatusBar } from '../StatusBar/StatusBar';
import { workspaceSections } from './destinations';
import { Header } from './Header';
import { Navbar } from './Navbar';
import classes from './Shell.module.css';

const STATUS_BAR_HEIGHT = 32;

export function AppLayout() {
  const [opened, { toggle, close }] = useDisclosure();
  const { data: statusBar, isLoading, isError } = useDashboardStatusBar();

  const main = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const navigation = useNavigationType();
  const previous = useRef(pathname);
  const section = workspaceSections(usePermissions())
    .flatMap((group) => group.items)
    .find((item) => pathname === item.path || pathname.startsWith(`${item.path}/`));
  useEffect(() => {
    if (previous.current !== pathname && navigation === 'PUSH') {
      close();
      if (!main.current?.contains(document.activeElement))
        main.current?.focus({
          preventScroll: true,
        });
    }
    previous.current = pathname;
  }, [
    pathname,
    navigation,
    close,
  ]);
  useEffect(() => {
    const content = main.current;
    if (!content) return;
    const update = () => {
      const title = content.querySelector('h1')?.textContent?.trim() || section?.label;
      const next = title ? `${title} · ROMD Admin` : 'ROMD Admin';
      if (document.title !== next) document.title = next;
    };
    update();
    // Detail headings can arrive after both the route bundle and its query.
    const observer = new MutationObserver(update);
    observer.observe(content, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [
    section?.label,
  ]);
  return (
    <JobSocketProvider>
      <SystemSocketProvider>
        <SpotlightSearch />
        <AppShell
          style={{
            '--romd-admin-status-bar-height': `${STATUS_BAR_HEIGHT}px`,
          }}
          header={{
            height: romdLayout.headerHeight,
          }}
          navbar={{
            width: 250,
            breakpoint: 'sm',
            collapsed: {
              mobile: !opened,
            },
          }}
          padding="md"
        >
          <button
            type="button"
            className={classes.skip}
            onClick={(event) => {
              event.preventDefault();
              close();
              main.current?.focus();
            }}
          >
            Skip to content
          </button>
          <AppShell.Header data-order-toolbar="">
            <Header
              opened={opened}
              toggle={toggle}
            />
          </AppShell.Header>

          <AppShell.Navbar>
            <Navbar onNavigate={close} />
          </AppShell.Navbar>

          <AppShell.Main
            ref={main}
            id="admin-content"
            tabIndex={-1}
            className={classes.main}
            style={{
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              paddingBottom: `calc(var(--mantine-spacing-md) + ${STATUS_BAR_HEIGHT}px)`,
            }}
          >
            <DraftGuardProvider>
              <Suspense fallback={<LoadingState />}>
                <Outlet />
              </Suspense>
            </DraftGuardProvider>
          </AppShell.Main>
        </AppShell>

        <StatusBar
          health={statusBar?.health}
          coverage={statusBar?.coverage}
          storage={statusBar?.storage}
          isLoading={isLoading}
          isError={isError}
        />
      </SystemSocketProvider>
    </JobSocketProvider>
  );
}
