import { Badge, Box, Button, Group, Paper, Stack, Text } from '@mantine/core';
import type {
  ConsumerCollectionTitle,
  ConsumerTitleCard,
  RecentlyPlayedTitle,
} from '@romd/consumer-api-client';
import { IconDownload, IconPlayerPlay, IconStar } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useBrowserPlaybackAvailability } from '../../hooks/useBrowserPlaybackCapability';
import { formatCount, formatRating } from '../../utils/format';
import { useTitleCardArtwork } from '../navigation/TitleCardTransition';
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
  const cardArtwork = useTitleCardArtwork();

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
            {...cardArtwork}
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
