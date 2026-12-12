import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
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
const mount = (
  initialEntries = [
    '/player-controls',
  ],
) =>
  renderWithProviders(
    <Routes>
      <Route
        path="/"
        element={<p>Home</p>}
      />
      <Route
        path="/library"
        element={<p>Library</p>}
      />
      <Route
        path="/player-controls"
        element={<PlayerControlSettings />}
      />
    </Routes>,
    {
      routerOptions: {
        initialEntries,
      },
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
    },
  );
afterEach(() => localStorage.clear());

it('backs out of capture, controls and the list one level at a time without losing context', async () => {
  mount([
    '/library?q=sonic',
    '/player-controls',
  ]);
  await screen.findByText('All NES games');
  fireEvent.click(button('SNES'));
  await waitFor(() => expect(button('Player 1')).toHaveFocus());
  fireEvent.click(button(/^A Bottom/));
  fireEvent.keyDown(button('Cancel'), {
    key: 'Escape',
  });
  expect(button(/^A Bottom/)).toHaveFocus();
  fireEvent.keyDown(button(/^A Bottom/), {
    key: 'Escape',
  });
  await waitFor(() => expect(button('SNES')).toHaveFocus());
  fireEvent.keyDown(button('SNES'), {
    key: 'Escape',
    repeat: true,
  });
  expect(button('SNES')).toHaveFocus();
  fireEvent.keyDown(button('SNES'), {
    key: 'Escape',
  });
  expect(await screen.findByText('Library')).toBeVisible();
});

it('starts at the current system for controllers and lets Back leave a deep link', async () => {
  const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const back = {
    pressed: false,
  };
  const getGamepads = vi.fn(() => [
    {
      mapping: 'standard',
      index: 0,
      axes: [],
      buttons: [
        {
          pressed: false,
        },
        back,
      ],
    },
  ]);
  Object.defineProperty(navigator, 'getGamepads', {
    configurable: true,
    value: getGamepads,
  });
  document.documentElement.dataset.navigationInput = 'controller';
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  Object.defineProperty(dialog, 'getClientRects', {
    value: () => [
      new DOMRect(0, 0, 240, 180),
    ],
  });
  try {
    mount();
    await screen.findByText('All NES games');
    expect(button('NES')).toHaveFocus();
    document.body.append(dialog);
    getGamepads.mockClear();
    back.pressed = true;
    await waitFor(() => expect(getGamepads).toHaveBeenCalled());
    expect(button('NES')).toHaveFocus();
    dialog.remove();
    getGamepads.mockClear();
    back.pressed = false;
    await waitFor(() => expect(getGamepads).toHaveBeenCalled());
    back.pressed = true;
    expect(await screen.findByText('Home')).toBeVisible();
  } finally {
    focused.mockRestore();
    dialog.remove();
    delete document.documentElement.dataset.navigationInput;
    Reflect.deleteProperty(navigator, 'getGamepads');
  }
});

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
  fireEvent.click(button('Test controller'));
  const done = button('Done');
  fireEvent.keyDown(done, {
    key: 'k',
    keyCode: 75,
  });
  const diagram = screen.getByRole('img', {
    name: 'NES controller, A highlighted',
  });
  fireEvent.keyUp(done, {
    key: 'k',
    keyCode: 75,
  });
  fireEvent.keyDown(done, {
    key: 'z',
    keyCode: 90,
  });
  expect(diagram).toHaveAccessibleName('NES controller');
  expect(screen.getByText('Unmapped')).toBeVisible();
  fireEvent.keyUp(done, {
    key: 'z',
    keyCode: 90,
  });
  fireEvent.click(done);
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

