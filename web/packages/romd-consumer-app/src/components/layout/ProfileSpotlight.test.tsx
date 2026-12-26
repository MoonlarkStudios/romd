import { notifications } from '@mantine/notifications';
import type {
  ConsumerProfile,
  ProfileAppearanceCatalog,
  ProfileAppearanceOption,
} from '@romd/consumer-api-client';
import {
  getConsumerProfile,
  getConsumerProfileAppearance,
  replaceConsumerProfile,
} from '@romd/consumer-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AuthContextValue } from '../../contexts/AuthContext';
import { render } from '../../test/utils/render';
import { usePortalGamepad } from '../player/useMenuGamepad';
import { AppLayout } from './AppLayout';

vi.mock('@romd/consumer-api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@romd/consumer-api-client')>()),
  getConsumerProfile: vi.fn(),
  getConsumerProfileAppearance: vi.fn(),
  replaceConsumerProfile: vi.fn(),
}));
vi.mock('../player/useMenuGamepad', () => ({
  usePortalGamepad: vi.fn(),
}));
vi.mock('../../hooks/useBrowserPlaybackCapability', () => ({
  useBrowserPlaybackCapability: vi.fn(),
}));

function option(
  kind: ProfileAppearanceOption['kind'],
  key: string,
  name: string,
  color: string | null = null,
) {
  return {
    id: `${kind}-${key}`,
    builtInKey: key,
    kind,
    name,
    color,
    assetHash: null,
  };
}

const otter = option('Avatar', 'otter', 'Otter');
const ghost = option('Avatar', 'ghost', 'Ghost');
const mint = option('Accent', 'mint', 'Mint', '#88C9B9');
const violet = option('Accent', 'violet', 'Violet', '#AAA2CC');
const marquee = option('Backdrop', 'marquee', 'Marquee');
const starfield = option('Backdrop', 'stars', 'Starfield');
const initial: ConsumerProfile = {
  revision: 'initial',
  customized: false,
  look: {
    avatar: otter,
    accent: mint,
    backdrop: marquee,
  },
};
const midnight: ConsumerProfile = {
  revision: 'saved',
  customized: true,
  look: {
    avatar: ghost,
    accent: violet,
    backdrop: starfield,
  },
};
const midnightSelection = {
  avatarId: ghost.id,
  accentId: violet.id,
  backdropId: starfield.id,
};
const initialCatalog: ProfileAppearanceCatalog = {
  options: [
    otter,
    ghost,
    mint,
    violet,
    marquee,
    starfield,
  ],
  starterPacks: [
    {
      name: 'Midnight Arcade',
      look: midnightSelection,
    },
  ],
};

const auth: AuthContextValue = {
  user: {
    id: 'mira-id',
    username: 'Mira',
    email: 'mira@example.test',
    roles: [],
  },
  isAuthenticated: true,
  isLoading: false,
  error: null,
  login: vi.fn(),
  logout: vi.fn(),
  retry: vi.fn(),
};

function renderAccount() {
  return render(<AppLayout />, {
    auth,
  });
}

async function openSpotlight(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole('button', {
      name: 'Account',
    }),
  );
  await user.click(
    screen.getByRole('menuitem', {
      name: 'Edit player card for Mira',
    }),
  );
  const dialog = within(
    await screen.findByRole('dialog', {
      name: 'Edit player card',
    }),
  );
  await dialog.findByRole('figure', {
    name: 'Appearance preview',
  });
  return dialog;
}

beforeEach(() => {
  notifications.clean();
  vi.resetAllMocks();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.mocked(getConsumerProfile).mockResolvedValue({
    data: initial,
  } as Awaited<ReturnType<typeof getConsumerProfile>>);
  vi.mocked(getConsumerProfileAppearance).mockResolvedValue({
    data: initialCatalog,
  } as Awaited<ReturnType<typeof getConsumerProfileAppearance>>);
});

