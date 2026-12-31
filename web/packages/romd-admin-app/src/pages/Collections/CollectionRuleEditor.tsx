import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Modal,
  Select,
  Stack,
  Text,
  UnstyledButton,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type { CollectionRuleGroup, SavedGameRule } from '@romd/admin-api-client';
import { IconChevronDown, IconChevronUp, IconFilter, IconPlus } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useDraft } from '../../components/Administration/DraftGuard';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useManagedSystems } from '../../hooks/api/useManagedSystems';
import { GENRES } from '../Catalog/CatalogFilters';
import { GameSystemFilter } from '../Catalog/GameBrowserControls';
import { ruleLabel } from '../Libraries/SelectionRules';
import { type LibraryPicksState, previewSelection } from '../Libraries/useLibraryPicks';
import classes from './CollectionRuleEditor.module.css';

type Row = {
  group: CollectionRuleGroup;
  removed?: boolean;
  entire: boolean;
};
const blank: CollectionRuleGroup = {
  key: null,
  systemKey: null,
  genre: null,
  localFilesOnly: false,
};
const unrestricted = (g: CollectionRuleGroup) => !g.systemKey && !g.genre && !g.localFilesOnly;
const conditions = (r: SavedGameRule): CollectionRuleGroup => ({
  key: r.key,
  systemKey: r.system?.key ?? null,
  genre: r.genre,
  localFilesOnly: r.localFilesOnly,
});
const signature = (g: CollectionRuleGroup) =>
  JSON.stringify([
    g.systemKey,
    g.genre,
    g.localFilesOnly,
  ]);
const savedRow = (group: CollectionRuleGroup): Row => ({
  group,
  entire: unrestricted(group),
});

function initialRows(saved: SavedGameRule[], proposed?: CollectionRuleGroup[]): Row[] {
  const rows = saved.map((rule) => {
    const edited = proposed?.find((g) => g.key === rule.key);
    return {
      ...savedRow(edited ?? conditions(rule)),
      removed: !!proposed && !edited,
    };
  });
  return [
    ...rows,
    ...(proposed ?? []).filter((g) => !g.key).map(savedRow),
  ];
}