it('follows the console action through focus, pointer preview, capture and confirmation', async () => {
  mount();
  await screen.findByText('All NES games');
  fireEvent.click(button('Nintendo 64'));
  await waitFor(() => expect(button('Player 1')).toHaveFocus());
  const highlight = (action: string, name: string) => {
    const diagram = screen.getByRole('img', {
      name: `Nintendo 64 controller, ${name} highlighted`,
    });
    expect(diagram.querySelector('use')?.getAttribute('href')).toMatch(new RegExp(`#${action}$`));
  };
  const stick = button(/^Stick up L stick/);
  fireEvent.focus(stick);
  highlight('stickUp', 'Stick up');
  fireEvent.pointerMove(button('Clear D-pad up'), {
    pointerType: 'mouse',
  });
  highlight('dpadUp', 'D-pad up');
  fireEvent.pointerLeave(button('Clear D-pad up'));
  highlight('stickUp', 'Stick up');
  fireEvent.click(button(/^C up R stick/));
  highlight('cUp', 'C up');
  fireEvent.keyDown(button('Cancel'), {
    key: 'k',
    keyCode: 75,
  });
  highlight('cUp', 'C up');
  fireEvent.click(button('Save for Nintendo 64'));
  highlight('cUp', 'C up');
  expect(screen.queryByLabelText('Clear Rewind')).not.toBeInTheDocument();
  fireEvent.blur(button(/^C up R stick/));
  fireEvent.focus(button('Test controller'));
  expect(
    screen
      .getByRole('img', {
        name: 'Nintendo 64 controller',
      })
      .querySelector('use'),
  ).toBeNull();
  fireEvent.click(button('Genesis / Mega Drive'));
  fireEvent.click(button('Clear C'));
  expect(
    screen.getByRole('img', {
      name: 'Genesis / Mega Drive controller, C highlighted',
    }),
  ).toBeVisible();
  fireEvent.click(button('Cancel'));
  fireEvent.click(button('NES'));
  fireEvent.click(button('Clear Swap disks'));
  expect(
    screen.queryByRole('img', {
      name: /NES controller/,
    }),
  ).not.toBeInTheDocument();
});

it('edits shortcuts for all systems from their own screen without writing a console mapping', async () => {
  const account = await controlAccount('installation', 'user');
  mount();
  await screen.findByText('All NES games');
  expect(screen.queryByText('Quick save state')).not.toBeInTheDocument();
  fireEvent.click(button('Player shortcuts'));
  expect(screen.getByText('All systems and games')).toBeVisible();
  expect(
    screen.queryByRole('img', {
      name: /controller/,
    }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', {
      name: 'Test controller',
    }),
  ).not.toBeInTheDocument();
  fireEvent.click(button(/^Quick save state/));
  fireEvent.keyDown(button('Cancel'), {
    key: 'y',
    keyCode: 89,
  });
  fireEvent.click(button('Save for all games'));
  expect(readControls(controlProfile(account, 'nes')).layout).toBeNull();
  fireEvent.click(button('Nintendo 64'));
  fireEvent.click(button('Player shortcuts'));
  expect(button(/^Quick save state — Y/)).toBeVisible();
  expect(
    screen.queryByRole('button', {
      name: /^Rewind /,
    }),
  ).not.toBeInTheDocument();
  expect(screen.getByText(/Emulator quick saves last/)).toBeVisible();
  fireEvent.click(button('NES'));
  fireEvent.click(button('Test controller'));
  const done = button('Done');
  fireEvent.keyDown(done, {
    key: 'y',
    keyCode: 89,
  });
  expect(screen.getByText('Quick save state')).toBeVisible();
  fireEvent.keyUp(done, {
    key: 'y',
    keyCode: 89,
  });
  fireEvent.click(done);
  fireEvent.click(button(/^A Bottom Z/));
  fireEvent.keyDown(button('Cancel'), {
    key: 'y',
    keyCode: 89,
  });
  fireEvent.click(button('Save for NES'));
  fireEvent.click(button('Test controller'));
  fireEvent.keyDown(button('Done'), {
    key: 'y',
    keyCode: 89,
  });
  expect(screen.getByText('A + Quick save state')).toBeVisible();
  expect(
    screen.getByRole('img', {
      name: 'NES controller, A highlighted',
    }),
  ).toBeVisible();
});

