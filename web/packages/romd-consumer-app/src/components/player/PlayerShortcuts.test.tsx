import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PlayerMenuHint } from './PlayerShortcuts';

afterEach(() => vi.useRealTimers());

it('teaches the menu once per account without moving focus', () => {
  vi.useFakeTimers();
  const focus = document.activeElement;
  const first = render(
    <PlayerMenuHint
      account="one"
      controller={false}
      dismissed={false}
    />,
  );
  expect(screen.getByRole('status')).toHaveTextContent('Esc');
  expect(document.activeElement).toBe(focus);
  first.rerender(
    <PlayerMenuHint
      account="one"
      controller
      dismissed={false}
    />,
  );
  expect(screen.getByRole('status')).toHaveTextContent('Select');
  expect(screen.getByLabelText('Top face button')).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(5000));
  expect(screen.queryByRole('status')).toBeNull();
  first.unmount();
  render(
    <PlayerMenuHint
      account="one"
      controller
      dismissed={false}
    />,
  );
  expect(screen.queryByRole('status')).toBeNull();
  render(
    <PlayerMenuHint
      account="two"
      controller
      dismissed={false}
    />,
  );
  expect(screen.getByRole('status')).toBeVisible();
});

it('dismisses immediately when the menu opens even if preferences are blocked', () => {
  const blocked = () => {
    throw new DOMException('Blocked', 'SecurityError');
  };
  vi.mocked(localStorage.getItem).mockImplementationOnce(blocked);
  vi.mocked(localStorage.setItem).mockImplementationOnce(blocked);
  const hint = (dismissed: boolean) => (
    <PlayerMenuHint
      account="one"
      controller
      dismissed={dismissed}
    />
  );
  const view = render(hint(false));
  expect(screen.getByRole('status')).toBeVisible();
  view.rerender(hint(true));
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(hint(false));
  expect(screen.queryByRole('status')).toBeNull();
});
