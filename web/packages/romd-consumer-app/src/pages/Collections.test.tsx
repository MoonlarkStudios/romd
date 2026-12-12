import { fireEvent, screen } from '@testing-library/react';
import { Link } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollections } from '../hooks/useConsumerLibrary';
import { render } from '../test/utils/render';
import { Collections } from './Collections';

vi.mock('../hooks/useConsumerLibrary', () => ({
  useCollections: vi.fn(),
}));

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
  it('offers all collections in library order and finds non-featured collections by name or description', () => {
    render(<Collections />);
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(23);
    expect(links[0]).toHaveAttribute('href', '/collections/set0');
    const input = screen.getByRole('searchbox');
    for (const value of [
      'pokemon',
      'ruby',
      'hoenn pokemon',
    ]) {
      fireEvent.change(input, {
        target: {
          value,
        },
      });
      expect(screen.getByRole('link')).toHaveAttribute('href', '/collections/set22');
    }
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Featured',
      }),
    );
    expect(screen.getByText('No matching collections')).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Show all collections',
      }),
    );
    expect(screen.getAllByRole('link')).toHaveLength(23);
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
    expect(screen.getByRole('searchbox')).toHaveValue('hoenn');
    fireEvent.click(
      screen.getByRole('link', {
        name: 'Collections',
      }),
    );
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getAllByRole('listitem')).toHaveLength(23);
  });
  it('restores directory search and sort from the URL', () => {
    render(<Collections />, {
      routerOptions: {
        initialEntries: [
          '/collections?sort=name&featured=1',
        ],
      },
    });
    expect(screen.getAllByRole('link')).toHaveLength(5);
    expect(screen.getAllByRole('link')[4]).toHaveAttribute('href', '/collections/set0');
  });
});
