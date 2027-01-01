import {
  Alert,
  Anchor,
  Button,
  Drawer,
  Group,
  Modal,
  SegmentedControl,
  Skeleton,
  Stack,
  Text,
} from '@mantine/core';
import { IconCheck, IconChevronRight, IconListCheck } from '@tabler/icons-react';
import { Link } from 'react-router';
import { ArtworkFrame } from '../../components/ArtworkFrame';
import classes from './LibraryBrowser.module.css';
import type { LibraryBrowserState } from './useLibraryBrowser';
import type { LiveSelectionState } from './useLiveSelection';

export function LiveSelectionTools({
  browser,
  selection: s,
}: {
  browser: LibraryBrowserState;
  selection: LiveSelectionState;
}) {
  const { start, total, data } = browser;
  const ids = data?.titles.items.map((t) => t.id) ?? [];
  const allChecked = ids.every((id) => s.checked.has(id));
  const range = start
    ? `${start.toLocaleString()}–${(start + ids.length - 1).toLocaleString()}`
    : 'on this page';
  if (!ids.length && !s.error) return null;
  return (
    <Group
      gap={4}
      className={classes.pickTools}
    >
      {s.error ? (
        <Alert
          color="orange"
          py="xs"
          w="100%"
        >
          {s.error}{' '}
          <Anchor
            component="button"
            onClick={s.refresh}
          >
            Refresh games
          </Anchor>
        </Alert>
      ) : s.from?.name ? (
        <>
          <div className={classes.anchor}>
            <Text
              size="sm"
              truncate
              fw={600}
            >
              From {s.from.name}
            </Text>
            <Text
              size="xs"
              c="dimmed"
            >
              Check the last game in the range.
            </Text>
          </div>
          <Button
            size="compact-sm"
            variant="subtle"
            onClick={s.cancelRange}
          >
            Cancel range
          </Button>
        </>
      ) : (
        <>
          <Button
            size="xs"
            px="xs"
            variant="light"
            leftSection={allChecked ? <IconCheck size={14} /> : null}
            disabled={s.busy || allChecked}
            onClick={() => s.change('Include', ids)}
          >
            {allChecked ? 'Selected' : 'Select'}{' '}
            {ids.length === 1 && start ? `game ${start.toLocaleString()}` : `games ${range}`}
          </Button>
          {s.saving && (
            <Text
              size="xs"
              c="dimmed"
              role="status"
              className={classes.saving}
            >
              Updating selection…
            </Text>
          )}
          {total !== undefined &&
            total > 0 &&
            (total > ids.length || s.outside > 0 || !!s.basket?.excluded) && (
              <Button
                size="xs"
                px="xs"
                variant="subtle"
                disabled={s.busy}
                onClick={() => s.change('All')}
              >
                Select all {total.toLocaleString()} {total === 1 ? 'match' : 'matches'}
              </Button>
            )}
        </>
      )}
    </Group>
  );
}

