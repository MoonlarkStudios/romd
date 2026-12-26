import { Button, Group, Paper, PasswordInput, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { type ProblemDetails, replaceConsumerPassword } from '@romd/consumer-api-client';
import { IconDevices, IconKey } from '@tabler/icons-react';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { SessionList } from './SignInSessions';

export function Account() {
  useDocumentTitle('Password & sessions');
  const { user, logout } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [mismatched, setMismatched] = useState(false);
  const change = useMutation({
    mutationFn: async () => {
      const { error, response } = await replaceConsumerPassword({
        body: {
          currentPassword,
          newPassword,
        },
      });
      if (!response?.ok) {
        const problem = error as ProblemDetails | undefined;
        throw new Error(problem?.detail ?? 'Your password could not be changed.');
      }
    },
    // The server ends every sign-in session, including this one.
    onSuccess: logout,
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const differs = newPassword !== confirmation;
    setMismatched(differs);
    change.reset();
    if (!differs) change.mutate();
  };

  return (
    <Stack
      maw={1100}
      mx="auto"
      gap="xl"
    >
      <Stack gap="xs">
        <Title
          order={1}
          className="romd-page-heading"
        >
          Password &amp; sessions
        </Title>
        {user && <Text c="dimmed">{user.email}</Text>}
      </Stack>
      <SimpleGrid
        cols={{
          base: 1,
          md: 2,
        }}
        spacing="xl"
      >
        <Paper
          p="lg"
          radius="lg"
          withBorder
          style={{
            alignSelf: 'start',
            background: 'var(--romd-surface)',
          }}
        >
          <Stack gap="lg">
            <Group gap="xs">
              <IconKey
                size={21}
                aria-hidden
                color="var(--romd-accent)"
              />
              <Title
                order={2}
                className="romd-section-heading"
              >
                Change password
              </Title>
            </Group>
            <Text
              className="romd-body"
              c="var(--romd-text-muted)"
            >
              Changing your password signs you out everywhere, including this browser. You’ll also
              need to replace each connection’s app password.
            </Text>
            <form onSubmit={submit}>
              <Stack>
                {/* Lets password managers file the new password under the right account. */}
                <input
                  type="text"
                  autoComplete="username"
                  value={user?.email ?? ''}
                  readOnly
                  hidden
                />
                <PasswordInput
                  label="Current password"
                  autoComplete="current-password"
                  required
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.currentTarget.value)}
                />
                <PasswordInput
                  label="New password"
                  description="At least 8 characters, with an uppercase letter, a lowercase letter and a number."
                  autoComplete="new-password"
                  required
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.currentTarget.value)}
                />
                <PasswordInput
                  label="Confirm new password"
                  autoComplete="new-password"
                  required
                  error={mismatched && 'The passwords do not match.'}
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.currentTarget.value)}
                />
                {change.isError && (
                  <Text
                    c="red"
                    role="alert"
                  >
                    {change.error.message}
                  </Text>
                )}
                <Button
                  type="submit"
                  loading={change.isPending}
                >
                  Change password
                </Button>
              </Stack>
            </form>
          </Stack>
        </Paper>
        <Stack>
          <Group gap="xs">
            <IconDevices
              size={21}
              aria-hidden
              color="var(--romd-accent)"
            />
            <Title
              order={2}
              className="romd-section-heading"
            >
              Sign-in sessions
            </Title>
          </Group>
          <SessionList />
        </Stack>
      </SimpleGrid>
    </Stack>
  );
}
