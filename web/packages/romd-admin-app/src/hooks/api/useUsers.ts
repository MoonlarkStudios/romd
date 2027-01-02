import type {
  ChangeLibraryAccessRequest,
  ChangePasswordRequest,
  CreateUserRequest,
  ProblemDetails,
  UpdateUserRequest,
  User,
} from '@romd/admin-api-client';
import {
  assignDefaultLibraryToUsers,
  assignUserRole,
  changeLibraryAccess,
  changeMyPassword,
  createUser,
  deleteUser,
  getUser,
  getUserLibraryAccess,
  listUsers,
  updateUser,
} from '@romd/admin-api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { collectPages } from '../../utils/collectPages';
import { ifMatch } from './titleConflict';
import { ApiClientError, invalidateLibraries } from './useLibraryManagement';

export type UserRole = 'User' | 'Contributor' | 'Manager' | 'Admin';

export const userRoleOptions: {
  value: UserRole;
  label: string;
}[] = [
  {
    value: 'User',
    label: 'User',
  },
  {
    value: 'Contributor',
    label: 'Contributor',
  },
  {
    value: 'Manager',
    label: 'Manager',
  },
  {
    value: 'Admin',
    label: 'Admin',
  },
];

export const userKeys = {
  all: [
    'users',
  ] as const,
  detail: (userId: string) =>
    [
      ...userKeys.all,
      'detail',
      userId,
    ] as const,
  memberships: (userId?: string) =>
    [
      ...userKeys.all,
      'memberships',
      userId,
    ] as const,
  lists: () =>
    [
      ...userKeys.all,
      'list',
    ] as const,
  list: () =>
    [
      ...userKeys.lists(),
    ] as const,
};

export { libraryManagementKeys as libraryKeys, useLibraries } from './useLibraryManagement';

function isProblemDetails(error: unknown): error is ProblemDetails {
  return typeof error === 'object' && error !== null && ('detail' in error || 'title' in error);
}

function getApiErrorMessage(error: unknown, fallback: string): string {
  if (!isProblemDetails(error)) {
    return fallback;
  }

  return error.detail ?? error.title ?? fallback;
}

function directoryRole(value?: string): UserRole | undefined {
  if (
    value === undefined ||
    value === 'User' ||
    value === 'Contributor' ||
    value === 'Manager' ||
    value === 'Admin'
  )
    return value;
  throw new Error('Invalid account role filter.');
}
function directoryStatus(
  value?: string,
): 'Active' | 'Suspended' | 'Pending activation' | undefined {
  if (
    value === undefined ||
    value === 'Active' ||
    value === 'Suspended' ||
    value === 'Pending activation'
  )
    return value;
  throw new Error('Invalid account status filter.');
}

export function useUserDirectory(
  filters: {
    search?: string;
    role?: string;
    status?: string;
    libraryId?: string;
    cursor?: string;
    limit?: number;
  },
  enabled = true,
) {
  return useQuery({
    queryKey: [
      ...userKeys.all,
      'directory',
      filters,
    ],
    enabled,
    queryFn: async ({ signal }) => {
      const response = await listUsers({
        query: {
          query: filters.search,
          role: directoryRole(filters.role),
          status: directoryStatus(filters.status),
          libraryId: filters.libraryId,
          cursor: filters.cursor,
          limit: filters.limit,
        },
        signal,
      });
      if (response.error || !response.data)
        throw new Error(getApiErrorMessage(response.error, 'Could not load the user directory.'));
      return response.data;
    },
  });
}

export function useUser(userId: string) {
  return useQuery({
    queryKey: userKeys.detail(userId),
    queryFn: async () => {
      const response = await getUser({
        path: {
          userId,
        },
      });
      if (response.error || !response.data)
        throw new Error(
          getApiErrorMessage(response.error, 'Account not found or could not be loaded.'),
        );
      return response.data;
    },
  });
}

export function useUsers() {
  return useQuery({
    queryKey: userKeys.list(),
    queryFn: async () => {
      return collectPages(async (cursor) => {
        const response = await listUsers({
          query: {
            cursor,
            limit: 100,
          },
        });
        if (response.error || !response.data) throw new Error('Failed to fetch users');
        return response.data;
      });
    },
  });
}

export function useCreateUser() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (request: CreateUserRequest) => {
      const response = await createUser({
        body: request,
      });
      if (response.error) {
        throw new Error(getApiErrorMessage(response.error, 'Failed to create user'));
      }
      return response.data as User;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: userKeys.all,
      });
    },
  });
}

export function useUpdateUser() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ userId, request }: { userId: string; request: UpdateUserRequest }) => {
      const response = await updateUser({
        path: {
          userId,
        },
        body: request,
      });
      if (response.error) {
        throw new Error(getApiErrorMessage(response.error, 'Failed to update user'));
      }
      return response.data as User;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: userKeys.all,
      });
    },
  });
}

export function useAssignUserRole() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ userId, role }: { userId: string; role: UserRole }) => {
      const response = await assignUserRole({
        path: {
          userId,
        },
        body: {
          role,
        },
      });
      if (response.error) {
        throw new Error(getApiErrorMessage(response.error, 'Failed to assign role'));
      }
      return response.data as User;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: userKeys.all,
      });
    },
  });
}

export function useUserLibraryAccess(userId?: string) {
  return useQuery({
    queryKey: userKeys.memberships(userId),
    refetchOnMount: 'always',
    enabled: !!userId,
    staleTime: 0,
    queryFn: async ({ signal }) => {
      if (!userId) throw new Error('Choose a person.');
      const response = await getUserLibraryAccess({
        path: {
          userId,
        },
        signal,
      });
      if (response.error || !response.data)
        throw new Error(getApiErrorMessage(response.error, 'Could not load library memberships.'));
      return response.data;
    },
  });
}

export function useChangeLibraryAccess() {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async ({
      userId,
      revision,
      change,
    }: {
      userId: string;
      revision: string;
      change: ChangeLibraryAccessRequest;
    }) => {
      const response = await changeLibraryAccess({
        path: {
          userId,
        },
        headers: ifMatch(revision),
        body: change,
      });
      if (response.error || !response.data) {
        throw new ApiClientError(
          getApiErrorMessage(response.error, 'Could not change library access.'),
          response.response?.status,
        );
      }
      return response.data;
    },
    onSettled: (access, error) => {
      if (access) client.setQueryData(userKeys.memberships(access.userId), access);
      if (access || (error instanceof ApiClientError && error.status === 412)) {
        void client.invalidateQueries({
          queryKey: userKeys.all,
        });
        void invalidateLibraries(client);
      }
    },
  });
}

export function useDeleteUser() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (userId: string) => {
      const response = await deleteUser({
        path: {
          userId,
        },
      });
      if (response.error) {
        throw new Error(getApiErrorMessage(response.error, 'Failed to delete user'));
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: userKeys.all,
      });
    },
  });
}

export function useAssignDefaultLibraryToUsers() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (userIds: string[]) => {
      const response = await assignDefaultLibraryToUsers({
        body: {
          userIds,
        },
      });
      if (response.error) {
        throw new Error(getApiErrorMessage(response.error, 'Failed to assign default library'));
      }
      return response.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: userKeys.all,
      });
    },
  });
}

export function useChangePassword() {
  return useMutation({
    mutationFn: async (request: ChangePasswordRequest) => {
      const response = await changeMyPassword({
        body: request,
      });
      if (response.error) {
        throw new Error(getApiErrorMessage(response.error, 'Failed to change password'));
      }
    },
  });
}
