import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { StatusState } from './StatusState';

describe('StatusState', () => {
  it('fills an existing status region when the spinner reveals so screen readers announce it', async () => {
    render(
      <StatusState
        kind="loading"
        label="Loading your library"
      />,
    );

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Loading your library'),
    );
    expect(
      screen
        .getByText('Loading your library', {
          selector: 'p',
        })
        .closest('[aria-hidden="true"]'),
    ).not.toBeNull();
  });

  it('draws a skeleton instead of the spinner and still announces the label', async () => {
    render(
      <StatusState
        kind="loading"
        label="Loading your library"
        skeleton={<div data-testid="library-skeleton" />}
      />,
    );

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Loading your library'),
    );
    expect(screen.getByTestId('library-skeleton')).toBeInTheDocument();
    expect(document.querySelector('.mantine-Loader-root')).not.toBeInTheDocument();
  });

  it('surfaces errors with an alert role and retries on demand', async () => {
    const onRetry = vi.fn();
    render(
      <StatusState
        kind="error"
        message="The catalog could not be reached."
        onRetry={onRetry}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('The catalog could not be reached.');
    await userEvent.click(
      screen.getByRole('button', {
        name: /try again/i,
      }),
    );
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('hides the retry action when no handler is given', () => {
    render(
      <StatusState
        kind="error"
        message="The catalog could not be reached."
      />,
    );

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('renders empty states with title, message, and action', () => {
    render(
      <StatusState
        kind="empty"
        title="No games match your filters"
        message="Try clearing a filter or widening your search."
        action={<button type="button">Clear all</button>}
      />,
    );

    expect(screen.getByText('No games match your filters')).toBeInTheDocument();
    expect(screen.getByText('Try clearing a filter or widening your search.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Clear all',
      }),
    ).toBeInTheDocument();
  });
});
