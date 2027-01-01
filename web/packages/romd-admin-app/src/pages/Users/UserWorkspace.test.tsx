import { MantineProvider } from '@mantine/core';
import {
  assignUserRole,
  changeLibraryAccess,
  getLibraryAccountAccess,
  getUser,
  getUserLibraryAccess,
  type Library,
  listLibraries,
  type User,
  updateUser,
} from '@romd/admin-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { finalPage } from '../../test/workspacePages';
import { UserWorkspace } from './UserWorkspace';

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'operator',
      roles: [
        'Admin',
      ],
    },
  }),
}));
vi.mock('@romd/admin-api-client', async () => ({
  ...(await vi.importActual('@romd/admin-api-client')),
  getLibraryAccountAccess: vi.fn(),
  getUser: vi.fn(),
  listLibraries: vi.fn(),
  updateUser: vi.fn(),
  assignUserRole: vi.fn(),
  changeLibraryAccess: vi.fn(),
  getUserLibraryAccess: vi.fn(),
}));
const account: User = {
  id: 'member',
  email: 'member@example.com',
  roles: [
    'User',
  ],
  libraryId: null,
  assignmentRevision: 'reviewed',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getUser).mockResolvedValue({
    data: account,
  } as Awaited<ReturnType<typeof getUser>>);
  vi.mocked(listLibraries).mockResolvedValue({
    data: finalPage([]),
  } as Awaited<ReturnType<typeof listLibraries>>);
});
function mount() {
  const cache = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
      mutations: {
        retry: false,
      },
    },
  });
  const router = createMemoryRouter(
    [
      {
        path: '/users/:userId',
        element: <UserWorkspace />,
      },
      {
        path: '/users',
        element: <div>Directory</div>,
      },
    ],
    {
      initialEntries: [
        '/users/member',
      ],
    },
  );
  render(
    <MantineProvider>
      <QueryClientProvider client={cache}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  return {
    cache,
    router,
  };
}
it('preserves a dirty email when a background refresh replaces account data', async () => {
  const user = userEvent.setup();
  const { cache } = mount();
  const email = await screen.findByRole('textbox', {
    name: 'Email',
  });
  await user.clear(email);
  await user.type(email, 'draft@example.com');
  act(() =>
    cache.setQueryData(
      [
        'users',
        'detail',
        'member',
      ],
      {
        ...account,
        email: 'external@example.com',
      },
    ),
  );
  expect(email).toHaveValue('draft@example.com');
  await user.click(
    screen.getByRole('link', {
      name: 'Users',
    }),
  );
  expect(
    await screen.findByRole('dialog', {
      name: 'Discard unsaved changes?',
    }),
  ).toBeInTheDocument();
  await user.click(
    screen.getByRole('button', {
      name: 'Keep editing',
    }),
  );
  expect(email).toHaveValue('draft@example.com');
});
it('saves email independently and preserves the draft on failure', async () => {
  vi.mocked(updateUser).mockResolvedValue({
    error: {
      detail: 'Email is already in use.',
    },
  } as Awaited<ReturnType<typeof updateUser>>);
  const user = userEvent.setup();
  mount();
  const email = await screen.findByRole('textbox', {
    name: 'Email',
  });
  await user.clear(email);
  await user.type(email, 'draft@example.com');
  await user.click(
    screen.getByRole('button', {
      name: 'Save email',
    }),
  );
  await waitFor(() =>
    expect(updateUser).toHaveBeenCalledWith({
      path: {
        userId: 'member',
      },
      body: {
        email: 'draft@example.com',
        newPassword: null,
      },
    }),
  );
  expect(await screen.findByText('Email is already in use.')).toBeInTheDocument();
  expect(email).toHaveValue('draft@example.com');
  expect(assignUserRole).not.toHaveBeenCalled();
  expect(changeLibraryAccess).not.toHaveBeenCalled();
});

const currentLibrary: Library = {
  id: 'family',
  name: 'Family',
  configurationState: 'Valid',
  lastMaterializedAt: '2026-10-02T00:00:00Z',
  createdAt: '2026-10-01T00:00:00Z',
  itemCount: 1,
  needsMaterialization: false,
  isDefault: false,
  exportFormats: [],
};

const family = {
  libraryId: 'family',
  name: 'Family',
  state: 'Available',
  isStarting: true,
};
const guests = {
  libraryId: 'guests',
  name: 'Guests',
  state: 'Available',
  isStarting: false,
};
const kids = {
  libraryId: 'kids',
  name: 'Kids',
  state: 'NeedsPublication',
  isStarting: false,
};
const grants = (memberships: (typeof family)[], revision = 'membership-revision') => ({
  userId: account.id,
  email: account.email,
  memberships,
  revision,
});

async function openAccess(
  memberships = [
    family,
  ],
) {
  vi.mocked(getUserLibraryAccess).mockResolvedValue({
    data: grants(memberships),
  } as Awaited<ReturnType<typeof getUserLibraryAccess>>);
  vi.mocked(changeLibraryAccess).mockResolvedValue({
    data: grants(memberships, 'updated'),
  } as Awaited<ReturnType<typeof changeLibraryAccess>>);
  vi.mocked(getUser).mockResolvedValue({
    data: {
      ...account,
      libraryId: currentLibrary.id,
    },
  } as Awaited<ReturnType<typeof getUser>>);
  vi.mocked(listLibraries).mockResolvedValue({
    data: finalPage([
      currentLibrary,
      {
        ...currentLibrary,
        id: 'kids',
        name: 'Kids',
        lastMaterializedAt: null,
        needsMaterialization: true,
      },
      {
        ...currentLibrary,
        id: 'guests',
        name: 'Guests',
      },
    ]),
  } as Awaited<ReturnType<typeof listLibraries>>);
  const { cache } = mount();
  await userEvent.click(
    await screen.findByRole('tab', {
      name: 'Access',
    }),
  );
  await screen.findByRole('button', {
    name: 'Manage Family',
  });
  return cache;
}

