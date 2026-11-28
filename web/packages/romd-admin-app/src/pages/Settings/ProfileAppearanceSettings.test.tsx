import { notifications } from '@mantine/notifications';
import {
  type AdminProfileAppearance,
  type AdminProfileOption,
  client,
  type ProfileAppearanceOption,
} from '@romd/admin-api-client';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, expect, it, vi } from 'vitest';
import { server } from '../../test/msw/server';
import { render } from '../../test/utils/render';
import { ProfileAppearanceSettings } from './ProfileAppearanceSettings';

const endpoint = '*/api/server/profile-appearance';

function option(
  kind: ProfileAppearanceOption['kind'],
  id: string,
  name: string,
  builtInKey: string | null,
  color: string | null = null,
): ProfileAppearanceOption {
  return {
    id,
    kind,
    name,
    builtInKey,
    color,
    assetHash: null,
  };
}

afterEach(() => {
  client.setConfig({
    baseUrl: '',
  });
  act(() => notifications.clean());
});

it('surfaces drafts across option types and publishes a newly saved draft from the draft list', async () => {
  const user = userEvent.setup();
  const avatar = option('Avatar', 'avatar-otter', 'Otter', 'otter');
  const accent = option('Accent', 'accent-mint', 'Mint', 'mint', '#88C9B9');
  const backdrop = option('Backdrop', 'backdrop-marquee', 'Marquee', 'marquee');
  const newerDraft: AdminProfileOption = {
    option: option('Accent', 'accent-solar-flare', 'Solar Flare', null, '#F7B84B'),
    state: 'Draft',
    revision: 'draft-solar-flare',
  };
  let options: AdminProfileOption[] = [
    ...[
      avatar,
      accent,
      backdrop,
    ].map((item) => ({
      option: item,
      state: 'Published' as const,
      revision: item.id,
    })),
    {
      option: option('Backdrop', 'backdrop-nebula', 'Nebula', null),
      state: 'Draft',
      revision: 'draft-nebula',
    },
  ];
  const create = vi.fn();
  const publish = vi.fn();
  client.setConfig({
    baseUrl: 'http://localhost',
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  server.use(
    http.get(endpoint, () =>
      HttpResponse.json({
        options,
        defaults: {
          revision: 'defaults',
          look: {
            avatar,
            accent,
            backdrop,
          },
        },
        starterPacks: [],
      } satisfies AdminProfileAppearance),
    ),
    http.post(`${endpoint}/options`, async ({ request }) => {
      create(await request.json());
      options = [
        ...options,
        newerDraft,
      ];
      return HttpResponse.json(newerDraft, {
        status: 201,
      });
    }),
    http.patch(`${endpoint}/options/:id`, async ({ request, params }) => {
      publish(params.id, request.headers.get('If-Match'), await request.json());
      const updated = {
        ...newerDraft,
        state: 'Published' as const,
        revision: 'published',
      };
      options = options.map((entry) => (entry.option.id === params.id ? updated : entry));
      return HttpResponse.json(updated);
    }),
  );
  render(<ProfileAppearanceSettings />, {
    auth: {
      user: {
        id: 'admin',
        email: 'admin@localhost',
        roles: [
          'Admin',
        ],
        libraryId: null,
      },
      isAuthenticated: true,
      isLoading: false,
      error: null,
      retry: async () => {},
      login: async () => {},
      logout: async () => {},
    },
  });

  const drafts = within(
    await screen.findByRole('region', {
      name: 'Drafts',
    }),
  );
  expect(
    drafts.getByRole('button', {
      name: 'Publish to players: Nebula',
    }),
  ).toBeVisible();
  await user.click(
    screen.getByRole('button', {
      name: 'Add option',
    }),
  );
  const dialog = within(
    await screen.findByRole('dialog', {
      name: 'Add an option',
    }),
  );
  await user.selectOptions(dialog.getByLabelText('Option type'), 'Accent');
  await user.type(
    dialog.getByRole('textbox', {
      name: 'Name',
    }),
    'Solar Flare',
  );
  const colorInput = dialog.getByRole('textbox', {
    name: 'Accent color',
  });
  await user.clear(colorInput);
  await user.type(colorInput, '#F7B84B');
  await user.click(
    dialog.getByRole('button', {
      name: 'Save draft',
    }),
  );

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(create).toHaveBeenCalledWith({
    kind: 'Accent',
    name: 'Solar Flare',
    color: '#F7B84B',
  });
  const actions = drafts.getAllByRole('button', {
    name: /Publish to players/,
  });
  expect(actions[0]).toHaveAccessibleName('Publish to players: Solar Flare');
  await user.click(
    drafts.getByRole('button', {
      name: 'Publish to players: Solar Flare',
    }),
  );

  await waitFor(() =>
    expect(
      drafts.queryByRole('button', {
        name: 'Publish to players: Solar Flare',
      }),
    ).toBeNull(),
  );
  expect(publish).toHaveBeenCalledWith(newerDraft.option.id, '"draft-solar-flare"', {
    state: 'Published',
  });
  const activeOptions = within(
    screen.getByRole('region', {
      name: 'Options',
    }),
  );
  expect(
    activeOptions.getByRole('button', {
      name: 'Retire: Solar Flare',
    }),
  ).toBeVisible();
  expect(await screen.findByText('Solar Flare is now available in Spotlight.')).toBeVisible();
});
