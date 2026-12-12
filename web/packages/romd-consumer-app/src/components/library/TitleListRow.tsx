import { Badge, Box, Button, Group, Paper, Skeleton, Stack, Text } from '@mantine/core';
import type {
  ConsumerCollectionTitle,
  ConsumerTitleCard,
  RecentlyPlayedTitle,
} from '@romd/consumer-api-client';
import { IconDownload, IconPlayerPlay, IconStar } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useBrowserPlaybackAvailability } from '../../hooks/useBrowserPlaybackCapability';
import { formatCount, formatRating } from '../../utils/format';
import { TitleLink } from '../navigation/TitleLink';
import { ArtworkFallback } from './ArtworkFallback';
import { ArtworkImage } from './ArtworkImage';

type TitleRowData = ConsumerTitleCard | ConsumerCollectionTitle | RecentlyPlayedTitle;

interface TitleListRowProps {
  title: TitleRowData;
  matchedName?: string | null;
  playLaterAction?: ReactNode;
}

export function TitleListRow({ title, matchedName, playLaterAction }: TitleListRowProps) {
  const defaultReleaseId = title.defaultReleaseId ?? null;
  const playback = useBrowserPlaybackAvailability(title.system.key);
  const rating = formatRating(title.rating);
  const releaseCount = Number(title.releaseCount);

  return (
    <Paper
      component="li"
      p="sm"
      withBorder
      style={{
        background: 'var(--romd-panel-strong)',
      }}
    >
      <Group
        gap="md"
        wrap="nowrap"
        align="center"
      >
        <Box
          component={TitleLink}
          to={`/titles/${title.id}`}
          cardLinkRole="cover"
          // The name link carries the row; the cover stays a pointer target only.
          tabIndex={-1}
          aria-hidden
          style={{
            color: 'inherit',
            textDecoration: 'none',
            flex: '0 0 64px',
          }}
        >
          <ArtworkImage
            artwork={title.artwork}
            style={{
              width: 64,
            }}
            fallback={
              <ArtworkFallback
                name={title.name}
                fontSize={24}
              />
            }
          />
        </Box>

        <Stack
          gap={4}
          style={{
            minWidth: 0,
            flex: 1,
          }}
        >
          <Text
            component={TitleLink}
            to={`/titles/${title.id}`}
            data-controller-default
            data-controller-label={title.name}
            data-controller-select="View game"
            data-controller-system={title.system.compactLabel}
            fw={800}
            truncate
            style={{
              color: 'inherit',
              textDecoration: 'none',
            }}
          >
            {title.name}
          </Text>
          {matchedName && (
            <Text
              className="romd-metadata"
              c="dimmed"
              lineClamp={2}
              title={matchedName}
            >
              Matched as {matchedName}
            </Text>
          )}
          <Group
            gap="xs"
            wrap="wrap"
          >
            <Badge color="gray">{title.system.name}</Badge>
            {title.genre && <Badge color="gray">{title.genre}</Badge>}
            {rating && (
              <Badge
                color="bronze"
                leftSection={<IconStar size={12} />}
              >
                {rating}
              </Badge>
            )}
            <Badge color="gray">
              {formatCount(title.releaseCount)} {releaseCount === 1 ? 'Release' : 'Releases'}
            </Badge>
          </Group>
        </Stack>

        <Group
          gap="xs"
          wrap="nowrap"
        >
          {playLaterAction}
          <TitleAction
            titleId={title.id}
            releaseId={playback.available ? defaultReleaseId : null}
          />
        </Group>
      </Group>
    </Paper>
  );
}

interface TitleActionProps {
  titleId: string;
  releaseId: string | null;
}

function TitleAction({ titleId, releaseId }: TitleActionProps) {
  if (releaseId) {
    return (
      <Button
        component={TitleLink}
        to={`/titles/${titleId}/releases/${releaseId}/play`}
        color="mint"
        leftSection={<IconPlayerPlay size={16} />}
      >
        Play
      </Button>
    );
  }

  return (
    <Button
      component={TitleLink}
      to={`/titles/${titleId}`}
      cardLinkRole="details"
      variant="light"
      color="gray"
      leftSection={<IconDownload size={16} />}
    >
      Details
    </Button>
  );
}

/**
 * Reserves {@link TitleListRow}'s cover, title, badges and action columns so
 * results replace it in place, including on phones where the badges stack.
 */
export function TitleListSkeleton() {
  return (
    <Stack
      className="romd-loading-placeholder"
      gap="sm"
      aria-hidden
    >
      {[
        1,
        2,
        3,
        4,
        5,
        6,
      ].map((row) => (
        <Paper
          key={row}
          p="sm"
          withBorder
          style={{
            background: 'var(--romd-panel-strong)',
          }}
        >
          <Group
            gap="md"
            wrap="nowrap"
          >
            <Skeleton
              width={64}
              style={{
                flexShrink: 0,
                aspectRatio: 'var(--romd-poster-aspect)',
              }}
            />
            <Stack
              gap={4}
              flex={1}
              miw={0}
            >
              <Text
                component="div"
                className="romd-text-skeleton"
                fw={800}
              >
                <Skeleton
                  width="14rem"
                  maw="100%"
                  height="0.75em"
                  radius="sm"
                />
              </Text>
              <Group
                gap="xs"
                wrap="wrap"
              >
                {[
                  '9rem',
                  '4.5rem',
                  '3.5rem',
                  '5rem',
                ].map((width) => (
                  <Skeleton
                    key={width}
                    width={width}
                    maw="100%"
                    height={20}
                    radius="xl"
                  />
                ))}
              </Group>
            </Stack>
            <Group
              gap="xs"
              wrap="nowrap"
            >
              <Box w={44} />
              <Skeleton
                width={86}
                height={36}
              />
            </Group>
          </Group>
        </Paper>
      ))}
    </Stack>
  );
}
