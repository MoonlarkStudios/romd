import {
  assignUserLibrary,
  getLibraryAccountAccess,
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
  assignUserLibrary: vi.fn(),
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
  expect(await screen.findByText('This game is hidden from this account.')).toBeVisible();
  expect(getLibraryAccountAccess).toHaveBeenLastCalledWith(
    expect.objectContaining({
      path: {
        userId: member.id,
      },
      query: {
        titleId: 'title',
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
  ).toHaveAttribute('href', '/users/member');
});

it('confirms and unassigns a member with the reviewed revision from the library roster', async () => {
  vi.mocked(assignUserLibrary).mockResolvedValue({
    data: {
      ...member,
      libraryId: null,
      assignmentRevision: 'next',
    },
  } as Awaited<ReturnType<typeof assignUserLibrary>>);
  render(<LibraryPeople library={library} />);
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Unassign',
    }),
  );
  expect(await screen.findByText(/Remove member@example.com from Kids/)).toBeVisible();
  expect(screen.getByText(/active sessions for this account will end/)).toBeVisible();
  expect(assignUserLibrary).not.toHaveBeenCalled();
  vi.mocked(listUsers).mockResolvedValue({
    data: finalPage([]),
  } as Awaited<ReturnType<typeof listUsers>>);
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Unassign account',
    }),
  );
  expect(await screen.findByText('member@example.com removed from Kids.')).toBeVisible();
  expect(await screen.findByText('No one is assigned to this library.')).toBeVisible();
  expect(assignUserLibrary).toHaveBeenCalledWith({
    path: {
      userId: member.id,
    },
    headers: {
      'If-Match': '"current"',
    },
    body: {
      libraryId: null,
    },
  });
});
