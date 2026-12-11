import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { accountBindings } from '../controls/account';
import { controlAccount, controlProfile, readControls, saveControls } from '../controls/profiles';
import { renderWithProviders } from '../test/utils/render';
import { PlayerControlSettings } from './PlayerControlSettings';

vi.mock('@romd/consumer-api-client', () => ({
  getConsumerServerIdentity: async () => ({
    data: {
      instanceId: 'installation',
    },
  }),
}));
const button = (name: string | RegExp) =>
  screen.getByRole('button', {
    name,
  });
const mount = () =>
  renderWithProviders(<PlayerControlSettings />, {
    auth: {
      isAuthenticated: true,
      isLoading: false,
      error: null,
      user: {
        id: 'user',
        email: 'a@example.org',
        username: 'A',
        roles: [],
      },
      login: vi.fn(),
      logout: vi.fn(),
      retry: vi.fn(),
    },
  });
afterEach(() => localStorage.clear());

it('edits system controls before launching, then removes an override only after confirmation', async () => {
  const account = await controlAccount('installation', 'user');
  const game = controlProfile(account, 'nes', {
    id: 'game',
    name: 'Castle Garden',
  });
  const saved = accountBindings('nes', readControls(game)).layout;
  saveControls(game, saved, true);
  mount();
  await screen.findByText('All NES games');
  fireEvent.click(button(/^A Bottom Z/));
  fireEvent.keyDown(button('Cancel'), {
    key: 'k',
    keyCode: 75,
  });
  fireEvent.click(button('Save for NES'));
  expect(button(/^A Bottom K/)).toBeInTheDocument();
  expect(readControls(game).layout).toEqual(saved);
  fireEvent.click(button(/Castle Garden/));
  expect(button(/^A Bottom Z/)).toBeInTheDocument();
  fireEvent.click(button('Use system controls'));
  fireEvent.click(button('Cancel'));
  expect(readControls(game).override).toBe(true);
  fireEvent.click(button('Use system controls'));
  fireEvent.click(button('Use system controls'));
  expect(readControls(game).override).toBe(false);
  expect(button(/^A Bottom K/)).toBeInTheDocument();
  await waitFor(() => expect(button('Player 1')).toHaveFocus());
  fireEvent.click(button('SNES'));
  expect(button(/^A Bottom Z/)).toBeInTheDocument();
});

it('keeps Genesis and N64 action names in the capture, save and clear flows', async () => {
  mount();
  await screen.findByText('All NES games');
  fireEvent.click(button('Genesis / Mega Drive'));
  expect(button(/^Mode Select/)).toBeVisible();
  expect(screen.queryByLabelText('Clear L2')).not.toBeInTheDocument();
  fireEvent.click(button(/^C Bottom Z/));
  expect(screen.getByText('Map C')).toBeVisible();
  fireEvent.keyDown(button('Cancel'), {
    key: 'p',
    keyCode: 80,
  });
  fireEvent.click(button('Save for Genesis / Mega Drive'));
  expect(button(/^C Bottom P/)).toBeVisible();
  const profile = controlProfile(await controlAccount('installation', 'user'), 'genesis');
  expect(readControls(profile).layout?.[0].find((row) => row.id === 8)?.code).toBe(80);
  fireEvent.click(button('Nintendo 64'));
  expect(
    screen.getByRole('heading', {
      name: 'C buttons',
    }),
  ).toBeVisible();
  expect(button(/^C up R stick/)).toBeVisible();
  expect(button(/^Stick up L stick/)).toBeVisible();
  fireEvent.click(button('Clear C up'));
  expect(screen.getByText('Clear C up?')).toBeVisible();
  fireEvent.click(button('Cancel'));
  fireEvent.click(button('Genesis / Mega Drive'));
  expect(button(/^C Bottom P/)).toBeVisible();
});
