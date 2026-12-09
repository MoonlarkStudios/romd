import { Button, Loader, Stack, Text, VisuallyHidden } from '@mantine/core';
import { romdMotion } from '@romd/foundation';
import { IconAlertCircle, IconRefresh } from '@tabler/icons-react';
import { type ReactNode, useEffect, useState } from 'react';

export type StatusStateProps =
  | {
      kind: 'loading';
      label?: string;
      /** Content-shaped placeholder shown instead of the spinner; the label is then only announced. */
      skeleton?: ReactNode;
    }
  | {
      kind: 'error';
      message: string;
      onRetry?: () => void;
      retrying?: boolean;
      action?: ReactNode;
    }
  | {
      kind: 'empty';
      icon?: ReactNode;
      title: string;
      message?: string;
      action?: ReactNode;
    };

/**
 * The consumer app's single vocabulary for async states — mirrors the
 * console's ConsoleStatusState (icon or spinner, title, muted line, action).
 * Use this instead of bare Loaders or ad-hoc Alerts.
 */
export function StatusState(props: StatusStateProps) {
  if (props.kind === 'loading') {
    return (
      <>
        <LoadingAnnouncement label={props.label ?? 'Loading'} />
        {props.skeleton ?? (
          <Stack
            align="center"
            gap="sm"
            py={80}
            className="romd-loading-placeholder"
            aria-hidden
          >
            <Loader color="mint" />
            {props.label && <Text className="romd-metadata">{props.label}</Text>}
          </Stack>
        )}
      </>
    );
  }

  if (props.kind === 'error') {
    return (
      <Stack
        align="center"
        gap="sm"
        py={80}
        role="alert"
      >
        <IconAlertCircle
          size={28}
          color="var(--romd-warning)"
          aria-hidden
        />
        <Text
          fw={700}
          ta="center"
        >
          Something went wrong
        </Text>
        <Text
          size="sm"
          c="dimmed"
          ta="center"
          maw={420}
        >
          {props.message}
        </Text>
        {props.onRetry && (
          <Button
            variant="light"
            color="mint"
            leftSection={<IconRefresh size={16} />}
            onClick={props.onRetry}
            loading={props.retrying}
            mt="xs"
          >
            Try again
          </Button>
        )}
        {props.action}
      </Stack>
    );
  }

  return (
    <Stack
      align="center"
      gap="sm"
      py={80}
    >
      {props.icon && (
        <Text
          span
          c="dimmed"
          style={{
            display: 'grid',
            placeItems: 'center',
          }}
        >
          {props.icon}
        </Text>
      )}
      <Text
        className="romd-card-title"
        ta="center"
      >
        {props.title}
      </Text>
      {props.message && (
        <Text
          size="sm"
          c="dimmed"
          ta="center"
          maw={420}
        >
          {props.message}
        </Text>
      )}
      {props.action}
    </Stack>
  );
}

/**
 * Screen readers skip a live region inserted together with its text, so the
 * region mounts empty and the label arrives when loading placeholders reveal.
 * A load that finishes sooner is neither drawn nor announced.
 */
export function LoadingAnnouncement({ label }: { label: string }) {
  const [message, setMessage] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setMessage(label), romdMotion.durationMs.enter);
    return () => window.clearTimeout(timer);
  }, [
    label,
  ]);
  return <VisuallyHidden role="status">{message}</VisuallyHidden>;
}
