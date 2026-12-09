import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GameDetailHeroSkeleton } from './GameDetailHero';

describe('GameDetailHeroSkeleton', () => {
  it('keeps the back action usable and hides the placeholder identity', () => {
    const { container } = render(
      <GameDetailHeroSkeleton
        backAction={<a href="/library">Browse</a>}
        actions={<div data-testid="actions-skeleton" />}
      />,
    );
    expect(
      screen.getByRole('link', {
        name: 'Browse',
      }),
    ).toBeVisible();
    expect(container.querySelector('.romd-detail-identity')).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('.romd-detail-logo')).toBeInTheDocument();
    expect(container.querySelector('.romd-game-metadata-badges')).toBeInTheDocument();
    expect(container.querySelector('.romd-detail-actions')).toContainElement(
      screen.getByTestId('actions-skeleton'),
    );
    expect(container.querySelector('.romd-detail-hero')).toHaveAttribute('data-has-backdrop');
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});