export function CollectionRuleEditor({
  targetId,
  browser,
  focusKey,
  onClose,
  onReview,
}: {
  targetId: string;
  browser: LibraryPicksState;
  focusKey?: string;
  onClose: () => void;
  onReview: (groups: CollectionRuleGroup[], skipped: string[], activate: boolean) => void;
}) {
  const { page, rules } = browser;
  const systems = useManagedSystems();
  const [base, setBase] = useState(browser.originalRules ?? rules);
  const [rows, setRows] = useState<Row[]>(() =>
    base.length || browser.groups
      ? initialRows(base, browser.groups)
      : [
          {
            group: blank,
            entire: false,
          },
        ],
  );
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      base.findIndex((r) => r.key === focusKey),
    ),
  );
  const [history, setHistory] = useState<Row[][]>([]);
  const [revision, setRevision] = useState(browser.selection?.revision ?? page?.revision);
  const [rebased, setRebased] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [activate, setActivate] = useState(browser.behavior === 'Smart');
  const dirty = history.length > 0 || rebased || activate !== (browser.behavior === 'Smart');
  useDraft(dirty, 'Your rule changes have not been reviewed. Stay here to finish or discard them.');
  function change(next: Row[]) {
    setHistory((h) => [
      ...h.slice(-49),
      rows,
    ]);
    setRows(next);
  }
  function set(index: number, patch: Partial<Row>) {
    change(
      rows.map((r, i) =>
        i === index
          ? {
              ...r,
              ...patch,
            }
          : r,
      ),
    );
  }
  function update(index: number, patch: Partial<CollectionRuleGroup>) {
    set(index, {
      group: {
        ...rows[index].group,
        ...patch,
      },
      entire: false,
    });
  }
  function add() {
    setActive(rows.length);
    change([
      ...rows,
      {
        group: blank,
        entire: false,
      },
    ]);
  }
  const proposed = useMemo(
    () => rows.filter((r) => !r.removed).map((r) => r.group),
    [
      rows,
    ],
  );
  const freeze = browser.smart && !proposed.length;
  const enableSmart = activate && !browser.smart && proposed.length > 0;
  const behavior = freeze ? 'Curated' : enableSmart ? 'Smart' : undefined;
  const changed = enableSmart || JSON.stringify(proposed) !== JSON.stringify(rules.map(conditions));
  const duplicate = new Set(proposed.map(signature)).size !== proposed.length;
  const incomplete = rows.some((r) => !r.removed && unrestricted(r.group) && !r.entire);
  const [settled] = useDebouncedValue(proposed, 220);
  const stale = revision !== page?.revision;
  const enabled =
    !!revision &&
    !duplicate &&
    !incomplete &&
    !stale &&
    settled === proposed &&
    proposed.length <= 32;
  const stagedSkips = browser.exceptions.map((game) => game.id);
  const pins = rebased || freeze ? [] : browser.pins;
  const check = useQuery({
    queryKey: [
      'collection-rule-preview',
      behavior,
      targetId,
      revision,
      settled,
      stagedSkips,
      pins,
    ],
    enabled,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const selection = {
        target: 'Collection' as const,
        targetId,
        revision: revision ?? '',
        filters: [],
        add: [],
        remove: [],
        except: [],
        rules: {
          skip: [],
          restore: [],
          pin: pins,
          replaceGroups: settled,
          behavior,
        },
      };
      // Recheck staged arrival exceptions against the new union in bounded
      // batches. Previously saved skips stay on the collection independently.
      const read = (start: number) =>
        previewSelection(
          {
            selection,
            review: false,
            visibleIds: stagedSkips.slice(start, start + 100),
          },
          signal,
        );
      const first = await read(0);
      if (!first.rulePreview) throw new Error('The rule preview is unavailable.');
      const kept = [
        ...first.visibleMatches,
      ];
      for (let start = 100; start < stagedSkips.length; start += 100)
        kept.push(...(await read(start)).visibleMatches);
      const stats = first.rulePreview;
      return {
        ...stats,
        kept,
        arriving: stats.arriving - kept.length,
        selected: stats.selected - kept.length,
        skipped: stats.skipped + kept.length,
      };
    },
  });
  const preview = enabled && !check.isFetching ? check.data : undefined;
  const conflict = stale || (check.error && 'status' in check.error && check.error.status === 409);
  async function reconcile() {
    const latest = await browser.reload();
    if (!latest.data || latest.isError) return;
    const saved = latest.data.rules;
    // Keep new remote groups. Reapply only explicit local changes, then
    // require a second look before reviewing a different saved revision.
    const next = saved.map((rule) => {
      const prior = base.find((r) => r.key === rule.key);
      const edited = rows.find((r) => r.group.key === rule.key);
      if (
        !prior ||
        !edited ||
        (!edited.removed && signature(edited.group) === signature(conditions(prior)))
      )
        return savedRow(conditions(rule));
      return edited;
    });
    for (const row of rows) {
      if (row.removed || saved.some((r) => r.key === row.group.key)) continue;
      const prior = base.find((r) => r.key === row.group.key);
      if (!prior || signature(conditions(prior)) !== signature(row.group))
        next.push({
          ...row,
          group: {
            ...row.group,
            key: null,
          },
        });
    }
    setBase(saved);
    setHistory([]);
    setRows(next);
    setRevision(latest.data.revision);
    setActive(0);
    setRebased(true);
    setConfirmed(false);
  }
  const close = () => (dirty ? setDiscard(true) : onClose());
  const count = page?.pickedCount ?? 0;
  const savedSkips = page?.skippedCount ?? 0;
  return (
    <Modal
      opened
      title={base.length ? 'Edit collection rules' : 'Add a collection rule'}
      size="lg"
      classNames={{
        content: classes.modal,
      }}
      centered
      onClose={close}
    >
      <Stack gap="sm">
        <Group gap="xs">
          <Badge
            variant="light"
            color="teal"
          >
            {browser.smart ? 'Dynamic' : 'Curated'}
          </Badge>
          <Text
            fw={600}
            size="sm"
          >
            {page?.name}
          </Text>
        </Group>
        <Text
          c="dimmed"
          size="sm"
        >
          Match all conditions within a rule. Games matching any rule count once.
          {!freeze &&
            !!(page?.pendingAddCount || page?.pendingRemoveCount) &&
            ' This preview includes pending updates.'}
        </Text>
        {rebased && (
          <Alert
            color="orange"
            title="Check the latest rules"
          >
            <Text size="sm">
              Your edits are shown against the latest selection. A changed rule removed by another
              editor becomes a new rule here.
            </Text>
            <Text
              size="sm"
              mt="xs"
            >
              Saved now · {rules.map(ruleLabel).join(' / ') || 'No rules'}
            </Text>
            <Checkbox
              mt="sm"
              label="I’ve checked the saved rules"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.currentTarget.checked)}
            />
          </Alert>
        )}
        <div className={classes.groups}>
          {rows.map(({ group, entire, removed }, index) => {
            const system = systems.data?.find((s) => s.key === group.systemKey);
            const savedSystem = base.find((r) => r.system?.key === group.systemKey)?.system;
            const name =
              [
                savedSystem?.compactLabel ||
                  system?.shortName?.toUpperCase() ||
                  system?.name ||
                  group.systemKey?.toUpperCase(),
                group.genre,
                group.localFilesOnly && 'Local files',
              ]
                .filter(Boolean)
                .join(' · ') || (entire ? 'Entire catalog' : 'Choose conditions');
            const number = proposed.indexOf(group);
            const matches = preview?.groupCounts[number];
            const open = active === index && !removed;
            return (
              <div key={group.key ?? index}>
                {index > 0 && (
                  <Text
                    className={classes.or}
                    size="xs"
                    c="dimmed"
                    fw={600}
                  >
                    OR
                  </Text>
                )}
                <div
                  className={classes.card}
                  data-open={open || undefined}
                >
                  <Group
                    gap="xs"
                    wrap="nowrap"
                  >
                    <UnstyledButton
                      className={classes.summary}
                      aria-label={`Rule ${index + 1} · ${name}`}
                      aria-expanded={open}
                      disabled={removed}
                      onClick={() => setActive(open ? -1 : index)}
                    >
                      <IconFilter size={16} />
                      <Text
                        size="sm"
                        fw={600}
                        td={removed ? 'line-through' : undefined}
                      >
                        {name}
                      </Text>
                      {matches != null && !removed && (
                        <Text
                          size="xs"
                          c="dimmed"
                        >
                          {matches.toLocaleString()} {matches === 1 ? 'match' : 'matches'}
                        </Text>
                      )}
                      {!removed &&
                        (open ? <IconChevronUp size={15} /> : <IconChevronDown size={15} />)}
                    </UnstyledButton>
                    {removed && (
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        onClick={() => {
                          set(index, {
                            removed: false,
                          });
                          setActive(index);
                        }}
                      >
                        Restore rule
                      </Button>
                    )}
                  </Group>
                  {open && (
                    <Stack
                      gap="sm"
                      mt="sm"
                    >
                      <div className={classes.fields}>
                        <GameSystemFilter
                          choices={
                            systems.data?.filter((s) => s.enabled || s.key === group.systemKey) ??
                            []
                          }
                          value={group.systemKey ?? undefined}
                          loading={systems.isLoading}
                          failed={systems.isError}
                          onChange={(systemKey) =>
                            update(index, {
                              systemKey,
                            })
                          }
                        />
                        <Select
                          label="Genre"
                          data={
                            group.genre && !GENRES.includes(group.genre)
                              ? [
                                  group.genre,
                                  ...GENRES,
                                ]
                              : GENRES
                          }
                          value={group.genre}
                          onChange={(genre) =>
                            update(index, {
                              genre,
                            })
                          }
                          placeholder="All genres"
                          searchable
                          clearable
                        />
                      </div>
                      <Group
                        justify="space-between"
                        gap="xs"
                      >
                        <Checkbox
                          label="Local files only"
                          checked={group.localFilesOnly}
                          onChange={(e) =>
                            update(index, {
                              localFilesOnly: e.currentTarget.checked,
                            })
                          }
                        />
                        <Button
                          variant="subtle"
                          color="red"
                          size="compact-sm"
                          onClick={() => {
                            if (group.key)
                              set(index, {
                                removed: true,
                              });
                            else change(rows.filter((_, i) => i !== index));
                            setActive(-1);
                          }}
                        >
                          {group.key ? 'Stop following' : 'Remove rule'}
                        </Button>
                      </Group>
                      {unrestricted(group) && (
                        <Checkbox
                          label="Match the entire catalog"
                          checked={entire}
                          onChange={(e) =>
                            set(index, {
                              entire: e.currentTarget.checked,
                            })
                          }
                        />
                      )}
                    </Stack>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <Group
          justify="space-between"
          gap="xs"
        >
          <Button
            {...workspaceActionProps}
            variant="light"
            leftSection={<IconPlus size={15} />}
            onClick={add}
            disabled={proposed.length >= 32 || incomplete}
          >
            {proposed.length ? 'Add another rule' : 'Add rule'}
          </Button>
          {history.length > 0 && (
            <Button
              size="sm"
              color="gray"
              variant="subtle"
              onClick={() => {
                setRows(history[history.length - 1]);
                setHistory(history.slice(0, -1));
              }}
            >
              Undo
            </Button>
          )}
        </Group>
        {duplicate && (
          <Alert color="orange">Two rules have the same conditions. Change or remove one.</Alert>
        )}
        {proposed.length > 32 && <Alert color="orange">Keep up to 32 rules.</Alert>}
        {!browser.smart && proposed.length > 0 && (
          <Checkbox
            label="Make this a Dynamic collection"
            checked={activate}
            description={
              activate
                ? 'Follow changes automatically after the review. Pins and skips stay in effect.'
                : 'Leave off to review each update before it changes the collection.'
            }
            onChange={(e) => setActivate(e.currentTarget.checked)}
          />
        )}
        {!proposed.length && (
          <Alert color="orange">
            {freeze
              ? 'Dynamic collections need a rule. Switch to Curated and keep every current game as a handpick, in the same order. Your saved skips stay.'
              : 'No rules will remain. Handpicks and saved exceptions stay. Pin any departing games you want to keep in review.'}
          </Alert>
        )}
        {conflict ? (
          <Alert color="orange">
            This collection changed while you were editing.{' '}
            <Button
              size="compact-sm"
              variant="light"
              onClick={reconcile}
              loading={browser.busy}
            >
              Check latest rules
            </Button>
          </Alert>
        ) : (
          enabled &&
          check.error && (
            <Alert color="red">
              {check.error.message}{' '}
              <Button
                size="compact-sm"
                onClick={() => void check.refetch()}
              >
                Retry
              </Button>
            </Alert>
          )
        )}
        <div className={classes.footer}>
          <div
            aria-live="polite"
            className={classes.impact}
          >
            {preview ? (
              <>
                <Group
                  gap="xs"
                  justify="space-between"
                >
                  <Text
                    fw={650}
                    size="sm"
                  >
                    {count.toLocaleString()} → {preview.selected.toLocaleString()}{' '}
                    {preview.selected === 1 ? 'game' : 'games'}
                  </Text>
                  <Group gap="xs">
                    <Badge
                      variant="light"
                      color="teal"
                    >
                      {preview.arriving.toLocaleString()} arriving
                    </Badge>
                    <Badge
                      variant="light"
                      color={preview.leaving ? 'orange' : 'gray'}
                    >
                      {preview.leaving.toLocaleString()} leaving
                    </Badge>
                  </Group>
                </Group>
                <Text
                  size="xs"
                  c="dimmed"
                  mt={4}
                >
                  {!proposed.length ? (
                    <>
                      {savedSkips.toLocaleString()} saved {savedSkips === 1 ? 'skip' : 'skips'} kept
                    </>
                  ) : (
                    <>
                      {preview.uniqueMatches.toLocaleString()} unique{' '}
                      {preview.uniqueMatches === 1 ? 'match' : 'matches'} ·{' '}
                      {preview.overlap > 0 &&
                        `${preview.overlap.toLocaleString()} ${preview.overlap === 1 ? 'overlap' : 'overlaps'} · `}
                      {preview.skipped.toLocaleString()} skipped
                    </>
                  )}
                </Text>
              </>
            ) : (
              <Text size="sm">
                {incomplete
                  ? 'Choose a condition or explicitly match the entire catalog.'
                  : duplicate || conflict || check.error
                    ? 'Check the conditions above.'
                    : 'Checking all games…'}
              </Text>
            )}
          </div>
          {preview && preview.kept.length < stagedSkips.length && (
            <Text size="xs">Only skips that still match will carry into review.</Text>
          )}
          {rebased && browser.pins.length > 0 && (
            <Text size="xs">Check your unsaved pins again in the new review.</Text>
          )}
          {discard ? (
            <Group
              justify="space-between"
              gap="xs"
            >
              <Button
                variant="subtle"
                color="gray"
                onClick={() => setDiscard(false)}
              >
                Keep editing
              </Button>
              <Button
                color="red"
                onClick={onClose}
              >
                Discard edits
              </Button>
            </Group>
          ) : (
            <Group
              justify="space-between"
              gap="xs"
            >
              <Button
                variant="subtle"
                color="gray"
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button
                {...workspaceActionProps}
                disabled={
                  !changed || !preview || !!conflict || browser.busy || (rebased && !confirmed)
                }
                onClick={() => preview && onReview(proposed, preview.kept, enableSmart)}
              >
                Review changes
              </Button>
            </Group>
          )}
        </div>
      </Stack>
    </Modal>
  );
}
