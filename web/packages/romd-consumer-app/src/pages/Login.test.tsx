import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { userManager } from '../auth/userManager';
import { AuthProvider } from '../contexts/AuthContext';
import { render } from '../test/utils/render';
import { Login } from './Login';

vi.mock('../auth/userManager', () => ({
  userManager: {
    signinRedirect: vi.fn().mockResolvedValue(undefined),
    getUser: vi.fn().mockResolvedValue(null),
    events: {
      addUserLoaded: vi.fn(),
      addUserUnloaded: vi.fn(),
      removeUserLoaded: vi.fn(),
      removeUserUnloaded: vi.fn(),
    },
  },
  getAccessToken: () => null,
}));

describe('Login', () => {
  it('requires a fresh controller press to start sign-in and never submits on connection', async () => {
    let held = true;
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () => [
        {
          index: 0,
          mapping: 'standard',
          axes: [],
          buttons: [
            {
              pressed: held,
            },
          ],
        },
      ],
    });
    const frame = () =>
      act(async () => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });
    try {
      const login = vi.fn().mockResolvedValue(undefined);
      render(<Login />, {
        auth: {
          user: null,
          isAuthenticated: false,
          isLoading: false,
          error: null,
          retry: vi.fn(),
          login,
          logout: vi.fn(),
        },
      });
      await frame();
      const button = screen.getByRole('button', {
        name: /sign in/i,
      });
      expect(button).not.toHaveFocus();
      held = false;
      await frame();
      held = true;
      await frame();
      expect(button).toHaveFocus();
      expect(login).not.toHaveBeenCalled();
      held = false;
      await frame();
      held = true;
      await frame();
      await frame();
      expect(login).toHaveBeenCalledTimes(1);
    } finally {
      Reflect.deleteProperty(navigator, 'getGamepads');
    }
  });

  it('starts the OpenIddict sign-in redirect when the button is clicked', async () => {
    const user = userEvent.setup();
    render(
      <AuthProvider>
        <Login />
      </AuthProvider>,
      {
        withAuth: false,
      },
    );

    await user.click(
      await screen.findByRole('button', {
        name: /sign in/i,
      }),
    );

    await waitFor(() => {
      expect(vi.mocked(userManager.signinRedirect)).toHaveBeenCalled();
    });
  });
});
