import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  controlAccount,
  controlProfile,
  readControls,
  saveControls,
} from '../services/controlProfiles';
import { accountBindings } from '../services/controlSystems';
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