it('previews each choice and saves the selected IDs with the loaded revision', async () => {
  const user = userEvent.setup();
  vi.mocked(replaceConsumerProfile).mockResolvedValue({
    data: midnight,
  } as Awaited<ReturnType<typeof replaceConsumerProfile>>);
  renderAccount();
  const dialog = await openSpotlight(user);
  const preview = dialog.getByRole('figure', {
    name: 'Appearance preview',
  });
  expect(preview).toHaveTextContent('Otter · Mint · Marquee');
  await user.click(
    dialog.getByRole('radio', {
      name: 'Ghost',
    }),
  );
  await user.click(
    dialog.getByRole('tab', {
      name: 'Accent',
    }),
  );
  await user.click(
    dialog.getByRole('radio', {
      name: 'Violet',
    }),
  );
  await user.click(
    dialog.getByRole('tab', {
      name: 'Backdrop',
    }),
  );
  await user.click(
    dialog.getByRole('radio', {
      name: 'Starfield',
    }),
  );
  expect(preview).toHaveTextContent('Ghost · Violet · Starfield');
  expect(replaceConsumerProfile).not.toHaveBeenCalled();
  await user.click(
    dialog.getByRole('button', {
      name: 'Save changes',
    }),
  );
  expect(replaceConsumerProfile).toHaveBeenCalledWith(
    expect.objectContaining({
      body: midnightSelection,
      headers: {
        'If-Match': '"initial"',
      },
    }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(await screen.findByText('Player card saved.')).toBeVisible();
});

it('refreshes the catalog when reopened within the portal cache lifetime', async () => {
  const user = userEvent.setup();
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 3 * 60_000,
        retry: false,
      },
    },
  });
  render(
    <QueryClientProvider client={client}>
      <AppLayout />
    </QueryClientProvider>,
    {
      auth,
    },
  );

  let dialog = await openSpotlight(user);
  expect(getConsumerProfileAppearance).toHaveBeenCalledTimes(1);
  await user.click(
    dialog.getByRole('button', {
      name: 'Cancel',
    }),
  );

  const solarFlare = {
    ...option('Accent', 'solar-flare', 'Solar Flare', '#F7B84B'),
    builtInKey: null,
  };
  vi.mocked(getConsumerProfileAppearance).mockResolvedValue({
    data: {
      ...initialCatalog,
      options: [
        ...initialCatalog.options,
        solarFlare,
      ],
    },
  } as Awaited<ReturnType<typeof getConsumerProfileAppearance>>);

  dialog = await openSpotlight(user);
  await user.click(
    dialog.getByRole('tab', {
      name: 'Accent',
    }),
  );
  expect(
    await dialog.findByRole('radio', {
      name: 'Solar Flare',
    }),
  ).toBeVisible();
  expect(getConsumerProfileAppearance).toHaveBeenCalledTimes(2);
});

it('applies a starter pack or a browser look as a draft and lets the player cancel', async () => {
  const user = userEvent.setup();
  localStorage.setItem(
    'romd.consumer.profile-appearance.v1:mira-id',
    JSON.stringify({
      avatar: 'ghost',
      accent: 'mint',
      backdrop: 'stars',
    }),
  );
  renderAccount();
  let dialog = await openSpotlight(user);
  const preview = dialog.getByRole('figure', {
    name: 'Appearance preview',
  });
  await user.click(
    dialog.getByRole('tab', {
      name: 'Presets',
    }),
  );
  const packs = within(
    dialog.getByRole('region', {
      name: 'Starter packs',
    }),
  );
  const midnightCard = packs.getByRole('button', {
    name: 'Midnight Arcade',
    pressed: false,
  });
  expect(midnightCard).toBeVisible();
  expect(midnightCard).toHaveAccessibleDescription('Ghost · Violet · Starfield');
  expect(preview).toHaveTextContent('Otter · Mint · Marquee');
  await user.click(
    dialog.getByRole('button', {
      name: 'Use this browser’s look',
    }),
  );
  expect(preview).toHaveTextContent('Ghost · Mint · Starfield');
  await user.click(midnightCard);
  expect(midnightCard).toHaveAttribute('aria-pressed', 'true');
  expect(preview).toHaveTextContent('Ghost · Violet · Starfield');
  expect(replaceConsumerProfile).not.toHaveBeenCalled();
  await user.click(
    dialog.getByRole('button', {
      name: 'Cancel',
    }),
  );
  await user.click(
    dialog.getByRole('button', {
      name: 'Discard',
    }),
  );
  expect(replaceConsumerProfile).not.toHaveBeenCalled();
  dialog = await openSpotlight(user);
  expect(
    dialog.getByRole('radio', {
      name: 'Otter',
    }),
  ).toBeChecked();
});

