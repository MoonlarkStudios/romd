import { Anchor, Button, Group, Stack, Text, Title } from '@mantine/core';
import type { Library, ManagedSystem } from '@romd/admin-api-client';
import { Link } from 'react-router';
import workspace from '../../components/Workspace/Workspace.module.css';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import type { HealthStats } from '../../hooks/api/useHealthStats';
import classes from './Dashboard.module.css';

export function FirstLibrary({
  library,
  health,
  systems,
}: {
  library: Library;
  health: HealthStats;
  systems: ManagedSystem[];
}) {
  const enabled = systems.filter((system) => system.enabled);
  const hasSource = enabled.some((system) => system.state === 'Ready');
  const processing = enabled.some((system) => system.state === 'Processing');
  const hasRouted = health.routedCount > 0;
  const unrouted = health.unroutedCount > 0;
  const step = hasRouted ? 4 : unrouted || hasSource ? 3 : enabled.length ? 2 : 1;
  const libraryPath = `/libraries/${library.id}?tab=games`;
  const guidance = hasRouted
    ? `Review the games in ${library.name} and publish the library to make them available in the consumer portal.`
    : unrouted
      ? 'Some imported files still need a destination. Review their catalog routing before publishing.'
      : step === 1
        ? 'Add a system and a DAT catalog so ROMD can match your files by checksum. You can also import a DAT alongside your games.'
        : step === 2
          ? processing
            ? 'Your catalog is processing. Wait for it to finish before importing games.'
            : 'Add or review a DAT catalog for your system. Files without a match are skipped by default.'
          : 'Import your games. ROMD matches files by checksum and shows the results for each file.';
  return (
    <Stack
      className={workspace.panel}
      gap="sm"
    >
      <Group justify="space-between">
        <Title
          order={2}
          className={workspace.sectionHeading}
        >
          Set up your first library
        </Title>
        <Text
          size="sm"
          c="dimmed"
        >
          Step {step} of 4
        </Text>
      </Group>
      <ol
        aria-label="Library setup"
        className={classes.steps}
      >
        {[
          'System',
          'Catalog',
          'Import',
          'Publish',
        ].map((label, index) => (
          <li
            key={label}
            className={classes.step}
            data-active={index < step || undefined}
            aria-current={index + 1 === step ? 'step' : undefined}
          >
            {label}
          </li>
        ))}
      </ol>
      <Text size="sm">{guidance}</Text>
      <Group gap="sm">
        {step === 1 && (
          <Button
            component={Link}
            to="/systems"
            {...workspaceActionProps}
          >
            Set up a system
          </Button>
        )}
        {step === 2 && (
          <Button
            component={Link}
            to={
              enabled.length === 1
                ? `/systems/${enabled[0].key}?tab=sources`
                : processing
                  ? '/systems'
                  : '/systems?attention=1'
            }
            {...workspaceActionProps}
          >
            Review catalog sources
          </Button>
        )}
        {hasRouted && (
          <Button
            component={Link}
            to={libraryPath}
            {...workspaceActionProps}
          >
            Review {library.name}
          </Button>
        )}
        {unrouted && (
          <Button
            component={Link}
            to="/roms?tab=all&status=unrouted"
            variant={hasRouted ? 'light' : 'filled'}
            {...workspaceActionProps}
          >
            Review files without a game
          </Button>
        )}
        <Button
          component={Link}
          to="/roms/import"
          variant={step === 3 && !unrouted ? 'filled' : 'default'}
        >
          Import files
        </Button>
        {!hasRouted && (
          <Anchor
            component={Link}
            to={libraryPath}
            size="sm"
          >
            Open {library.name} draft
          </Anchor>
        )}
        <Anchor
          component={Link}
          to="/jobs?type=upload"
          size="sm"
        >
          Review import results
        </Anchor>
      </Group>
    </Stack>
  );
}
