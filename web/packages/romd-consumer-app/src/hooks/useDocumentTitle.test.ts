import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useDocumentTitle } from './useDocumentTitle';

describe('useDocumentTitle', () => {
  it('names the tab after the page and follows title changes', () => {
    const { rerender } = renderHook(({ title }) => useDocumentTitle(title), {
      initialProps: {
        title: 'Browse games' as string | undefined,
      },
    });
    expect(document.title).toBe('Browse games · ROMD');

    rerender({
      title: 'Street Fighter II Turbo',
    });
    expect(document.title).toBe('Street Fighter II Turbo · ROMD');
  });

  it('shows the application name while the page subject is loading', () => {
    renderHook(() => useDocumentTitle(undefined));
    expect(document.title).toBe('ROMD');
  });
});