it('explains blocked gamepad access and still lets the player leave the tester', async () => {
  Object.defineProperty(navigator, 'getGamepads', {
    configurable: true,
    value: () => {
      throw new DOMException('Blocked', 'SecurityError');
    },
  });
  try {
    mount();
    await screen.findByText('All NES games');
    fireEvent.click(button('Test controller'));
    expect(await screen.findByText(/Check site permissions/)).toBeVisible();
    const done = button('Done');
    const diagram = screen
      .getByRole('img', {
        name: /NES controller/,
      })
      .closest('figure');
    for (const [key, keyCode] of [
      [
        'ArrowLeft',
        37,
      ],
      [
        'Enter',
        13,
      ],
      [
        'z',
        90,
      ],
    ] as const)
      expect(
        fireEvent.keyDown(done, {
          key,
          keyCode,
        }),
      ).toBe(false);
    expect(diagram).toHaveAttribute('data-target', 'dpadLeft start a');
    expect(done).toHaveFocus();
    fireEvent.keyUp(done, {
      key: 'z',
      keyCode: 90,
    });
    expect(diagram).toHaveAttribute('data-target', 'dpadLeft start');
    fireEvent(window, new Event('blur'));
    expect(diagram).not.toHaveAttribute('data-target');
    fireEvent.keyDown(button('Done'), {
      key: 'Escape',
    });
    expect(button('Test controller')).toHaveFocus();
  } finally {
    Reflect.deleteProperty(navigator, 'getGamepads');
  }
});

it('previews simultaneous mapped buttons, continuous tilt, unmapped inputs and disconnects without saving', async () => {
  const pad = {
    mapping: 'standard',
    index: 3,
    buttons: Array.from(
      {
        length: 17,
      },
      () => ({
        pressed: false,
      }),
    ),
    axes: [
      0,
      0,
      0,
      0,
    ],
  };
  let connected = false;
  Object.defineProperty(navigator, 'getGamepads', {
    configurable: true,
    value: () => [
      null,
      null,
      null,
      connected ? pad : null,
    ],
  });
  try {
    mount();
    await screen.findByText('All NES games');
    fireEvent.click(button('Nintendo 64'));
    await waitFor(() => expect(button('Player 1')).toHaveFocus());
    fireEvent.click(button('Test controller'));
    expect(screen.getByText(/Connect a controller/)).toBeVisible();
    connected = true;
    pad.buttons[1].pressed = true;
    pad.buttons[6].pressed = true;
    pad.buttons[11].pressed = true;
    pad.axes = [
      0.3,
      -0.4,
      0,
      0.9,
    ];
    expect(await screen.findByText('50% travel')).toBeVisible();
    expect(screen.getByText('X 0.300 · Y -0.400')).toBeVisible();
    expect(screen.getByText('Unmapped')).toBeVisible();
    expect(screen.getByText('Controller 4')).toBeVisible();
    const diagram = screen.getByRole('img', {
      name: /Nintendo 64 controller/,
    });
    expect(diagram.closest('figure')).toHaveAttribute(
      'data-target',
      'a z stickRight stickUp cDown',
    );
    expect(diagram.querySelector('use[href$="#stickCap"]')?.getAttribute('transform')).not.toBe(
      'translate(0 0)',
    );
    const done = button('Done');
    // The same A press from two devices is one light. A keyboard direction
    // takes full travel until release, then the pad's analog value remains.
    fireEvent.keyDown(done, {
      key: 'x',
      keyCode: 88,
    });
    fireEvent.keyDown(done, {
      key: 'h',
      keyCode: 72,
    });
    expect(screen.getByText('X 1.000 · Y -0.400')).toBeVisible();
    expect(diagram.closest('figure')).toHaveAttribute(
      'data-target',
      'a stickRight z stickUp cDown',
    );
    fireEvent.keyUp(done, {
      key: 'h',
      keyCode: 72,
    });
    expect(screen.getByText('50% travel')).toBeVisible();
    fireEvent.keyUp(done, {
      key: 'x',
      keyCode: 88,
    });
    expect(diagram.closest('figure')).toHaveAttribute(
      'data-target',
      'a z stickRight stickUp cDown',
    );
    pad.axes = [
      0.001,
      0,
      0,
      0,
    ];
    for (const input of pad.buttons) input.pressed = false;
    await waitFor(() => expect(diagram.closest('figure')).not.toHaveAttribute('data-target'));
    expect(screen.getByText('0% travel')).toBeVisible();
    connected = false;
    await screen.findByText(/Connect a controller/);
    fireEvent.click(button('Done'));
    expect(button('Test controller')).toHaveFocus();
    expect(
      readControls(controlProfile(await controlAccount('installation', 'user'), 'n64')).layout,
    ).toBeNull();
  } finally {
    Reflect.deleteProperty(navigator, 'getGamepads');
  }
});
