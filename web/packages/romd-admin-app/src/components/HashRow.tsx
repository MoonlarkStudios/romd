import { ActionIcon, Code, Group, Text, Tooltip } from '@mantine/core';
import { useClipboard } from '@mantine/hooks';
import { IconCheck, IconCopy } from '@tabler/icons-react';
import classes from './HashRow.module.css';

interface HashRowProps {
  label: string;
  value: string | null | undefined;
}

export function HashRow({ label, value }: HashRowProps) {
  const clipboard = useClipboard();
  return (
    <Group
      className={classes.row}
      wrap="nowrap"
      align="flex-start"
      gap="sm"
    >
      <Text
        w={55}
        size="xs"
        c="dimmed"
        pt={7}
        style={{
          flexShrink: 0,
        }}
      >
        {label}
      </Text>
      {value ? (
        <Code className={classes.value}>
          <span className={classes.hash}>
            {value}
            {clipboard.error && (
              <Text
                component="span"
                display="block"
                role="alert"
                size="xs"
                c="red"
              >
                Copy failed. Select the hash to copy it manually.
              </Text>
            )}
          </span>
          <Tooltip label={clipboard.copied ? 'Copied' : `Copy ${label}`}>
            <ActionIcon
              className={classes.copy}
              data-copied={clipboard.copied || undefined}
              aria-label={`Copy ${label}`}
              variant="subtle"
              color={clipboard.copied ? 'teal' : 'gray'}
              onClick={() => {
                clipboard.reset();
                clipboard.copy(value);
              }}
            >
              {clipboard.copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
            </ActionIcon>
          </Tooltip>
        </Code>
      ) : (
        <Text
          size="sm"
          c="dimmed"
          pt={4}
        >
          Not recorded
        </Text>
      )}
    </Group>
  );
}
