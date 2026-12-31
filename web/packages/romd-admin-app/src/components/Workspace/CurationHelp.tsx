import { ActionIcon, Popover, Stack, Text, Tooltip } from '@mantine/core';
import { IconHelpCircle } from '@tabler/icons-react';
import { useState } from 'react';

export function CurationHelp({ concept }: { concept: 'Collections' | 'Libraries' }) {
  const [opened, setOpened] = useState(false);
  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      width={300}
      position="bottom-start"
      withArrow
      shadow="md"
    >
      <Popover.Target>
        <Tooltip
          label={`About ${concept.toLowerCase()}`}
          disabled={opened}
        >
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label={`About ${concept.toLowerCase()}`}
            onClick={() => setOpened((value) => !value)}
          >
            <IconHelpCircle size={19} />
          </ActionIcon>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="xs">
          <Text fw={600}>{concept}</Text>
          {concept === 'Libraries' ? (
            <>
              <Text size="sm">
                A library defines the titles and collections available to its audience.
              </Text>
              <Text size="sm">
                Collections and bundles supply games. Audience limits narrow the selection. Allowed
                games bypass those limits. Excluded games stay out.
              </Text>
              <Text
                size="sm"
                c="dimmed"
              >
                Publish this library to update access, browsable shelves and featured collections on
                Home.
              </Text>
            </>
          ) : (
            <>
              <Text size="sm">
                A collection is an ordered selection of titles, reusable across libraries.
              </Text>
              <Text size="sm">
                Curated collections let you review suggestions. Dynamic collections follow their
                filters automatically.
              </Text>
              <Text
                size="sm"
                c="dimmed"
              >
                Each library can use the games, show a shelf or do both. Changes go live when that
                library publishes.
              </Text>
            </>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
