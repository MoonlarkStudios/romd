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
                Combine collections, bundles and handpicked games. Audience limits apply to the
                combined selection. Review and publish to change access.
              </Text>
              <Text
                size="sm"
                c="dimmed"
              >
                Each library chooses which collections to show as shelves and which to feature on
                Home.
              </Text>
            </>
          ) : (
            <>
              <Text size="sm">
                A collection is an ordered selection of titles, reusable across libraries.
              </Text>
              <Text size="sm">
                Use it as a game source, display it as a shelf, or do both. Source changes take
                effect when you publish the library.
              </Text>
              <Text
                size="sm"
                c="dimmed"
              >
                Creating a collection does not attach it to any library. Each library's access rules
                still apply.
              </Text>
            </>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