it('offers to reload after a stale save and uses the newer server look', async () => {
  const user = userEvent.setup();
  vi.mocked(replaceConsumerProfile).mockResolvedValue({
    error: {
      detail: 'The appearance changed.',
    },
    response: new Response(undefined, {
      status: 412,
    }),
  } as Awaited<ReturnType<typeof replaceConsumerProfile>>);
  renderAccount();
  const dialog = await openSpotlight(user);
  await user.click(
    dialog.getByRole('radio', {
      name: 'Ghost',
    }),
  );
  await user.click(
    dialog.getByRole('button', {
      name: 'Save changes',
    }),
  );
  expect(await dialog.findByRole('alert')).toHaveTextContent('The appearance changed.');
  expect(
    dialog.getByRole('button', {
      name: 'Save changes',
    }),
  ).toBeDisabled();
  vi.mocked(getConsumerProfile).mockResolvedValue({
    data: midnight,
  } as Awaited<ReturnType<typeof getConsumerProfile>>);
  await user.click(
    dialog.getByRole('button', {
      name: 'Reload saved appearance',
    }),
  );
  await waitFor(() =>
    expect(
      dialog.getByRole('figure', {
        name: 'Appearance preview',
      }),
    ).toHaveTextContent('Ghost · Violet · Starfield'),
  );
  expect(
    dialog.queryByRole('button', {
      name: 'Use this browser’s look',
    }),
  ).not.toBeInTheDocument();
});

it('keeps shuffles reversible and guards unsaved changes on Escape', async () => {
  const user = userEvent.setup();
  renderAccount();
  const dialog = await openSpotlight(user);
  const preview = dialog.getByRole('figure', {
    name: 'Appearance preview',
  });
  const save = () =>
    dialog.getByRole('button', {
      name: 'Save changes',
    });
  expect(save()).toBeDisabled();
  await user.click(
    dialog.getByRole('button', {
      name: 'Shuffle',
    }),
  );
  expect(preview).toHaveTextContent('Ghost · Violet · Starfield');
  await user.keyboard('{Escape}');
  await user.click(
    dialog.getByRole('button', {
      name: 'Keep editing',
    }),
  );
  expect(save()).toBeEnabled();
  await user.click(
    dialog.getByRole('button', {
      name: 'Undo',
    }),
  );
  expect(preview).toHaveTextContent('Otter · Mint · Marquee');
  expect(save()).toBeDisabled();
  expect(replaceConsumerProfile).not.toHaveBeenCalled();
});

it('keeps account actions and browser shortcuts directly accessible', async () => {
  const user = userEvent.setup();
  renderAccount();
  await user.click(
    screen.getByRole('button', {
      name: 'Account',
    }),
  );
  const menu = within(await screen.findByRole('menu'));
  expect(menu.getByText('This browser')).toBeVisible();
  expect(
    menu.getByRole('menuitem', {
      name: 'Password & sessions',
    }),
  ).toHaveAttribute('href', '/account');
  expect(
    menu.getByRole('menuitem', {
      name: 'Play history',
    }),
  ).toHaveAttribute('href', '/activity');
  expect(
    menu.getByRole('menuitem', {
      name: 'Connections',
    }),
  ).toHaveAttribute('href', '/connections');
  expect(
    menu.getByRole('menuitem', {
      name: 'Player controls',
    }),
  ).toHaveAttribute('href', '/player-controls');
});

it('uses the shoulder buttons to cycle editor tabs without navigating away', async () => {
  const user = userEvent.setup();
  renderAccount();
  const dialog = await openSpotlight(user);
  // jsdom does not lay out dialogs. Expose the current modal to portal navigation.
  const visible = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (
    this: HTMLElement,
  ) {
    return (this.isConnected
      ? [
          this.getBoundingClientRect(),
        ]
      : []) as unknown as DOMRectList;
  });
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  try {
    const shoulder = (input: 'earlier' | 'later') => {
      const pad = vi.mocked(usePortalGamepad).mock.lastCall;
      if (!pad?.[0]) throw new Error('Portal controller disabled');
      act(() => pad[1](input));
    };
    shoulder('earlier');
    expect(
      dialog.getByRole('tab', {
        name: 'Presets',
        selected: true,
      }),
    ).toHaveFocus();
    shoulder('later');
    expect(
      dialog.getByRole('tab', {
        name: 'Avatar',
        selected: true,
      }),
    ).toHaveFocus();
    shoulder('later');
    expect(
      dialog.getByRole('tab', {
        name: 'Accent',
        selected: true,
      }),
    ).toHaveFocus();
    expect(
      dialog.getByRole('radio', {
        name: 'Mint',
      }),
    ).toBeChecked();
    expect(replaceConsumerProfile).not.toHaveBeenCalled();
  } finally {
    visible.mockRestore();
    HTMLElement.prototype.scrollIntoView = scroll;
  }
});
