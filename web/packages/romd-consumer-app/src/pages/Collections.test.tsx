import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollections } from '../hooks/useConsumerLibrary';
import { render } from '../test/utils/render';
import { Collections } from './Collections';

vi.mock('../hooks/useConsumerLibrary', () => ({
  useCollections: vi.fn(),
}));

function Location() {
  const { search, state } = useLocation();
  return <output aria-label="Location">{search || JSON.stringify(state)}</output>;
}

function button(name: string | RegExp) {
  return screen.getByRole('button', {
    name,
  });
}

describe('Collections directory', () => {
  beforeEach(() => {
    vi.mocked(useCollections).mockReturnValue({
      data: Array.from(
        {
          length: 23,
        },
        (_, i) => ({
          id: `set${i}`,
          name: i === 22 ? 'Pokémon • Hoenn' : i === 0 ? 'Zelda' : `Collection ${i}`,
          description: i === 22 ? 'Find a partner in Ruby.' : null,
          isFeatured: i < 5,
          itemCount: 4,
        }),
      ),
    } as ReturnType<typeof useCollections>);
  });

  it.each([
    'pokemon',
    'ruby',
    'hoenn pokemon',
  ])('finds unfeatured collections by name or description using “%s”', (value) => {
    render(<Collections />);
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(23);
    expect(links[0]).toHaveAttribute('href', '/collections/set0');
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    fireEvent.click(button('Filters'));
    const input = screen.getByRole('searchbox', {
      name: 'Search collections',
    });
    fireEvent.change(input, {
      target: {
        value,
      },
    });
    fireEvent.keyDown(input, {
      key: 'Enter',
    });
    expect(screen.getByRole('link')).toHaveAttribute('href', '/collections/set22');
    expect(button(`Clear search for ${value}`)).toBeVisible();
  });

  it('stages filters until applied and discards pending changes on Escape', async () => {
    const user = userEvent.setup();
    render(<Collections />, {
      routerOptions: {
        initialEntries: [
          '/collections?q=hoenn',
        ],
      },
    });
    await user.click(button('Filters (1)'));
    expect(screen.getByRole('searchbox')).toHaveValue('hoenn');
    expect(button('Featured')).toHaveAttribute('data-autofocus');
    await user.click(button('Featured'));
    expect(button('Featured')).toHaveAttribute('aria-pressed', 'true');
    await user.keyboard('{Escape}');
    expect(screen.getByRole('link')).toHaveAttribute('href', '/collections/set22');
    await user.click(button('Filters (1)'));
    expect(button('Featured')).toHaveAttribute('aria-pressed', 'false');
    await user.click(button('Featured'));
    await user.click(button('Show collections'));
    expect(screen.getByText('No matching collections')).toBeVisible();
    expect(button('Show all collections')).toHaveAttribute('data-controller-default');
    await user.click(button('Show all collections'));
    expect(screen.getAllByRole('link')).toHaveLength(23);
    expect(screen.getAllByRole('link')[0]).toHaveFocus();
  });

  it('clears the active search when navigating straight to Collections', () => {
    render(
      <>
        <Link to="/collections">Collections</Link>
        <Collections />
      </>,
      {
        routerOptions: {
          initialEntries: [
            '/collections?q=hoenn',
          ],
        },
      },
    );
    expect(button('Clear search for hoenn')).toBeVisible();
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Collections',
      }),
    );
    expect(button('Filters')).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(23);
  });

  it('restores directory search and sort from the URL and clears individual filters', () => {
    render(<Collections />, {
      routerOptions: {
        initialEntries: [
          '/collections?sort=name&featured=1',
        ],
      },
    });
    expect(screen.getAllByRole('link')).toHaveLength(5);
    expect(screen.getAllByRole('link')[4]).toHaveAttribute('href', '/collections/set0');
    fireEvent.click(button('Remove Featured'));
    expect(screen.getAllByRole('link')).toHaveLength(23);
    expect(screen.getAllByRole('link')[22]).toHaveAttribute('href', '/collections/set0');
  });

  it('stores the selected card and applied directory filters when opening a collection', () => {
    render(
      <>
        <Collections />
        <Location />
      </>,
      {
        routerOptions: {
          initialEntries: [
            '/collections',
          ],
        },
      },
    );
    fireEvent.click(button(/Sort by/));
    expect(button('Curator order')).toHaveAttribute('data-autofocus');
    fireEvent.click(button('Name A–Z'));
    fireEvent.click(button('Featured'));
    fireEvent.click(button('Show collections'));
    const location = screen.getByLabelText('Location');
    expect(location).toHaveTextContent('?featured=1&sort=name');
    const card = screen.getAllByRole('link')[2];
    expect(card).toHaveAttribute('data-controller-default');
    expect(card).toHaveAttribute('data-collection-card', 'set3');
    fireEvent.click(card);
    expect(JSON.parse(location.textContent ?? '')).toMatchObject({
      collectionsSearch: '?featured=1&sort=name',
      collectionCardReturn: {
        collectionId: 'set3',
        entryKey: expect.any(String),
      },
    });
  });
});
