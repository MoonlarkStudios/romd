import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ConsumerPresentation } from '../../ConsumerPresentation';
import { TextSkeleton } from './TextSkeleton';

describe('TextSkeleton', () => {
  it('takes the line box of its type role and stays out of the accessibility tree', () => {
    const { container } = render(
      <ConsumerPresentation>
        <TextSkeleton
          typeRole="romd-page-heading"
          width="12rem"
        />
      </ConsumerPresentation>,
    );
    const line = container.querySelector('.romd-text-skeleton');
    expect(line).toHaveClass('romd-text-skeleton', 'romd-page-heading');
    expect(line).toHaveAttribute('aria-hidden', 'true');
  });
});
