import { Alert, Button, Group, Stack, Text, Title } from '@mantine/core';
import type { Library } from '@romd/admin-api-client';
import { Link, useSearchParams } from 'react-router';
import classes from './Libraries.module.css';

export function LocalChoices({ library }: { library: Library }) {
  const [params] = useSearchParams();
  function choicePath(choice?: string) {
    const next = new URLSearchParams(params);
    next.delete('choose');
    next.set('tab', choice ? 'sources' : 'picks');
    if (choice) next.set('choice', choice);
    else next.set('from', 'sources');
    return `?${next}`;
  }
  return (
    <>
      {(library.configuration?.includeMatchingGames || !!library.catalogRuleCount) && (
        <Alert title="Existing library rules">
          {library.configuration?.includeMatchingGames &&
            'Matching games are included automatically. '}
          {!!library.catalogRuleCount && `${library.catalogRuleCount} saved filters. `}
          Manage existing rules in Advanced setup. Create new rules in a Dynamic collection.
        </Alert>
      )}
      <Stack gap="xs">
        <Group
          justify="space-between"
          gap="xs"
        >
          <Title
            order={3}
            className={classes.sectionHeading}
          >
            Only in this library
          </Title>
          <Button
            variant="light"
            component={Link}
            to={choicePath()}
          >
            Add individual games
          </Button>
        </Group>
        <Text
          size="sm"
          c="dimmed"
        >
          {library.configuration?.titleSelectionMode === 'Rules'
            ? 'Handpicks bypass genre and parent library limits.'
            : 'Handpicked games still follow audience limits.'}{' '}
          A local exclusion hides a game across all sources here.
        </Text>
        <Group gap="xs">
          <Button
            variant="default"
            size="sm"
            component={Link}
            to={choicePath('Handpicked')}
          >
            {(library.handpickedCount ?? 0).toLocaleString()} handpicked
          </Button>
          <Button
            variant="default"
            size="sm"
            component={Link}
            to={choicePath('Excluded')}
          >
            {(library.excludedCount ?? 0).toLocaleString()} excluded here
          </Button>
          <Button
            variant="subtle"
            size="sm"
            component={Link}
            to={choicePath('Selected')}
          >
            Inspect selected games
          </Button>
        </Group>
      </Stack>
    </>
  );
}
