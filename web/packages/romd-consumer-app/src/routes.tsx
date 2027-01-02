import { lazy } from 'react';
import type { RouteObject } from 'react-router';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { AppLayout } from './components/layout/AppLayout';
import { TitlePreviewScope } from './components/navigation/TitleCardContext';
import { StatusState } from './components/status/StatusState';
import { LibraryRoute } from './contexts/LibrarySession';
import { RouteError } from './pages/RouteError';
import { QueryProvider } from './providers/QueryProvider';

const Account = lazy(() =>
  import('./pages/Account').then((module) => ({
    default: module.Account,
  })),
);
const Activity = lazy(() =>
  import('./pages/Activity').then((module) => ({
    default: module.Activity,
  })),
);
const ActivitySession = lazy(() =>
  import('./pages/ActivitySession').then((module) => ({
    default: module.ActivitySession,
  })),
);
const AuthCallback = lazy(() =>
  import('./pages/AuthCallback').then((module) => ({
    default: module.AuthCallback,
  })),
);
const BrowserPlayer = lazy(() =>
  import('./pages/BrowserPlayer').then((module) => ({
    default: module.BrowserPlayer,
  })),
);
const Collections = lazy(() =>
  import('./pages/Collections').then((module) => ({
    default: module.Collections,
  })),
);
const CollectionDetail = lazy(() =>
  import('./pages/CollectionDetail').then((module) => ({
    default: module.CollectionDetail,
  })),
);
const PlayerControlSettings = lazy(() =>
  import('./pages/PlayerControlSettings').then((module) => ({
    default: module.PlayerControlSettings,
  })),
);
const Connections = lazy(() =>
  import('./pages/Connections').then((module) => ({
    default: module.Connections,
  })),
);
const Consoles = lazy(() =>
  import('./pages/Consoles').then((module) => ({
    default: module.Consoles,
  })),
);
const ConsoleDetail = lazy(() =>
  import('./pages/ConsoleDetail').then((module) => ({
    default: module.ConsoleDetail,
  })),
);
const Library = lazy(() =>
  import('./pages/Library').then((module) => ({
    default: module.Library,
  })),
);
const Login = lazy(() =>
  import('./pages/Login').then((module) => ({
    default: module.Login,
  })),
);
const NotFound = lazy(() =>
  import('./pages/NotFound').then((module) => ({
    default: module.NotFound,
  })),
);
const PlayLater = lazy(() =>
  import('./pages/PlayLater').then((module) => ({
    default: module.PlayLater,
  })),
);
const loadShelves = () => import('./pages/Shelves');
const SignInSessions = lazy(() =>
  import('./pages/SignInSessions').then((module) => ({
    default: module.SignInSessions,
  })),
);

export const routes: RouteObject[] = [
  {
    path: '/login',
    errorElement: <RouteError />,
    element: <Login />,
  },
  {
    path: '/auth/callback',
    errorElement: <RouteError />,
    element: <AuthCallback />,
  },
  {
    path: '/titles/:titleId/releases/:releaseId/play',
    errorElement: <RouteError />,
    element: (
      <ProtectedRoute>
        <LibraryRoute>
          <BrowserPlayer />
        </LibraryRoute>
      </ProtectedRoute>
    ),
  },
  {
    // Credentials and sign-in sessions remain manageable without a published library.
    element: (
      <ProtectedRoute>
        <QueryProvider>
          <TitlePreviewScope>
            <AppLayout accountOnly />
          </TitlePreviewScope>
        </QueryProvider>
      </ProtectedRoute>
    ),
    errorElement: <RouteError />,
    children: [
      {
        errorElement: <RouteError />,
        children: [
          {
            path: 'connections',
            element: <Connections />,
          },
          {
            path: 'account',
            element: <Account />,
          },
          {
            path: 'sessions',
            element: <SignInSessions />,
          },
        ],
      },
    ],
  },
  {
    path: '/',
    errorElement: <RouteError />,
    element: (
      <ProtectedRoute>
        <LibraryRoute>
          <TitlePreviewScope>
            <AppLayout />
          </TitlePreviewScope>
        </LibraryRoute>
      </ProtectedRoute>
    ),
    children: [
      {
        // Inside the layout, so navigation stays available when a page fails.
        errorElement: <RouteError />,
        children: [
          {
            index: true,
            lazy: {
              Component: async () => (await loadShelves()).Shelves,
            },
            // Load the Home module before committing navigation, including on browser Back.
            // React skips view transitions for commits made inside the native popstate event.
            loader: async () => {
              await loadShelves();
              return null;
            },
            hydrateFallbackElement: (
              <StatusState
                kind="loading"
                label="Loading page"
              />
            ),
          },
          {
            path: 'library',
            element: <Library />,
          },
          {
            path: 'my-games',
            // The router ignores a failed `lazy: { Component }` download on a route without a loader.
            lazy: async () => ({
              Component: (await import('./pages/MyGames')).MyGames,
            }),
            hydrateFallbackElement: (
              <StatusState
                kind="loading"
                label="Loading My Games"
              />
            ),
          },
          {
            path: 'play-later',
            element: <PlayLater />,
          },
          {
            path: 'systems',
            element: <Consoles />,
          },
          {
            path: 'systems/:systemKey',
            element: <ConsoleDetail />,
          },
          {
            path: 'player-controls',
            element: <PlayerControlSettings />,
          },
          {
            path: 'activity',
            element: <Activity />,
          },
          {
            path: 'activity/sessions/:sessionId',
            element: <ActivitySession />,
          },
          {
            path: 'titles/:titleId',
            lazy: async () => ({
              Component: (await import('./pages/TitleDetail')).TitleDetail,
            }),
            hydrateFallbackElement: (
              <StatusState
                kind="loading"
                label="Loading page"
              />
            ),
          },
          {
            path: 'collections',
            element: <Collections />,
          },
          {
            path: 'collections/:collectionId',
            element: <CollectionDetail />,
          },
          {
            path: '*',
            element: <NotFound />,
          },
        ],
      },
    ],
  },
];
