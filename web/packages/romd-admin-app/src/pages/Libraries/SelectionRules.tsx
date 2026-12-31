import { Button, Group, SegmentedControl, Text } from '@mantine/core';
import type { SavedGameRule } from '@romd/admin-api-client';
import { IconCheck, IconRefresh } from '@tabler/icons-react';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import classes from './LibraryPicks.module.css';
import type { LibraryPicksState } from './useLibraryPicks';

export function ruleLabel(rule: SavedGameRule) {
  return (
    [
      rule.system?.compactLabel || rule.system?.name,
      rule.genre,
      rule.localFilesOnly && 'Local files',
    ]
      .filter(Boolean)
      .join(' · ') || 'Entire catalog'
  );
}

export function RuleChoices({ browser }: { browser: LibraryPicksState }) {
  const { rules, captures, following, collection, stop, sync } = browser;
  if (stop || sync)
    return (
      <div className={classes.captures}>
        <IconRefresh size={18} />
        <div>
          <Text
            size="sm"
            fw={650}
          >
            {stop ? `Stop following ${ruleLabel(stop)}` : 'Update collection from saved rules'}
          </Text>
          <Text size="xs">Review games entering and leaving. Pinned games stay in place.</Text>
        </div>
      </div>
    );
  if (!captures.length) return null;
  return (
    <section
      className={classes.ruleChoices}
      aria-label="Selected filters"
    >
      {captures.map(({ label, filter, count }) => {
        const reason =
          !collection && !browser.inline
            ? 'Only these games. Select a highlighted game to skip it.'
            : filter.query
              ? 'Title searches can only be added once. Clear search to follow a filter.'
              : browser.existingRule(filter)
                ? 'Already following. These games will stay pinned if they stop matching.'
                : !filter.keepUpdated &&
                    (browser.inline ? 0 : rules.length) + following.length >= 32
                  ? 'You can follow up to 32 filters.'
                  : undefined;
        return (
          <div
            className={classes.captures}
            key={filter.matchKey}
          >
            {filter.keepUpdated ? <IconRefresh size={18} /> : <IconCheck size={18} />}
            <div className={classes.ruleInfo}>
              <Text
                fw={650}
                size="sm"
              >
                {label} · {count.toLocaleString()}{' '}
                {browser.inline && filter.keepUpdated
                  ? 'available here'
                  : count === 1
                    ? 'match'
                    : 'matches'}
              </Text>
              <Text size="xs">
                {reason ??
                  (filter.keepUpdated
                    ? collection
                      ? browser.smart
                        ? 'Future matches update this collection and its draft shelves automatically.'
                        : 'Review future changes before updating drafts.'
                      : 'The collection includes every catalog match, even games picked or excluded here. Select a highlighted game to skip it.'
                    : 'Only these games. Select a highlighted game to skip it.')}
              </Text>
            </div>
            {!reason && !browser.creating && (
              <SegmentedControl
                aria-label={`How to add ${label}`}
                value={filter.keepUpdated ? 'rule' : 'once'}
                disabled={browser.stale || browser.save.isPending}
                onChange={(value) => browser.setKeepUpdated(filter.matchKey, value === 'rule')}
                size="xs"
                color="teal"
                data={[
                  {
                    value: 'once',
                    label: 'Add once',
                    disabled: count === 0,
                  },
                  {
                    value: 'rule',
                    label: 'Keep updated',
                  },
                ]}
              />
            )}
          </div>
        );
      })}
      {following.length > 0 && !browser.inline && (
        <Text
          size="xs"
          c="dimmed"
        >
          Skips apply across ongoing filters here. Individual picks stay pinned.
        </Text>
      )}
    </section>
  );
}

export function SavedRules({ browser }: { browser: LibraryPicksState }) {
  const { rules, page, collection, selection, busy } = browser;
  if (!page || !rules.length) return null;
  const pending = page.pendingAddCount + page.pendingRemoveCount;
  return (
    <section
      className={classes.rulePanel}
      aria-label="Ongoing rules"
    >
      <Group
        justify="space-between"
        gap="xs"
      >
        <Group gap={6}>
          <IconRefresh size={17} />
          <Text
            fw={650}
            size="sm"
          >
            Keeping updated
          </Text>
          <Text
            size="sm"
            c="dimmed"
          >
            · {rules.length} {rules.length === 1 ? 'filter' : 'filters'}
          </Text>
        </Group>
        {collection && pending > 0 && (
          <Button
            {...workspaceActionProps}
            size="compact-sm"
            disabled={!!selection || busy}
            onClick={() => browser.beginRuleReview()}
          >
            Select updates (+{page.pendingAddCount.toLocaleString()} / −
            {page.pendingRemoveCount.toLocaleString()})
          </Button>
        )}
      </Group>
      <Text
        size="xs"
        c="dimmed"
        mt={4}
      >
        {browser.smart
          ? 'Matches update automatically. Each library publishes its own games and shelves.'
          : collection
            ? pending
              ? 'Review changes before updating library drafts.'
              : 'Up to date. New matches wait here for review.'
            : 'New matches join Draft. Live changes only when you publish.'}{' '}
        Choose an automatic game to skip it or pin it to keep it.
      </Text>
      {rules.map((rule) => (
        <Group
          key={rule.key}
          justify="space-between"
          gap="xs"
          className={classes.ruleRow}
        >
          <Button
            {...workspaceActionProps}
            size="compact-sm"
            variant="light"
            onClick={() =>
              browser.filter({
                scope: 'All',
                search: '',
                systemKey: rule.system?.key,
                genre: rule.genre ?? undefined,
                localFilesOnly: rule.localFilesOnly,
              })
            }
          >
            {ruleLabel(rule)} · {rule.matchCount.toLocaleString()}
          </Button>
          <Button
            size="compact-xs"
            variant="subtle"
            color="gray"
            disabled={!!selection || busy}
            aria-label={`Stop following ${ruleLabel(rule)}`}
            onClick={() => browser.beginRuleReview(rule)}
          >
            Stop following
          </Button>
        </Group>
      ))}
    </section>
  );
}
