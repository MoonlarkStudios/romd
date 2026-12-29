import { Box, Group, Stack, Text, Title } from '@mantine/core';
import type { ReactNode } from 'react';

/** The host supplies controls and scroll behavior on interactive shelves. */
export function ShelfRail({
  title,
  heading,
  subtitle,
  actions,
  backdrop,
  children,
}: {
  title: string;
  heading?: ReactNode;
  subtitle?: string | null;
  actions?: ReactNode;
  backdrop?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Stack
      gap="xs"
      data-controller-shelf={title}
      className="romd-art-shelf"
    >
      {backdrop}
      <Group
        className="romd-shelf-heading"
        align="center"
        gap="sm"
        wrap="nowrap"
      >
        <Title
          order={2}
          className="romd-section-heading"
        >
          {heading ?? title}
        </Title>
        {actions}
      </Group>
      {subtitle && (
        <Text
          className="romd-body"
          c="dimmed"
          lineClamp={3}
        >
          {subtitle}
        </Text>
      )}
      <Box className="romd-rail-wrap">{children}</Box>
    </Stack>
  );
}
