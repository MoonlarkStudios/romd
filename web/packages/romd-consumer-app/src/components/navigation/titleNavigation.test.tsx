import { fireEvent, screen } from '@testing-library/react';
import { useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { render } from '../../test/utils/render';
import { TitleLink } from './TitleLink';
import {
  collectionsSearch,
  DestinationNavigationName,
  readReturnContext,
  titleOrigin,
} from './titleNavigation';

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="location">
      {JSON.stringify({
        path: location.pathname,
        state: location.state,
      })}
    </output>
  );
}

describe('title return context', () => {
  it.each([
    null,
    {},
    {
      titleReturn: {
        href: '//outside.test',
      },
    },
    {
      titleReturn: {
        href: '/titles/other',
      },
    },
    {
      titleReturn: {
        href: '/library/../login',
      },
    },
  ])('falls back to Browse for missing or invalid history state: %j', (state) => {
    expect(readReturnContext(state)).toEqual({
      href: '/library',
      label: 'Browse',
      section: 'browse',
    });
  });

  it('preserves filtered Browse and returns to the personal history', () => {
    expect(
      titleOrigin(
        {
          pathname: '/library',
          search: '?q=Mario&systemKey=snes',
          hash: '',
          state: null,
        },
        null,
      ),
    ).toMatchObject({
      href: '/library?q=Mario&systemKey=snes',
      section: 'browse',
    });
    expect(
      titleOrigin(
        {
          pathname: '/activity',
          search: '',
          hash: '',
          state: null,
        },
        null,
      ),
    ).toMatchObject({
      href: '/activity',
      section: 'personal',
    });
  });

  it('retains directory filters when returning to a series from a title', () => {
    const search = '?q=mega+man&sort=name';
    const origin = titleOrigin(
      {
        pathname: '/collections/series',
        search: '',
        hash: '',
        state: {
          collectionsSearch: search,
          collectionCardReturn: {
            collectionId: 'series',
            entryKey: 'original',
          },
        },
      },
      'Series',
    );
    expect(origin.collectionCardReturn).toEqual({
      collectionId: 'series',
      entryKey: 'original',
    });
    expect(
      collectionsSearch({
        restoreTitleReturn: readReturnContext({
          titleReturn: origin,
        }),
      }),
    ).toBe(search);
    expect(
      collectionsSearch({
        collectionsSearch: '//external',
      }),
    ).toBe('');
  });

  it('keeps the original console and validated filter query across a nested title return', () => {
    const consoleCardReturn = {
      entryKey: 'original',
      systemKey: 'snes',
      search: '?manufacturer=Nintendo',
    };
    const location = {
      pathname: '/systems/snes',
      search: '',
      hash: '',
      state: {
        consoleCardReturn,
      },
    };
    const origin = titleOrigin(location, 'SNES');
    expect(
      titleOrigin(
        {
          ...location,
          state: {
            restoreTitleReturn: origin,
          },
        },
        'SNES',
      ).consoleCardReturn,
    ).toEqual(consoleCardReturn);
    expect(
      titleOrigin(
        {
          ...location,
          state: {
            consoleCardReturn: {
              ...consoleCardReturn,
              search: '//external',
            },
          },
        },
        'SNES',
      ).consoleCardReturn?.search,
    ).toBeUndefined();
  });

  it('restores the activity scroll position on the history page', () => {
    render(
      <>
        <TitleLink to="/titles/game">Details</TitleLink>
        <LocationProbe />
      </>,
      {
        withAuth: false,
        routerOptions: {
          initialEntries: [
            '/activity',
          ],
        },
      },
    );
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Details',
      }),
    );
    const location = JSON.parse(screen.getByTestId('location').textContent ?? '');
    expect(location.state.titleReturn).toEqual({
      href: '/activity',
      label: 'Play history',
      section: 'personal',
      scroll: {
        y: window.scrollY,
        rails: {},
      },
    });
  });

  it.each([
    {
      href: '/my-games',
      label: 'My Games',
      section: 'personal',
    },
    {
      href: '/activity/sessions/a-1',
      label: 'Play session',
      section: 'personal',
    },
    {
      href: '/play-later',
      label: 'Play Later',
      section: 'personal',
    },
    {
      href: '/collections/favorites',
      label: 'Weekend favorites',
      section: 'collections',
    },
    {
      href: '/systems/snes',
      label: 'SNES',
      section: 'systems',
    },
  ])('carries $href through title and play links', ({ href, label, section }) => {
    render(
      <DestinationNavigationName value={label}>
        <TitleLink to="/titles/game">Details</TitleLink>
        <TitleLink to="/titles/game/releases/version/play">Play</TitleLink>
        <LocationProbe />
      </DestinationNavigationName>,
      {
        withAuth: false,
        routerOptions: {
          initialEntries: [
            href,
          ],
        },
      },
    );
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Details',
      }),
    );
    let location = JSON.parse(screen.getByTestId('location').textContent ?? '');
    expect(location.state.titleReturn).toMatchObject({
      href,
      label,
      section,
    });
    const original = location.state.titleReturn;
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Play',
      }),
    );
    location = JSON.parse(screen.getByTestId('location').textContent ?? '');
    expect(location.path).toBe('/titles/game/releases/version/play');
    expect(location.state.titleReturn).toEqual(original);
  });
});
