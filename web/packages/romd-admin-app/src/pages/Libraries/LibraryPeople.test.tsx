import {
  changeLibraryAccess,
  getLibraryAccountAccess,
  getUserLibraryAccess,
  type Library,
  listLibraries,
  listUsers,
  type User,
} from '@romd/admin-api-client';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '../../test/utils/render';
import { finalPage } from '../../test/workspacePages';
import { LibraryPeople } from './LibraryPeople';

vi.mock('@romd/admin-api-client', async () => ({
  ...(await vi.importActual('@romd/admin-api-client')),
  listUsers: vi.fn(),
  listLibraries: vi.fn(),
  changeLibraryAccess: vi.fn(),
  getUserLibraryAccess: vi.fn(),
  getLibraryAccountAccess: vi.fn(),
}));
vi.mock('../../components/TitleSearchSelect', () => ({
  TitleSearchSelect: ({ onChange }: { onChange: (id: string) => void }) => (
    <button
      type="button"
      onClick={() => onChange('title')}
    >
      Check game
    </button>
  ),
}));

const library: Library = {
  id: 'kids',
  name: 'Kids',
  configurationState: 'Valid',
  createdAt: '2026-10-01T00:00:00Z',
  lastMaterializedAt: '2026-10-02T00:00:00Z',
  itemCount: 2,
  isDefault: false,
  needsMaterialization: false,
  exportFormats: [],
};
const member: User = {
  id: 'member',
  email: 'member@example.com',
  roles: [
    'User',
  ],
  libraryId: library.id,
  createdAt: library.createdAt,
  updatedAt: null,
  assignmentRevision: 'current',
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getUserLibraryAccess).mockResolvedValue({
    data: {
      userId: member.id,
      email: member.email,
      revision: 'grants',
      memberships: [
        {
          libraryId: library.id,
          name: library.name,
          isStarting: true,
          state: 'Available',
        },
      ],
    },
  } as Awaited<ReturnType<typeof getUserLibraryAccess>>);
  vi.mocked(listUsers).mockResolvedValue({
    data: finalPage([
      member,
    ]),
  } as Awaited<ReturnType<typeof listUsers>>);
  vi.mocked(listLibraries).mockResolvedValue({
    data: finalPage([
      library,
    ]),
  } as Awaited<ReturnType<typeof listLibraries>>);
});

it('links the published account access result to diagnostics for that game and audience', async () => {
  const access = {
    state: 'Available',
    libraryId: library.id,
    libraryName: library.name,
    publishedAt: library.lastMaterializedAt,
    ownedGames: 2,
    selectedGameVisible: null,
  };
  vi.mocked(getLibraryAccountAccess)
    .mockResolvedValueOnce({
      data: access,
    } as Awaited<ReturnType<typeof getLibraryAccountAccess>>)
    .mockResolvedValue({
      data: {
        ...access,
        selectedGameVisible: false,
      },
    } as Awaited<ReturnType<typeof getLibraryAccountAccess>>);
  render(<LibraryPeople library={library} />);
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Check access',
    }),
  );
  expect(await screen.findByText('2 owned games visible')).toBeVisible();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Check game',
    }),
  );
  expect(await screen.findByText('Hidden in Kids.')).toBeVisible();
  expect(getLibraryAccountAccess).toHaveBeenLastCalledWith(
    expect.objectContaining({
      path: {
        userId: member.id,
      },
      query: {
        titleId: 'title',
        libraryId: 'kids',
      },
    }),
  );
  expect(
    screen.getByRole('link', {
      name: 'Inspect game visibility',
    }),
  ).toHaveAttribute('href', '/libraries/kids?tab=preview&inspect=title');
  expect(
    screen.getByRole('link', {
      name: 'Open account',
    }),
  ).toHaveAttribute('href', '/users/member?tab=access');
});

it('warns before removing the last membership and sends the membership revision', async () => {
  vi.mocked(changeLibraryAccess).mockResolvedValue({
    data: {
      userId: member.id,
      email: member.email,
      memberships: [],
      revision: 'next',
    },
  } as Awaited<ReturnType<typeof changeLibraryAccess>>);
  render(<LibraryPeople library={library} />);
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Manage member@example.com',
    }),
  );
  await userEvent.click(
    await screen.findByRole('menuitem', {
      name: 'Remove from this library',
    }),
  );
  expect(await screen.findByText(/lose access to all libraries/)).toBeVisible();
  expect(screen.getByText(/need to sign in again/)).toHaveTextContent(
    'WebDAV connections to Kids will be revoked.',
  );
  expect(changeLibraryAccess).not.toHaveBeenCalled();
  vi.mocked(listUsers).mockResolvedValue({
    data: finalPage([]),
  } as Awaited<ReturnType<typeof listUsers>>);
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Remove access',
    }),
  );
  expect(await screen.findByText('member@example.com removed from Kids.')).toBeVisible();
  expect(await screen.findByText('No one belongs to this library yet.')).toBeVisible();
  expect(changeLibraryAccess).toHaveBeenCalledWith({
    path: {
      userId: member.id,
    },
    headers: {
      'If-Match': '"grants"',
    },
    body: {
      action: 'Remove',
      libraryId: 'kids',
    },
  });
});