export function LiveSelectionBar({ selection: s }: { selection: LiveSelectionState }) {
  const { basket: b, confirm, section, history, details } = s;
  const next = details.data?.games.nextCursor;
  const count = `${(b?.selected ?? 0).toLocaleString()} selected`;
  return (
    <>
      {b && s.occupied && (
        <div
          className={classes.basket}
          aria-busy={s.saving}
        >
          {s.local ? (
            <>
              {b.stale && (
                <Text
                  size="sm"
                  c="orange"
                  w="100%"
                >
                  Live changed · {b.unavailable.toLocaleString()} no longer available. Review these
                  games before making a new selection.
                </Text>
              )}
              <div
                className={classes.stackArt}
                aria-hidden="true"
              >
                {b.games.items.map(({ title }) =>
                  title.coverUrl ? (
                    <img
                      key={title.id}
                      alt=""
                      src={title.coverUrl}
                    />
                  ) : null,
                )}
              </div>
              <Button
                className={classes.review}
                variant="light"
                px="xs"
                size="sm"
                aria-label={`Review selection, ${count}`}
                disabled={!s.ready}
                onClick={() => s.open()}
                rightSection={<IconChevronRight size={15} />}
              >
                <span aria-live="polite">{count}</span>
                <span className={classes.reviewLabel}> · Review selection</span>
              </Button>
              {s.outside > 0 && (
                <Anchor
                  size="sm"
                  component="button"
                  onClick={() => s.open('Outside')}
                >
                  {s.outside.toLocaleString()} outside these filters
                </Anchor>
              )}
              {!!b.excluded && (
                <Anchor
                  component="button"
                  size="sm"
                  onClick={() => s.open('Excluded')}
                >
                  {b.excluded.toLocaleString()} excluded
                </Anchor>
              )}
              <Button
                variant="subtle"
                color="gray"
                size="compact-sm"
                ms="auto"
                onClick={() => s.change('Clear')}
                disabled={s.busy}
              >
                Clear selection
              </Button>
            </>
          ) : (
            <Text size="sm">
              {count} in{' '}
              <Anchor
                component={Link}
                to={`/libraries/${b.libraryId}`}
              >
                {b.libraryName}
              </Anchor>
              . Picking here starts a new selection.
            </Text>
          )}
        </div>
      )}
      <Drawer
        position="right"
        size="lg"
        opened={!!s.review && s.local}
        onClose={s.close}
        title={
          <Group gap="xs">
            <IconListCheck size={20} />
            Review selection
          </Group>
        }
      >
        {b && s.local && (
          <Stack gap="sm">
            <Text
              size="sm"
              c="dimmed"
            >
              {b.libraryName} · Live · Expires 30 minutes after your last edit
            </Text>
            {b.stale && (
              <Alert
                color="orange"
                title="Live has changed"
              >
                {b.unavailable.toLocaleString()} selected games are no longer available. Your
                original order is shown below. Start a new selection to use current matches.
              </Alert>
            )}
            <SegmentedControl
              size="xs"
              fullWidth
              value={section}
              onChange={(value) =>
                s.open(value === 'Outside' || value === 'Excluded' ? value : 'Selected')
              }
              data={[
                {
                  label: `Selected ${b.selected.toLocaleString()}`,
                  value: 'Selected',
                },
                {
                  label: `Excluded ${b.excluded.toLocaleString()}`,
                  value: 'Excluded',
                },
                {
                  label: `Outside ${b.outside.toLocaleString()}`,
                  value: 'Outside',
                },
              ]}
            />
            {s.outside > 0 && (
              <Group
                gap={4}
                justify="space-between"
              >
                <Text size="sm">{s.outside.toLocaleString()} outside these filters</Text>
                {!b.stale && s.remaining > 0 && (
                  <Button
                    size="compact-xs"
                    variant="light"
                    disabled={s.busy}
                    onClick={() => s.change('KeepMatching')}
                  >
                    {s.trim}
                  </Button>
                )}
              </Group>
            )}
            {details.isError || (s.reviewingChange && !s.saving) ? (
              <Alert color="orange">
                The selection may have changed.{' '}
                <Anchor
                  component="button"
                  onClick={s.retryReview}
                >
                  Reload selection
                </Anchor>
              </Alert>
            ) : !details.data ? (
              <Skeleton h={120} />
            ) : (
              <>
                {!details.data.games.items.length && (
                  <Text
                    size="sm"
                    c="dimmed"
                  >
                    {section === 'Excluded'
                      ? 'No games excluded.'
                      : section === 'Outside'
                        ? 'All selected games match these filters.'
                        : 'No games selected. Restore an excluded game to add it back.'}
                  </Text>
                )}
                <ol
                  className={classes.reviewList}
                  aria-label={`${section} games`}
                >
                  {details.data.games.items.map(({ position, title, outside }) => (
                    <li
                      key={title.id}
                      value={position}
                    >
                      <Text
                        c="dimmed"
                        size="xs"
                      >
                        {position.toLocaleString()}
                      </Text>
                      <div className={classes.thumb}>
                        <ArtworkFrame
                          loading="lazy"
                          artworkRole="Poster"
                          title={title.name}
                          fit="Contain"
                          src={title.coverUrl ?? undefined}
                        />
                      </div>
                      <div>
                        <Text
                          size="sm"
                          fw={600}
                        >
                          {title.name}
                        </Text>
                        <Text
                          size="xs"
                          c="dimmed"
                        >
                          {title.platformName}
                          {outside ? ' · Outside filters' : ''}
                        </Text>
                      </div>
                      {!b.stale && (
                        <Button
                          disabled={s.busy}
                          size="compact-xs"
                          variant="subtle"
                          aria-label={
                            (section === 'Excluded' ? 'Restore ' : 'Exclude ') + title.name
                          }
                          onClick={() =>
                            s.change(section === 'Excluded' ? 'Restore' : 'Exclude', [
                              title.id,
                            ])
                          }
                        >
                          {section === 'Excluded' ? 'Restore' : 'Exclude'}
                        </Button>
                      )}
                    </li>
                  ))}
                </ol>
                {(!!history.length || !!next) && (
                  <Group justify="space-between">
                    <Button
                      disabled={!history.length}
                      size="xs"
                      variant="default"
                      onClick={() => s.open(section, history.slice(0, -1))}
                    >
                      Previous games
                    </Button>
                    <Button
                      disabled={!next}
                      size="xs"
                      variant="default"
                      onClick={() =>
                        next &&
                        s.open(section, [
                          ...history,
                          next,
                        ])
                      }
                    >
                      Next games
                    </Button>
                  </Group>
                )}
              </>
            )}
          </Stack>
        )}
      </Drawer>
      <Modal
        opened={!!confirm}
        title={confirm?.title}
        onClose={() => s.setConfirm(undefined)}
        centered
      >
        <Stack>
          <Text size="sm">{confirm?.detail}</Text>
          <Group justify="end">
            <Button
              variant="default"
              data-autofocus
              onClick={() => s.setConfirm(undefined)}
            >
              Cancel
            </Button>
            <Button
              onClick={() => {
                s.setConfirm(undefined);
                confirm?.accept();
              }}
            >
              {confirm?.label}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
