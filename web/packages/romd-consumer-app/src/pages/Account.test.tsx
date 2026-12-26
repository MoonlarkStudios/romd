import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../test/utils/render';
import { Account } from './Account';

const api = vi.hoisted(() => ({
  replace: vi.fn(),
}));
vi.mock('@romd/consumer-api-client', () => ({
  replaceConsumerPassword: api.replace,
  listConsumerSignInSessions: async () => ({
    data: {
      items: [
        {
          id: 'current',
          device: 'My desktop',
          isCurrent: true,
          status: 'Current',
          lastUsedAt: '2026-11-23T15:00:00Z',
        },
      ],
      hasNextPage: false,
      nextCursor: null,
    },
  }),
}));

const logout = vi.fn();
const auth = {
  user: null,
  isAuthenticated: true,
  isLoading: false,
  error: null,
  retry: async () => {},
  login: async () => {},
  logout,
};

beforeEach(() => vi.resetAllMocks());

async function submit(confirmation = 'NewPassword1') {
  renderWithProviders(<Account />, {
    auth,
  });
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^Current password/), 'OldPassword1');
  await user.type(screen.getByLabelText(/^New password/), 'NewPassword1');
  await user.type(screen.getByLabelText(/^Confirm new password/), confirmation);
  await user.click(
    screen.getByRole('button', {
      name: 'Change password',
    }),
  );
}

it('changes the password and then signs out', async () => {
  api.replace.mockResolvedValue({
    response: new Response(null, {
      status: 204,
    }),
  });

  await submit();

  await vi.waitFor(() => expect(logout).toHaveBeenCalledOnce());
  expect(api.replace).toHaveBeenCalledWith({
    body: {
      currentPassword: 'OldPassword1',
      newPassword: 'NewPassword1',
    },
  });
});

it('does not send a password whose confirmation differs', async () => {
  await submit('NewPassword2');

  expect(screen.getByText('The passwords do not match.')).toBeVisible();
  expect(api.replace).not.toHaveBeenCalled();
  expect(screen.getByText(/signs you out everywhere/)).toHaveTextContent(
    /connection’s app password/,
  );
  expect(await screen.findByText('My desktop')).toBeVisible();
});

it('shows why the server rejected the change and stays signed in', async () => {
  api.replace.mockResolvedValue({
    error: {
      detail: 'Current password is incorrect.',
    },
    response: new Response(null, {
      status: 400,
    }),
  });

  await submit();

  expect(await screen.findByRole('alert')).toHaveTextContent('Current password is incorrect.');
  expect(logout).not.toHaveBeenCalled();
});

it('reports a failure that carries no server explanation', async () => {
  api.replace.mockResolvedValue({
    error: '',
    response: new Response(null, {
      status: 500,
    }),
  });

  await submit();

  expect(await screen.findByRole('alert')).toHaveTextContent('Your password could not be changed.');
  expect(logout).not.toHaveBeenCalled();
});
