import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Modal,
  Skeleton,
  Stack,
  Text,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import type {
  GameSelectionAudience,
  GameSelectionItem,
  GameSelectionPreview,
} from '@romd/admin-api-client';
import {
  IconChevronLeft,
  IconChevronRight,
  IconPin,
  IconRefresh,
  IconRotateClockwise2,
  IconX,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { GameCover } from '../../components/GameCover';
import { collectionBehaviorLabel } from '../Collections/collectionBehavior';
import { AddTo } from './AddTo';
import { hasDifferences, SourceReview } from './InlineSource';
import classes from './LibraryPicks.module.css';
import { ruleLabel } from './SelectionRules';
import { labels } from './selectionLabels';
import { type LibraryPicksState, pickLimit, previewSelection } from './useLibraryPicks';
import { gamesLabel, useSelectionSave } from './useSelectionSave';

const choiceLabel: Record<string, string> = {
  Source: 'Collection',
  SourceAndPick: 'Both',
  SourceAndRelease: 'Release pick',
  Exclude: 'Exclude here',
  ExcludePick: 'Exclude & remove pick',
  ClearExclusion: 'Clear exclusion',
  Unpin: 'Unpin',
  RemovePick: 'Remove pick',
};

function summary(
  browser: LibraryPicksState,
  addCount = browser.addCount,
  removeCount = browser.removeCount,
) {
  if (browser.source && addCount !== undefined)
    return browser.localAddCount
      ? `${addCount.toLocaleString()} in filters · ${browser.localAddCount.toLocaleString()} local`
      : `${addCount.toLocaleString()} selected · ${browser.reuse ? 'Compare' : collectionBehaviorLabel(browser.source.behavior)}`;
  if (browser.choices.size) {
    const count = browser.choices.size + browser.pins.length + browser.changes.length;
    return count === 1 ? '1 change' : `${count.toLocaleString()} changes`;
  }
  if (addCount === undefined) return browser.matchError ? 'Check selection' : 'Counting games…';
  if (!addCount && !removeCount && !browser.pins.length) {
    if (browser.behavior)
      return browser.behavior === 'Smart' ? 'Start automatic updates' : 'Stop automatic updates';
    if (browser.sync && browser.smart && !browser.groups && !browser.exceptions.length)
      return 'Refresh collection';
    if (browser.stop) return 'Stop following';
    if (browser.groups) return 'Update rules';
    if (browser.sync && browser.exceptions.length) return 'Save exceptions';
    if (browser.following.length) return 'Follow future matches';
    if (browser.restoreSaved.length) return 'Restore to rules';
    return 'No games selected';
  }
  return [
    browser.pins.length > 0 && `${browser.pins.length.toLocaleString()} to pin`,
    addCount > 0 && `${addCount.toLocaleString()} to add`,
    removeCount > 0 && `${removeCount.toLocaleString()} to remove`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function saveProgress(browser: LibraryPicksState, preview: GameSelectionPreview) {
  const { source, addCount, removeCount } = preview;
  if (source)
    return browser.reuse
      ? 'Linking collection…'
      : `Creating collection with ${gamesLabel(source.memberCount)}…`;
  if (addCount && removeCount)
    return `Adding ${addCount.toLocaleString()} · Removing ${removeCount.toLocaleString()}…`;
  if (removeCount) return `Removing ${gamesLabel(removeCount)}…`;
  if (addCount) return `Adding ${gamesLabel(addCount)}…`;
  if (browser.behavior === 'Smart') return 'Enabling Dynamic updates…';
  if (browser.behavior === 'Curated') return 'Saving as Curated…';
  if (browser.smart && browser.sync) return 'Refreshing Dynamic collection…';
  return 'Saving changes…';
}

function delta(gains: number, losses: number) {
  return gains || losses ? `+${gains.toLocaleString()} / −${losses.toLocaleString()}` : 'No change';
}

export type Drill = {
  direction?: 'Arriving' | 'Leaving';
  audienceId?: string;
  outcome?: string;
};
export function Impact({
  audience,
  collection,
  drill,
  onDrill,
}: {
  audience: GameSelectionAudience;
  collection: boolean;
  drill: Drill;
  onDrill: (next: Drill) => void;
}) {
  const active = drill.audienceId === audience.id;
  const outcomes = audience.outcomes;
  const policy = audience.ratings;
  return (
    <section
      className={classes.impact}
      aria-label={`${audience.name} impact`}
    >
      <Group
        justify="space-between"
        gap="xs"
      >
        <Text
          fw={650}
          size="sm"
        >
          {collection ? audience.name : 'Audience impact'}
        </Text>
        {collection && (
          <Text
            size="xs"
            fw={600}
            c={audience.isShelf ? 'teal' : 'dimmed'}
          >
            {audience.isShelf
              ? !audience.shelfAdditions && !audience.shelfRemovals
                ? 'Draft shelf · No change'
                : `Draft shelf +${audience.shelfAdditions.toLocaleString()}${audience.shelfRemovals ? ` / −${audience.shelfRemovals.toLocaleString()}` : ''}`
              : 'No draft shelf'}
          </Text>
        )}
      </Group>
      {policy && (
        <Text
          size="xs"
          c="dimmed"
          mt={4}
        >
          {policy.maxMinimumAge == null
            ? 'No age limit'
            : `Allows ratings up to ${policy.maxMinimumAge}+`}{' '}
          ·{' '}
          {policy.unknownRatingPolicy === 'Allow'
            ? 'Unrated allowed'
            : policy.unknownRatingPolicy === 'Hide'
              ? 'Unrated hidden'
              : 'Unrated held for review'}
          {policy.allowRefusedClassification ? ' · Refused classifications allowed' : ''}
        </Text>
      )}
      {(!collection || audience.isSource) && (
        <Group
          gap="md"
          mt={4}
        >
          <Text
            size="xs"
            c={audience.draftLosses ? 'orange' : 'dimmed'}
          >
            Draft access · {delta(audience.draftGains, audience.draftLosses)}
          </Text>
          <Text
            size="xs"
            c="dimmed"
          >
            If published vs Live · {delta(audience.gainsVsLive, audience.lossesVsLive)}
          </Text>
        </Group>
      )}
      {collection && !audience.isSource && (
        <Text
          size="xs"
          c="dimmed"
          mt={4}
        >
          Shelf only · No change to draft access
        </Text>
      )}
      <div className={classes.outcomes}>
        {outcomes.map((o) => {
          const selected = active && drill.outcome === o.reason;
          return (
            <UnstyledButton
              key={o.reason}
              aria-pressed={selected}
              onClick={() =>
                onDrill(
                  selected
                    ? {}
                    : {
                        audienceId: audience.id,
                        outcome: o.reason,
                      },
                )
              }
            >
              <span data-kind={o.reason}>{o.count.toLocaleString()}</span>
              {![
                'OnShelf',
                'LeavingShelf',
                'UnchangedShelf',
                'OutsideDraft',
                'NewlyIncluded',
                'AlreadyIncluded',
              ].includes(o.reason) && 'Hidden · '}
              {labels[o.reason] ?? o.reason}
              <IconChevronRight size={13} />
            </UnstyledButton>
          );
        })}
      </div>
    </section>
  );
}

function Review({
  browser,
  close,
  editRules,
}: {
  browser: LibraryPicksState;
  close: () => void;
  editRules?: () => void;
}) {
  const { selection, collection, save, stale } = browser;
  const [drill, setDrill] = useState<Drill>({});
  const [pages, setPages] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const [reviewAttempt, setReviewAttempt] = useState(0);
  const preview = useQuery({
    queryKey: [
      'game-selection-review',
      selection,
      drill,
      cursor,
      reviewAttempt,
    ],
    enabled: !!selection && browser.sourceReady && !stale,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) => {
      if (!selection) throw new Error('Missing selection');
      return previewSelection(
        {
          selection,
          review: true,
          ...drill,
          cursor,
        },
        signal,
      );
    },
  });
  const data = preview.data;
  const key = data?.reviewKey;
  const [acceptedSource, setAcceptedSource] = useState<string>();
  const confirmSource = !!data?.source && hasDifferences(data.source);
  const activating = browser.behavior === 'Smart';
  const holding = browser.behavior === 'Curated';
  const automatic = activating || (browser.smart && !holding);
  const shelves = data?.audiences.filter((a) => a.isShelf) ?? [];
  const shelfIds = shelves.map((a) => a.id).join(',');
  const [skipPage, setSkipPage] = useState(0);
  const skipStart =
    Math.min(skipPage, Math.max(0, Math.ceil(browser.exceptions.length / 8) - 1)) * 8;
  const [approvedShelves, setApprovedShelves] = useState<string>();
  const confirmShelves = activating && shelves.length > 0;
  const { pending: saving, slow, buttonProps, submit } = useSelectionSave(save);
  const page = data?.items;
  const total =
    data?.audiences[0]?.outcomes.reduce((sum, o) => sum + o.count, 0) ??
    (browser.managing && !browser.updating
      ? browser.changes.length + browser.pins.length + browser.choices.size
      : (data?.addCount ?? 0) + (data?.removeCount ?? 0) + browser.pins.length);
  const rulesChanged = browser.following.length > 0 || browser.edits;
  const choices = new Set(browser.choices.values());
  const audience = data?.audiences.find((a) => a.id === drill.audienceId);
  const count =
    drill.direction === 'Arriving'
      ? (data?.addCount ?? 0)
      : drill.direction === 'Leaving'
        ? (data?.removeCount ?? 0)
        : (audience?.outcomes.find((o) => o.reason === drill.outcome)?.count ?? total);
  const filter = (next: Drill) => {
    if (saving) return;
    setPages([]);
    setDrill(next);
  };
  function undo(item: GameSelectionItem) {
    filter({});
    if (
      total === 1 &&
      !browser.sync &&
      !browser.stop &&
      !browser.following.length &&
      item.ruleAction !== 'Leaving'
    )
      close();
    browser.undo(item);
  }
  function retry() {
    filter({});
    save.reset();
    setAcceptedSource(undefined);
    setReviewAttempt((n) => n + 1);
  }
  return (
    <Stack gap="sm">
      {!browser.behavior && !browser.source && (
        <Group
          justify="space-between"
          gap="xs"
        >
          <Text
            size="lg"
            fw={650}
          >
            {summary(browser, data?.addCount, data?.removeCount)}
          </Text>
          {browser.exceptions.length > 0 && (
            <Text
              c="dimmed"
              size="sm"
            >
              {browser.exceptions.length.toLocaleString()} skipped
            </Text>
          )}
        </Group>
      )}
      {browser.source ? (
        data?.source && (
          <SourceReview
            browser={browser}
            source={data.source}
          />
        )
      ) : activating ? (
        <Alert
          color="teal"
          title="Update games automatically"
        >
          Matching games join after each successful refresh. Games that stop matching leave unless
          pinned. Skips stay out. Access still requires publication.
        </Alert>
      ) : holding ? (
        <Alert
          color="blue"
          title="Keep the current collection"
        >
          {browser.groups?.length === 0
            ? 'Your last rule will stop. Every current game becomes a handpick. Order, notes and skips stay intact.'
            : 'Automatic updates stop. Keep the current games, rules, pins and skips. Future changes wait for your approval.'}
        </Alert>
      ) : (
        <Text
          size="sm"
          c="dimmed"
        >
          {collection
            ? browser.updating
              ? 'Surviving games keep their order. Arrivals append by title. Games and shelves change when each library publishes.'
              : 'New games append in title order. Games and shelves change when each library publishes.'
            : browser.creating
              ? 'These picks will stay in this library. To create a collection, keep browsing and choose Keep updated on a filter.'
              : 'Audience limits still apply. Live access stays the same until you publish.'}
        </Text>
      )}
      {rulesChanged && !browser.source && (
        <div className={classes.ruleReview}>
          <Group gap={6}>
            <IconRefresh size={16} />
            <Text
              size="sm"
              fw={650}
            >
              {browser.behavior
                ? holding
                  ? browser.groups?.length === 0
                    ? 'Keep current games'
                    : 'Rules kept for review'
                  : 'Rules to follow'
                : browser.stop
                  ? `Stop following ${ruleLabel(browser.stop)}`
                  : browser.groups
                    ? 'New collection rules'
                    : browser.sync
                      ? browser.smart
                        ? 'Refresh from saved rules'
                        : 'Update from saved filters'
                      : browser.following.length
                        ? 'Keep updated'
                        : browser.choices.size
                          ? 'Individual choices'
                          : 'Rule exceptions'}
            </Text>
          </Group>
          {browser.behavior &&
            !browser.groups &&
            browser.rules.map((rule, index) => (
              <Text
                size="sm"
                key={rule.key}
              >
                {index ? 'or ' : ''}
                {ruleLabel(rule)}
              </Text>
            ))}
          {browser.groups && (
            <>
              {browser.groups.map((group, index) => (
                <Text
                  key={group.key ?? index}
                  size="sm"
                >
                  {index ? 'or ' : ''}
                  {[
                    group.systemKey?.toUpperCase(),
                    group.genre,
                    group.localFilesOnly && 'Local files',
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'Entire catalog'}
                  {data?.rulePreview &&
                    ` · ${data.rulePreview.groupCounts[index].toLocaleString()} ${data.rulePreview.groupCounts[index] === 1 ? 'match' : 'matches'}`}
                </Text>
              ))}
              {!browser.groups.length && !holding && (
                <Text size="sm">Stop following every rule. Handpicks and saved skips stay.</Text>
              )}
              {!!browser.groups.length && !activating && (
                <Text size="xs">
                  {automatic
                    ? 'Future matches update automatically.'
                    : 'Future changes wait for approval.'}
                </Text>
              )}
            </>
          )}
          {editRules && (
            <Group>
              <Button
                size="compact-xs"
                variant="subtle"
                disabled={saving}
                onClick={editRules}
              >
                {stale ? 'Check latest rules' : 'Edit conditions'}
              </Button>
            </Group>
          )}
          {data?.rulePreview && (
            <Text
              size="sm"
              fw={600}
            >
              {browser.behavior && !data.addCount && !data.removeCount ? (
                `${data.rulePreview.selected.toLocaleString()} ${data.rulePreview.selected === 1 ? 'game' : 'games'} · No change to membership`
              ) : (
                <>
                  {browser.page?.pickedCount.toLocaleString()} →{' '}
                  {data.rulePreview.selected.toLocaleString()}{' '}
                  {data.rulePreview.selected === 1 ? 'game' : 'games'} ·{' '}
                  {data.addCount.toLocaleString()} arriving · {data.removeCount.toLocaleString()}{' '}
                  leaving
                </>
              )}
              {holding &&
                !!data.rulePreview.keptAsHandpicks &&
                ` · ${data.rulePreview.keptAsHandpicks.toLocaleString()} converted to handpicks`}
            </Text>
          )}
          {choices.has('release') && (
            <Text size="xs">
              {collection
                ? 'Unpinned games stay if a rule matches. Other handpicks leave this collection.'
                : 'Removing a pick lets other sources decide whether the game stays.'}
            </Text>
          )}
          {choices.has('exclude') && (
            <Text size="xs">
              Excluding a game removes any handpick and blocks all sources in this library only.
            </Text>
          )}
          {choices.has('clearExclusion') && (
            <Text size="xs">
              Clearing an exclusion lets sources include the game again. Previous handpicks stay
              removed.
            </Text>
          )}
          {browser.following.map((c) => (
            <Text
              key={c.filter.matchKey}
              size="sm"
            >
              {c.label}
            </Text>
          ))}
          {browser.following.length > 0 && (
            <Text size="xs">
              {collection
                ? automatic
                  ? 'Future changes update the collection and its draft shelves automatically.'
                  : 'Review future additions and removals here before saving.'
                : 'Future matches join Draft automatically. Games that stop matching leave unless another source keeps them.'}
            </Text>
          )}
          {browser.stop && (
            <Text size="xs">
              Only games supplied by this filter alone will leave. Pin a game below to keep it.
            </Text>
          )}
          {!!data?.savedSkips && !browser.updating && (
            <Text size="xs">
              {data.savedSkips.toLocaleString()} skipped across ongoing filters. Restore anytime in{' '}
              {browser.managing ? 'Exceptions.' : 'Skipped.'}
            </Text>
          )}
          {!!browser.pins.length && (
            <Text size="xs">Pinned games stay even if they stop matching.</Text>
          )}
          {data && !browser.behavior && !total && (
            <Text size="xs">No current games will change.</Text>
          )}
        </div>
      )}
      {(browser.updating || browser.source) && browser.exceptions.length > 0 && (
        <details>
          <summary>{browser.exceptions.length.toLocaleString()} skipped in this review</summary>
          {browser.exceptions.slice(skipStart, skipStart + 8).map((game) => (
            <Group
              key={game.id}
              gap="xs"
              justify="space-between"
            >
              <Text size="xs">{game.name}</Text>
              <Button
                variant="subtle"
                size="compact-xs"
                disabled={saving || stale}
                onClick={() => {
                  filter({});
                  browser.restore(game.id);
                }}
              >
                Undo skip
              </Button>
            </Group>
          ))}
          {browser.exceptions.length > 8 && (
            <Group
              gap="xs"
              mt="xs"
            >
              <Button
                size="compact-xs"
                variant="subtle"
                disabled={!skipStart}
                onClick={() => setSkipPage(skipStart / 8 - 1)}
              >
                Previous skips
              </Button>
              <Text size="xs">
                {skipStart + 1}–{Math.min(browser.exceptions.length, skipStart + 8)} of{' '}
                {browser.exceptions.length}
              </Text>
              <Button
                size="compact-xs"
                variant="subtle"
                disabled={skipStart + 8 >= browser.exceptions.length}
                onClick={() => setSkipPage(skipStart / 8 + 1)}
              >
                Next skips
              </Button>
            </Group>
          )}
        </details>
      )}
      {preview.isFetching && (
        <Stack gap="xs">
          <Text
            size="sm"
            role="status"
          >
            Checking audience limits and availability…
          </Text>
          <Skeleton h={72} />
          <Skeleton h={118} />
        </Stack>
      )}
      {data && (
        <>
          {collection && data.rulePreview?.selected === 0 && data.removeCount > 0 && (
            <Alert color="orange">
              This will leave the collection empty. Pin any games you want to keep before saving.
            </Alert>
          )}
          {confirmSource && (
            <Checkbox
              label="Link the existing collection with these differences"
              checked={!!key && acceptedSource === key}
              disabled={saving}
              onChange={(e) =>
                setAcceptedSource(e.currentTarget.checked ? (key ?? undefined) : undefined)
              }
            />
          )}
          {confirmShelves && (
            <Checkbox
              label="Update draft shelves automatically"
              description={`${shelves.map((a) => a.name).join(', ')} will receive updates in Draft. Publish each library to change Live.`}
              checked={approvedShelves === shelfIds}
              disabled={saving}
              onChange={(e) => setApprovedShelves(e.currentTarget.checked ? shelfIds : undefined)}
            />
          )}
          {collection && !data.audiences.length && (
            <Text size="sm">No libraries currently use this collection.</Text>
          )}
          {data.audiences.map((a) => (
            <Impact
              key={a.id}
              audience={a}
              collection={collection}
              drill={drill}
              onDrill={filter}
            />
          ))}
          {collection && data.audiences.some((a) => a.isSource && a.draftLosses > 0) && (
            <Alert color="orange">
              {browser.managing || browser.updating ? 'These changes' : 'Adding these games'} would
              remove access in at least one draft. Check the affected libraries before saving.
            </Alert>
          )}
          {!!total && (
            <Group
              justify="space-between"
              gap={4}
            >
              <Text
                size="sm"
                fw={600}
              >
                {drill.outcome
                  ? `${audience?.name} · ${labels[drill.outcome] ?? drill.outcome}`
                  : data.rulePreview
                    ? 'Proposed changes'
                    : 'Selected games'}
              </Text>
              {drill.outcome && (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  onClick={() => filter({})}
                >
                  Show all
                </Button>
              )}
            </Group>
          )}
          {data.rulePreview && (data.addCount > 0 || data.removeCount > 0) && (
            <Group
              gap="xs"
              aria-label="Review game changes"
            >
              <Button
                size="compact-xs"
                variant={!drill.direction && !drill.outcome ? 'light' : 'subtle'}
                aria-pressed={!drill.direction && !drill.outcome}
                onClick={() => filter({})}
              >
                All changes
              </Button>
              {(
                [
                  'Arriving',
                  'Leaving',
                ] as const
              ).map((direction) => {
                const number = direction === 'Arriving' ? data.addCount : data.removeCount;
                return (
                  <Button
                    key={direction}
                    size="compact-xs"
                    disabled={!number}
                    aria-pressed={drill.direction === direction}
                    variant={drill.direction === direction ? 'light' : 'subtle'}
                    onClick={() =>
                      filter({
                        direction,
                      })
                    }
                  >
                    {direction} · {number.toLocaleString()}
                  </Button>
                );
              })}
            </Group>
          )}
          <ul
            className={classes.review}
            key={cursor ?? 'first'}
          >
            {page?.items.map((item) => (
              <li key={item.id}>
                <GameCover url={item.coverUrl} />
                <div>
                  <Text
                    size="sm"
                    fw={600}
                  >
                    {item.name}
                  </Text>
                  <Text
                    size="xs"
                    c="dimmed"
                  >
                    {item.system.compactLabel || item.system.name}
                    {collection &&
                      browser.updating &&
                      (item.ruleAction === 'Leaving'
                        ? ' · Leaving'
                        : item.matched
                          ? ' · Arriving'
                          : '')}
                    {item.ruleAction === 'SourceAndPick' && ' · Collection and local pick'}
                    {item.ruleAction === 'SourceAndRelease' && ' · Keep through collection'}
                    {item.reason ? ` · ${labels[item.reason] ?? item.reason}` : ''}
                  </Text>
                </div>
                {browser.updating &&
                collection &&
                (item.ruleAction === 'Leaving' || item.matched) ? (
                  <Button
                    variant="light"
                    size="compact-xs"
                    color={item.matched ? 'orange' : 'teal'}
                    disabled={
                      saving ||
                      stale ||
                      (item.matched ? browser.exceptions.length : browser.pins.length) >= pickLimit
                    }
                    aria-label={item.matched ? `Skip ${item.name}` : `Pin ${item.name}`}
                    onClick={() => undo(item)}
                  >
                    {item.matched ? 'Skip' : 'Pin to keep'}
                  </Button>
                ) : (
                  <>
                    <Badge
                      color={
                        item.removing ||
                        item.ruleAction?.startsWith('Exclude') ||
                        item.ruleAction === 'RemovePick'
                          ? 'orange'
                          : 'teal'
                      }
                      variant="light"
                    >
                      {browser.source && !item.ruleAction && !item.removing
                        ? 'Local pick'
                        : (choiceLabel[item.ruleAction ?? ''] ??
                          (item.ruleAction === 'Pin'
                            ? 'Pin'
                            : item.ruleAction === 'Restore'
                              ? 'Restore'
                              : item.ruleAction === 'Skip'
                                ? 'Skip'
                                : item.removing
                                  ? 'Remove'
                                  : item.ruleAction === 'Automatic'
                                    ? 'Follow'
                                    : 'Add'))}
                    </Badge>
                    {!(data.source?.collectionId && item.ruleAction === 'Source') && (
                      <Tooltip
                        label={
                          item.ruleAction === 'Leaving'
                            ? 'Keep as a pinned game'
                            : browser.skipsMatch(item)
                              ? item.ruleAction === 'Source'
                                ? 'Skip in the collection'
                                : item.ruleAction === 'SourceAndPick' && !data.source?.collectionId
                                  ? 'Skip in the collection and local picks'
                                  : 'Skip this game'
                              : item.ruleAction?.startsWith('SourceAnd')
                                ? 'Undo local change'
                                : 'Undo'
                        }
                      >
                        <ActionIcon
                          variant="subtle"
                          color="gray"
                          disabled={
                            saving ||
                            stale ||
                            (browser.skipsMatch(item) && browser.exceptions.length >= pickLimit) ||
                            (item.ruleAction === 'Leaving' && browser.pins.length >= pickLimit)
                          }
                          aria-label={
                            item.ruleAction === 'Leaving'
                              ? `Pin ${item.name}`
                              : `Undo change to ${item.name}`
                          }
                          onClick={() => undo(item)}
                        >
                          {item.ruleAction === 'Leaving' ? (
                            <IconPin size={16} />
                          ) : (
                            <IconRotateClockwise2 size={16} />
                          )}
                        </ActionIcon>
                      </Tooltip>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
          {page && (pages.length > 0 || page.nextCursor) && (
            <Group
              gap="xs"
              justify="flex-end"
            >
              <Text size="xs">
                {pages.length * 8 + 1}–{pages.length * 8 + page.items.length} of{' '}
                {count.toLocaleString()}
              </Text>
              <ActionIcon
                variant="default"
                aria-label="Previous review page"
                disabled={!pages.length || saving}
                onClick={() => setPages(pages.slice(0, -1))}
              >
                <IconChevronLeft size={16} />
              </ActionIcon>
              <ActionIcon
                variant="default"
                aria-label="Next review page"
                disabled={!page.nextCursor || saving}
                onClick={() =>
                  page.nextCursor &&
                  setPages([
                    ...pages,
                    page.nextCursor,
                  ])
                }
              >
                <IconChevronRight size={16} />
              </ActionIcon>
            </Group>
          )}
        </>
      )}
      {stale ? (
        <Alert color="orange">
          {browser.source && save.error
            ? 'The draft changed. Your collection may already be linked. Check saved sources before trying again.'
            : editRules
              ? 'The saved selection changed. Check the latest rules to review your edits again.'
              : 'The saved selection changed. Check your list before discarding these changes and reloading.'}
        </Alert>
      ) : (
        (preview.error || save.error) && (
          <Alert color="red">{preview.error?.message ?? save.error?.message}</Alert>
        )
      )}
      <Group
        className={classes.reviewActions}
        justify="space-between"
        gap="xs"
      >
        <Button
          variant="subtle"
          color="gray"
          onClick={close}
          disabled={saving}
        >
          {browser.behavior ? 'Cancel' : 'Keep browsing'}
        </Button>
        {slow && data && (
          <Text
            size="sm"
            role="status"
          >
            {saveProgress(browser, data)}
          </Text>
        )}
        {stale ? (
          <Button
            disabled={saving}
            onClick={browser.source && save.error ? browser.checkSources : browser.reset}
            color="orange"
          >
            {browser.source && save.error ? 'Check saved sources' : 'Discard and reload'}
          </Button>
        ) : preview.error || save.error ? (
          <Button
            disabled={saving}
            onClick={retry}
          >
            Review again
          </Button>
        ) : (
          <Button
            {...buttonProps}
            disabled={
              saving ||
              !key ||
              preview.isFetching ||
              !browser.sourceReady ||
              (!!browser.source && !data?.source) ||
              (confirmSource && acceptedSource !== key) ||
              (confirmShelves && approvedShelves !== shelfIds)
            }
            onClick={() => key && submit(key)}
          >
            {browser.source
              ? browser.reuse
                ? 'Link collection'
                : 'Create and link'
              : activating
                ? 'Enable Dynamic'
                : holding
                  ? 'Save as Curated'
                  : collection
                    ? rulesChanged
                      ? 'Save collection'
                      : 'Add to collection'
                    : 'Save to draft'}
          </Button>
        )}
      </Group>
    </Stack>
  );
}

export function ChangeTray({
  browser,
  libraryName,
  editRules,
}: {
  browser: LibraryPicksState;
  libraryName: string;
  editRules?: () => void;
}) {
  const [review, setReview] = useState(browser.managing && browser.updating);
  const [showExcept, setShowExcept] = useState(false);
  const { captures, exceptions, changes, page, stale, save } = browser;
  const [skipPage, setSkipPage] = useState(0);
  const start = Math.min(Math.max(0, Math.ceil(exceptions.length / 8) - 1), skipPage) * 8;
  const covers = browser.bulk ? browser.games.filter(browser.staged) : changes;
  const single =
    browser.collection &&
    !browser.managing &&
    !browser.bulk &&
    changes.length === 1 &&
    browser.selection?.add.length === 1
      ? changes[0]
      : undefined;
  const close = () => {
    if (save.isPending) return;
    if (browser.behavior) browser.reset();
    else setReview(false);
  };
  return (
    <>
      <div className={classes.tray}>
        <Group
          gap="sm"
          wrap="nowrap"
        >
          {covers.length > 0 && (
            <div className={classes.fan}>
              {covers.slice(-3).map((g) => (
                <GameCover
                  key={g.id}
                  url={g.coverUrl}
                />
              ))}
            </div>
          )}
          <div>
            <output>
              <Text
                component="span"
                size="sm"
                fw={650}
              >
                {summary(browser)}
              </Text>
            </output>
            <Text
              size="xs"
              c="dimmed"
              lineClamp={1}
              className={classes.trayHint}
            >
              {captures.length
                ? captures.map((c) => (c.filter.keepUpdated ? '↻ ' : '') + c.label).join(' + ')
                : libraryName}
            </Text>
            {exceptions.length > 0 && (
              <Button
                size="compact-xs"
                variant="transparent"
                p={0}
                onClick={() => setShowExcept(true)}
              >
                {exceptions.length.toLocaleString()} skipped
              </Button>
            )}
          </div>
        </Group>
        <Group
          gap={4}
          wrap="nowrap"
        >
          <Tooltip label="Clear selection">
            <ActionIcon
              aria-label="Clear selection"
              variant="subtle"
              color="gray"
              onClick={browser.reset}
              disabled={save.isPending}
            >
              <IconX size={16} />
            </ActionIcon>
          </Tooltip>
          {stale ? (
            <Button
              color="orange"
              onClick={browser.reset}
            >
              Discard and reload
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={
                !page ||
                !browser.sourceReady ||
                browser.checking ||
                !!browser.matchError ||
                (!browser.addCount &&
                  !browser.removeCount &&
                  !browser.choices.size &&
                  !browser.groups &&
                  !browser.behavior &&
                  !(browser.smart && browser.sync) &&
                  !browser.following.length &&
                  !browser.pins.length &&
                  !browser.stop &&
                  !browser.restoreSaved.length &&
                  !(browser.sync && exceptions.length))
              }
              onClick={() => setReview(true)}
            >
              {browser.source
                ? browser.reuse
                  ? 'Compare collection'
                  : 'Review collection'
                : 'Review changes'}
            </Button>
          )}
        </Group>
      </div>
      {single && browser.selection ? (
        review && (
          <AddTo
            game={{
              id: single.id,
              name: single.name,
              systemKey: single.system.compactLabel || single.system.name,
              coverUrl: single.coverUrl,
              releaseDate: single.releaseDate,
            }}
            preset={{
              id: browser.selection.targetId,
              target: 'Collection',
              name: libraryName,
              detail: '',
            }}
            onClose={close}
            onSaved={browser.completeSinglePick}
          />
        )
      ) : (
        <Modal
          opened={review}
          onClose={close}
          closeButtonProps={{
            disabled: save.isPending,
          }}
          title={`${browser.source ? 'Review collection' : browser.behavior ? `Switch to ${collectionBehaviorLabel(browser.behavior)}` : browser.managing ? 'Review changes' : 'Review picks'} · ${libraryName}`}
          size="lg"
          centered
        >
          {review && (
            <Review
              browser={browser}
              close={close}
              editRules={editRules}
            />
          )}
        </Modal>
      )}
      <Modal
        opened={showExcept}
        title="Skipped games"
        onClose={() => setShowExcept(false)}
        centered
      >
        <Stack gap="xs">
          <Text
            size="sm"
            c="dimmed"
          >
            {browser.following.length || browser.sync
              ? 'Skipped rule matches stay out of ongoing filters. You can restore them later.'
              : 'These games will be left out of this selection only.'}
          </Text>
          {exceptions.slice(start, start + 8).map((g) => (
            <Group
              key={g.id}
              justify="space-between"
              wrap="nowrap"
            >
              <Text size="sm">
                {g.name} · {g.system.compactLabel || g.system.name}
              </Text>
              <Button
                size="compact-sm"
                variant="light"
                disabled={stale}
                onClick={() => {
                  browser.restore(g.id);
                  if (exceptions.length === 1) setShowExcept(false);
                }}
              >
                Restore
              </Button>
            </Group>
          ))}
          {exceptions.length > 8 && (
            <Group justify="flex-end">
              <Button
                variant="default"
                disabled={!start}
                onClick={() => setSkipPage(start / 8 - 1)}
              >
                Previous
              </Button>
              <Button
                variant="default"
                disabled={start + 8 >= exceptions.length}
                onClick={() => setSkipPage(start / 8 + 1)}
              >
                Next
              </Button>
            </Group>
          )}
        </Stack>
      </Modal>
    </>
  );
}
