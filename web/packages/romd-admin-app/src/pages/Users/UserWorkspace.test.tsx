import { MantineProvider } from '@mantine/core';
import {
  assignUserLibrary,
  assignUserRole,
  getLibraryAccountAccess,
  getUser,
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
  assignUserLibrary: vi.fn(),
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
  expect(assignUserLibrary).not.toHaveBeenCalled();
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

async function openAssignment() {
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
  const input = await screen.findByLabelText('Assigned library', {
    selector: 'input',
  });
  await waitFor(() => expect(input).toHaveValue('Family'));
  return {
    input,
    cache,
  };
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
  expect(assignUserLibrary).not.toHaveBeenCalled();
});

it('requires review of the affected account, draft and sessions before a move', async () => {
  const { input } = await openAssignment();
  await userEvent.click(input);
  await userEvent.click(
    await screen.findByRole('option', {
      name: 'Kids',
      hidden: true,
    }),
  );
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Save library',
    }),
  );
  expect(await screen.findByText('Move member@example.com from Family to Kids.')).toBeVisible();
  expect(screen.getByText(/access after the library is published/)).toBeVisible();
  expect(screen.getByText(/active sessions for this account will end/)).toBeVisible();
  expect(assignUserLibrary).not.toHaveBeenCalled();
  const response = {
    data: {
      ...account,
      libraryId: 'kids',
      assignmentRevision: 'updated',
    },
  };
  vi.mocked(getUser).mockResolvedValue(response as Awaited<ReturnType<typeof getUser>>);
  vi.mocked(assignUserLibrary).mockResolvedValue(
    response as Awaited<ReturnType<typeof assignUserLibrary>>,
  );
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Move account',
    }),
  );
  expect(await screen.findByText(/Consumer library saved/)).toBeVisible();
  expect(assignUserLibrary).toHaveBeenCalledWith({
    path: {
      userId: 'member',
    },
    headers: {
      'If-Match': '"reviewed"',
    },
    body: {
      libraryId: 'kids',
    },
  });
  expect(input).toHaveValue('Kids');
  expect(
    screen.getByRole('button', {
      name: 'Save library',
    }),
  ).toBeDisabled();
});

it('keeps a cancelled unassignment as an unsaved change', async () => {
  const { input } = await openAssignment();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Unassign library',
    }),
  );
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Save library',
    }),
  );
  expect(
    await screen.findByText(
      /Remove member@example.com from Family. They will have no library access/,
    ),
  ).toBeVisible();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Cancel',
    }),
  );
  expect(assignUserLibrary).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Discard library change',
    }),
  );
  expect(input).toHaveValue('Family');
});

it('submits the reviewed revision after a refresh and recovers from a concurrent move', async () => {
  const { input, cache } = await openAssignment();
  await userEvent.click(input);
  await userEvent.click(
    await screen.findByRole('option', {
      name: 'Kids',
      hidden: true,
    }),
  );
  const external = {
    ...account,
    libraryId: 'guests',
    assignmentRevision: 'external',
  };
  act(() =>
    cache.setQueryData(
      [
        'users',
        'detail',
        'member',
      ],
      external,
    ),
  );
  vi.mocked(getUser).mockResolvedValue({
    data: external,
  } as Awaited<ReturnType<typeof getUser>>);
  vi.mocked(assignUserLibrary).mockResolvedValue({
    error: {
      detail: 'Stale revision.',
    },
    response: new Response(null, {
      status: 412,
    }),
  } as Awaited<ReturnType<typeof assignUserLibrary>>);
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Save library',
    }),
  );
  expect(await screen.findByText('Move member@example.com from Family to Kids.')).toBeVisible();
  await userEvent.click(
    screen.getByRole('button', {
      name: 'Move account',
    }),
  );
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Review current assignment',
    }),
  );
  expect(assignUserLibrary).toHaveBeenCalledWith(
    expect.objectContaining({
      headers: {
        'If-Match': '"reviewed"',
      },
    }),
  );
  expect(assignUserLibrary).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(input).toHaveValue('Guests'));
  expect(
    screen.getByRole('button', {
      name: 'Save library',
    }),
  ).toBeDisabled();
});
