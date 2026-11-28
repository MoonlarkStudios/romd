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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AuthContextValue } from '../../contexts/AuthContext';
import { render } from '../../test/utils/render';
import { AppLayout } from './AppLayout';

vi.mock('@romd/consumer-api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@romd/consumer-api-client')>()),
  getConsumerProfile: vi.fn(),
  getConsumerProfileAppearance: vi.fn(),
  replaceConsumerProfile: vi.fn(),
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
      name: 'Profile appearance',
    }),
  );
  const dialog = within(
    await screen.findByRole('dialog', {
      name: 'Player spotlight',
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
  expect(await screen.findByText('Look saved to your account.')).toBeVisible();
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
  expect(midnightCard).toHaveAccessibleDescription(
    'Ghost avatar, Violet accent, Starfield backdrop',
  );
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
