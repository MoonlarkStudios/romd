import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { AppLayout } from './AppLayout';

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: {
      email: 'player@example.test',
    },
    logout: vi.fn(),
  }),
}));

function Location() {
  const location = useLocation();
  return (
    <output data-testid="location">
      {location.pathname}
      {location.search}
    </output>
  );
}

describe('AppLayout search', () => {
  it.each([
    {
      titleReturn: {
        href: '/',
        label: 'Home',
        section: 'home',
      },
      active: 'Home',
    },
    {
      titleReturn: {
        href: '/library?q=Metroid',
        label: 'Browse',
        section: 'browse',
      },
      active: 'Browse',
    },
    {
      titleReturn: {
        href: '/collections/favorites',
        label: 'Favorites',
        section: 'collections',
      },
      active: 'Collections',
    },
    {
      titleReturn: {
        href: '/systems/snes',
        label: 'SNES',
        section: 'systems',
      },
      active: 'Consoles',
    },
    {
      titleReturn: {
        href: '/my-games',
        label: 'My Games',
        section: 'personal',
      },
      active: 'My Games',
    },
    {
      titleReturn: {
        href: '/activity',
        label: 'Play history',
        section: 'personal',
      },
      active: 'My Games',
    },
    {
      titleReturn: undefined,
      active: 'Browse',
    },
  ])('highlights $active on a title using its return context', ({ titleReturn, active }) => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    render(<AppLayout />, {
      withAuth: false,
      routerOptions: {
        initialEntries: [
          {
            pathname: '/titles/game',
            state: {
              titleReturn,
            },
          },
        ],
      },
    });
    const activeLinks = screen.getAllByRole('link', {
      name: active,
    });
    expect(activeLinks.some((link) => link.getAttribute('aria-current') === 'page')).toBe(true);
    expect(
      screen
        .getAllByRole('link', {
          name: active === 'Home' ? 'Browse' : 'Home',
        })
        .every((link) => !link.hasAttribute('aria-current')),
    ).toBe(true);
  });

  it('lists the primary destinations in a labelled main navigation', () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    render(<AppLayout />, {
      withAuth: false,
    });
    for (const navigation of screen.getAllByRole('navigation', {
      name: 'Main',
      hidden: true,
    })) {
      expect(
        within(navigation)
          .getAllByRole('listitem', {
            hidden: true,
          })
          .map((item) => item.textContent),
      ).toEqual([
        'Home',
        'Browse',
        'Collections',
        'Consoles',
        'My Games',
      ]);
    }
  });

  it('colors phone menu links as text instead of browser links', () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    render(<AppLayout />, {
      withAuth: false,
    });
    const phoneMenu = screen
      .getAllByRole('navigation', {
        name: 'Main',
        hidden: true,
      })
      .find((navigation) => !navigation.closest('header'));
    if (!phoneMenu) throw new Error('Missing phone menu');
    for (const link of within(phoneMenu).getAllByRole('link', {
      hidden: true,
    })) {
      expect(link.style.color).not.toBe('');
    }
  });

  it('skips to the main content and starts each new page there', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    render(<AppLayout />, {
      withAuth: false,
    });
    const main = screen.getByRole('main');
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Skip to content',
      }),
    );
    expect(main).toHaveFocus();

    const consoles = screen.getAllByRole('link', {
      name: 'Consoles',
    })[0];
    consoles.focus();
    fireEvent.click(consoles);
    await waitFor(() => expect(main).toHaveFocus());
  });

  it('opens search, submits an encoded query, and leaves browsing with one search entry point', async () => {
    render(
      <>
        <AppLayout />
        <Location />
      </>,
      {
        withAuth: false,
      },
    );
    expect(
      screen.queryByRole('searchbox', {
        name: 'Search',
      }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Search games',
      }),
    );
    const input = await screen.findByRole('searchbox', {
      name: 'Search',
    });
    fireEvent.change(input, {
      target: {
        value: 'Mario & Luigi',
      },
    });
    const form = input.closest('form');
    if (!form) throw new Error('Missing search form');
    fireEvent.submit(form);
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/library?q=Mario%20%26%20Luigi'),
    );
    expect(
      screen.queryByRole('button', {
        name: 'Search games',
      }),
    ).not.toBeInTheDocument();
  });
});
