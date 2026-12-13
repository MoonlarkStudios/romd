import { Badge, Box, Button, Group, Menu, Stack, Text } from '@mantine/core';
import type { ConsumerRelease } from '@romd/consumer-api-client';
import { IconCheck, IconChevronDown } from '@tabler/icons-react';
import { formatList, releaseVersionCaption, releaseVersionName } from '../../utils/library';
import classes from './ReleaseVersionMenu.module.css';

interface ReleaseVersionMenuProps {
  releases: ConsumerRelease[];
  selectedRelease: ConsumerRelease;
  defaultReleaseId: string | null;
  captionId: string;
  onSelectRelease: (id: string) => void;
}

export function ReleaseVersionMenu({
  releases,
  selectedRelease,
  defaultReleaseId,
  captionId,
  onSelectRelease,
}: ReleaseVersionMenuProps) {
  const caption = releaseVersionCaption(selectedRelease, releases);
  return (
    <Menu
      position="bottom-end"
      width={320}
    >
      <Menu.Target>
        <Button
          size="md"
          variant="default"
          aria-label="Choose version"
          title={caption}
          aria-describedby={captionId}
          data-controller-label={caption}
          data-controller-select="Choose version"
          className={classes.trigger}
          rightSection={
            <IconChevronDown
              size={18}
              aria-hidden
            />
          }
        >
          <span
            id={captionId}
            className={classes.caption}
          >
            {caption}
          </span>
        </Button>
      </Menu.Target>
      <Menu.Dropdown className={classes.dropdown}>
        <Menu.Label>Choose version</Menu.Label>
        {releases.map((release) => (
          <Menu.Item
            key={release.id}
            aria-current={release.id === selectedRelease.id || undefined}
            leftSection={
              release.id === selectedRelease.id ? (
                <IconCheck
                  size={16}
                  color="var(--mantine-color-mint-4)"
                />
              ) : (
                <Box w={16} />
              )
            }
            onClick={() => onSelectRelease(release.id)}
          >
            <Stack
              component="span"
              gap={4}
            >
              <Group
                component="span"
                gap="xs"
              >
                <Text
                  component="span"
                  size="sm"
                  fw={600}
                >
                  {releaseVersionName(release)}
                </Text>{' '}
                {release.id === defaultReleaseId && (
                  <Badge
                    component="span"
                    size="xs"
                    variant="light"
                  >
                    Default
                  </Badge>
                )}
              </Group>{' '}
              <Text
                component="span"
                size="xs"
                c="dimmed"
              >
                {formatList(release.languages, 'Language unspecified')}
              </Text>
            </Stack>
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