it('recognizes secondary members and previews additive access without moving the starting grant', async () => {
  const secondary = {
    ...member,
    libraryId: 'family',
    additionalLibraryIds: [
      'kids',
    ],
  };
  const other = {
    ...member,
    id: 'new',
    email: 'other@example.com',
    libraryId: 'family',
  };
  vi.mocked(listUsers).mockImplementation(
    async (options) =>
      ({
        data: finalPage(
          options?.query?.libraryId
            ? [
                secondary,
              ]
            : [
                secondary,
                other,
              ],
        ),
      }) as Awaited<ReturnType<typeof listUsers>>,
  );
  vi.mocked(getUserLibraryAccess).mockResolvedValue({
    data: {
      userId: other.id,
      email: other.email,
      revision: 'fresh',
      memberships: [
        {
          libraryId: 'family',
          name: 'Family',
          state: 'Available',
          isStarting: true,
        },
      ],
    },
  } as Awaited<ReturnType<typeof getUserLibraryAccess>>);
  vi.mocked(changeLibraryAccess).mockResolvedValue({
    data: {
      userId: other.id,
      email: other.email,
      memberships: [],
      revision: 'after',
    },
  } as Awaited<ReturnType<typeof changeLibraryAccess>>);
  render(<LibraryPeople library={library} />);
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Add person',
    }),
  );
  expect(
    await screen.findByRole('button', {
      name: /member@example.com Member/i,
    }),
  ).toBeDisabled();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'other@example.com',
    }),
  );
  expect((await screen.findByText('Family')).closest('li')).toHaveTextContent('Starting');
  expect(screen.getAllByText('Kids').at(-1)?.closest('li')).not.toHaveTextContent('Starting');
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Add access',
    }),
  );
  expect(changeLibraryAccess).toHaveBeenCalledWith({
    path: {
      userId: other.id,
    },
    headers: {
      'If-Match': '"fresh"',
    },
    body: {
      action: 'Add',
      libraryId: 'kids',
    },
  });
});

it('reads current access before reviewing an immediate re-add from People', async () => {
  const empty = {
    userId: member.id,
    email: member.email,
    memberships: [],
    revision: 'removed',
  };
  vi.mocked(changeLibraryAccess).mockResolvedValue({
    data: empty,
  } as Awaited<ReturnType<typeof changeLibraryAccess>>);
  render(<LibraryPeople library={library} />);
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Manage member@example.com',
    }),
  );
  await userEvent.click(
    await screen.findByRole('menuitem', {
      name: 'Remove from this library',
    }),
  );
  const confirm = await screen.findByRole('button', {
    name: 'Remove access',
  });
  vi.mocked(listUsers).mockImplementation(
    async (options) =>
      ({
        data: finalPage(
          options?.query?.libraryId
            ? []
            : [
                {
                  ...member,
                  libraryId: null,
                },
              ],
        ),
      }) as Awaited<ReturnType<typeof listUsers>>,
  );
  await userEvent.click(confirm);
  await screen.findByText('No one belongs to this library yet.');
  // Another admin adds Family after the roster refresh, before the next review.
  vi.mocked(getUserLibraryAccess).mockResolvedValue({
    data: {
      ...empty,
      revision: 'latest',
      memberships: [
        {
          libraryId: 'family',
          name: 'Family',
          state: 'Available',
          isStarting: true,
        },
      ],
    },
  } as Awaited<ReturnType<typeof getUserLibraryAccess>>);
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Add person',
    }),
  );
  await userEvent.click(
    await screen.findByRole('button', {
      name: member.email,
    }),
  );
  expect((await screen.findByText('Family')).closest('li')).toHaveTextContent('Starting');
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Add access',
    }),
  );
  expect(changeLibraryAccess).toHaveBeenLastCalledWith({
    path: {
      userId: member.id,
    },
    headers: {
      'If-Match': '"latest"',
    },
    body: {
      action: 'Add',
      libraryId: 'kids',
    },
  });
});
