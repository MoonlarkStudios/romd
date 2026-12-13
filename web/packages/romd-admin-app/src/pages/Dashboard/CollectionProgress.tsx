import { Anchor, Group, Progress, RingProgress, Stack, Text } from '@mantine/core';
import type { TrackedCollectionPlatformStats } from '@romd/admin-api-client';
import { Link } from 'react-router';
import { usePermissions } from '../../hooks/usePermissions';
import classes from './Dashboard.module.css';
import { OverviewSection } from './OverviewSection';
import type { useOverview } from './useOverview';

function catalog(review: 'missing' | 'upgrades', systemKey?: string) {
  return `/catalog?${new URLSearchParams({
    view: 'tracked',
    releaseReview: review,
    ...(systemKey
      ? {
          systemKey,
        }
      : {}),
  })}`;
}

export function CollectionProgress({
  collection,
}: {
  collection: ReturnType<typeof useOverview>['collection'];
}) {
  const { canManageTitles } = usePermissions();
  const stats = collection.data;
  const empty = stats && Number(stats.trackedTitleCount) === 0;
  const percent = Number(stats?.completionPercent ?? 0);
  const systems = (stats?.platforms ?? [])
    .filter((item) => item.trackedTitleCount > 0)
    .sort(
      (a, b) =>
        b.missingTitleCount - a.missingTitleCount ||
        b.upgradeTitleCount - a.upgradeTitleCount ||
        a.platformName.localeCompare(b.platformName),
    )
    .slice(0, 4);
  return (
    <OverviewSection
      title="Collection progress"
      query={collection}
      action={
        <Anchor
          component={Link}
          to={empty ? '/catalog?view=all' : '/catalog?view=tracked'}
          size="sm"
        >
          {empty ? 'Browse catalog' : 'Open tracked catalog'}
        </Anchor>
      }
    >
      {!stats || empty ? (
        <Text
          size="sm"
          c="dimmed"
        >
          {canManageTitles
            ? 'Track titles in Catalog to define your collection goals.'
            : 'No titles are tracked yet.'}
        </Text>
      ) : (
        <div className={systems.length ? classes.collection : undefined}>
          <Group
            gap="lg"
            align="center"
          >
            <RingProgress
              size={116}
              thickness={10}
              roundCaps
              sections={[
                {
                  value: percent,
                  color: 'teal',
                },
              ]}
              label={
                <Text
                  ta="center"
                  fw={650}
                  size="lg"
                >
                  {percent.toFixed(1)}%
                </Text>
              }
            />
            <Stack
              gap={5}
              flex="1 1 170px"
            >
              <Text
                size="xl"
                fw={650}
              >
                {Number(stats.satisfiedTitleCount).toLocaleString()} /{' '}
                {Number(stats.trackedTitleCount).toLocaleString()}
              </Text>
              <Text
                size="sm"
                c="dimmed"
              >
                Tracked titles with a complete release
              </Text>
              <Anchor
                component={Link}
                size="sm"
                to={catalog('missing')}
              >
                {Number(stats.missingTitleCount).toLocaleString()} without a complete release
              </Anchor>
              <Anchor
                component={Link}
                size="sm"
                to={catalog('upgrades')}
              >
                {Number(stats.upgradeTitleCount).toLocaleString()} missing a preferred release
              </Anchor>
            </Stack>
          </Group>
          {systems.length > 0 && (
            <div className={classes.systems}>
              <Text
                size="xs"
                c="dimmed"
              >
                {stats.platforms.length > 4 ? 'Largest gaps by system' : 'System'}
              </Text>
              <Text
                size="xs"
                c="dimmed"
              >
                Missing
              </Text>
              <Text
                size="xs"
                c="dimmed"
              >
                Upgrades
              </Text>
              {systems.map((item) => (
                <SystemProgress
                  key={item.systemKey}
                  system={item}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </OverviewSection>
  );
}

function SystemProgress({ system }: { system: TrackedCollectionPlatformStats }) {
  const { platformName, systemKey, completionPercent, missingTitleCount, upgradeTitleCount } =
    system;
  const value = Number(completionPercent);
  return (
    <>
      <Stack
        gap={4}
        className={classes.systemName}
      >
        <Group
          justify="space-between"
          gap={4}
        >
          <Text size="sm">{platformName}</Text>
          <Text
            size="xs"
            c="dimmed"
          >
            {value.toFixed(1)}%
          </Text>
        </Group>
        <Progress
          size={4}
          color="teal"
          aria-label={`${platformName} complete`}
          value={value}
        />
      </Stack>
      <Anchor
        component={Link}
        ta="right"
        size="sm"
        to={catalog('missing', systemKey)}
        aria-label={`${platformName} — ${missingTitleCount} ${missingTitleCount === 1 ? 'title' : 'titles'} without a complete release`}
      >
        {Number(missingTitleCount).toLocaleString()}
      </Anchor>
      <Anchor
        component={Link}
        ta="right"
        size="sm"
        to={catalog('upgrades', systemKey)}
        aria-label={`${platformName} — ${upgradeTitleCount} ${upgradeTitleCount === 1 ? 'title' : 'titles'} missing a preferred release`}
      >
        {Number(upgradeTitleCount).toLocaleString()}
      </Anchor>
    </>
  );
}