it('checks the current assignment from effective access without changing the account', async () => {
  vi.mocked(getLibraryAccountAccess).mockResolvedValue({
    data: {
      state: 'Unassigned',
      libraryId: null,
      libraryName: null,
      publishedAt: null,
      ownedGames: null,
      selectedGameVisible: null,
    },
  } as Awaited<ReturnType<typeof getLibraryAccountAccess>>);
  mount();
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Check access',
    }),
  );
  expect(await screen.findByText('This account has no assigned library.')).toBeVisible();
  expect(getLibraryAccountAccess).toHaveBeenCalledWith(
    expect.objectContaining({
      path: {
        userId: 'member',
      },
    }),
  );
  expect(
    screen.queryByRole('link', {
      name: 'Open account',
    }),
  ).toBeNull();
  expect(changeLibraryAccess).not.toHaveBeenCalled();
});

it('reviews a draft addition and leaves the starting library intact', async () => {
  await openAccess();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Add library',
    }),
  );
  expect(
    screen.queryByRole('button', {
      name: /Family Published/,
    }),
  ).toBeNull();
  await userEvent.click(
    await screen.findByRole('button', {
      name: /Kids Awaiting publication/,
    }),
  );
  expect(await screen.findByText(/available after its first publication/)).toBeVisible();
  expect(screen.getByText(/need to sign in again/)).toBeVisible();
  expect(changeLibraryAccess).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Add access',
    }),
  );
  expect(await screen.findByText('member@example.com added to Kids.')).toBeVisible();
  expect(changeLibraryAccess).toHaveBeenCalledWith({
    path: {
      userId: 'member',
    },
    headers: {
      'If-Match': '"membership-revision"',
    },
    body: {
      action: 'Add',
      libraryId: 'kids',
    },
  });
});

async function removeFamily() {
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Manage Family',
    }),
  );
  await userEvent.click(
    await screen.findByRole('menuitem', {
      name: 'Remove from this library',
    }),
  );
  return screen.findByRole('radio', {
    name: 'Guests',
  });
}

it('preselects a sole remaining library and cancels without a write', async () => {
  await openAccess([
    family,
    guests,
  ]);
  expect(await removeFamily()).toBeChecked();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Cancel',
    }),
  );
  expect(changeLibraryAccess).not.toHaveBeenCalled();
  expect(screen.queryByText('Unsaved changes')).toBeNull();
});

it('requires a replacement when several libraries remain and sends it with removal', async () => {
  await openAccess([
    family,
    guests,
    kids,
  ]);
  const input = await removeFamily();
  const confirm = screen.getByRole('button', {
    name: 'Remove access',
  });
  expect(confirm).toBeDisabled();
  await userEvent.click(input);
  await userEvent.click(confirm);
  expect(changeLibraryAccess).toHaveBeenCalledWith({
    path: {
      userId: 'member',
    },
    headers: {
      'If-Match': '"membership-revision"',
    },
    body: {
      action: 'Remove',
      libraryId: 'family',
      replacementLibraryId: 'guests',
    },
  });
});

it('retains the reviewed revision and asks for a fresh review after a competing edit', async () => {
  const cache = await openAccess([
    family,
    guests,
  ]);
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Manage Guests',
    }),
  );
  await userEvent.click(
    await screen.findByRole('menuitem', {
      name: 'Make starting library',
    }),
  );
  const confirm = await screen.findByRole('button', {
    name: 'Make starting',
  });
  const changed = grants(
    [
      family,
      guests,
      kids,
    ],
    'external',
  );
  act(() =>
    cache.setQueryData(
      [
        'users',
        'memberships',
        'member',
      ],
      changed,
    ),
  );
  vi.mocked(getUserLibraryAccess).mockResolvedValue({
    data: changed,
  } as Awaited<ReturnType<typeof getUserLibraryAccess>>);
  vi.mocked(changeLibraryAccess).mockResolvedValueOnce({
    error: {
      detail: 'Conflict',
    },
    response: {
      status: 412,
    },
  } as Awaited<ReturnType<typeof changeLibraryAccess>>);
  await userEvent.click(confirm);
  expect(await screen.findByText(/Library access changed during review/)).toBeVisible();
  expect(changeLibraryAccess).toHaveBeenCalledWith({
    path: {
      userId: 'member',
    },
    headers: {
      'If-Match': '"membership-revision"',
    },
    body: {
      action: 'SetStarting',
      libraryId: 'guests',
    },
  });
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Review current access',
    }),
  );
  await waitFor(() => expect(screen.getAllByText('Kids')).toHaveLength(2));
  expect(changeLibraryAccess).toHaveBeenCalledTimes(1);
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Make starting',
    }),
  );
  expect(changeLibraryAccess).toHaveBeenLastCalledWith(
    expect.objectContaining({
      headers: {
        'If-Match': '"external"',
      },
    }),
  );
});
