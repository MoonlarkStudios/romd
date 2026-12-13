import { ActionIcon, Anchor, Box, Group, Skeleton, Stack, Text, Title } from '@mantine/core';
import type {
  ConsumerCollectionTitle,
  ConsumerTitleCard,
  RecentlyPlayedTitle,
} from '@romd/consumer-api-client';
import { TextSkeleton } from '@romd/consumer-ui';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { TitleCardContext } from '../navigation/TitleCardContext';
import { ArtworkImage } from './ArtworkImage';
import { PosterCard } from './PosterCard';

type RailTitle = ConsumerTitleCard | ConsumerCollectionTitle | RecentlyPlayedTitle;

/** Wait for browsing to settle before requesting a full-width image. */
function RailBackdrop({ title }: { title?: RailTitle }) {
  const [visible, setVisible] = useState<string>();
  const role = title?.artwork?.some((item) => item.role === 'Backdrop' && item.url)
    ? 'Backdrop'
    : title?.artwork?.some((item) => item.role === 'Hero' && item.url)
      ? 'Hero'
      : null;
  const id = role ? title?.id : undefined;
  useEffect(() => {
    if (!id) {
      setVisible(undefined);
      return;
    }
    const timer = setTimeout(() => setVisible(id), 350);
    return () => clearTimeout(timer);
  }, [
    id,
  ]);
  if (!role || !id || visible !== id) return null;
  return (
    <div
      className="romd-rail-backdrop"
      aria-hidden
    >
      <ArtworkImage
        artwork={title?.artwork}
        artworkRole={role}
        style={{
          height: '100%',
          aspectRatio: 'auto',
        }}
        fallback={null}
      />
    </div>
  );
}

interface TitleRailProps<T extends RailTitle> {
  title: string;
  subtitle?: string | null;
  action?: ReactNode;
  seeAllTo?: string;
  collectionId?: string;
  seeAllLabel?: string;
  titles: T[];
  renderCard?: (title: T, position: string) => ReactNode;
}

export function TitleRail<T extends RailTitle>({
  title,
  subtitle,
  action,
  seeAllTo,
  collectionId,
  seeAllLabel,
  titles,
  renderCard,
}: TitleRailProps<T>) {
  const railRef = useRef<HTMLUListElement | null>(null);

  const railId = useId();
  const [preview, setPreview] = useState<string>();
  function previewCover(target: EventTarget | null) {
    setPreview(
      target instanceof Element
        ? target.closest<HTMLElement>('[data-title-card-link]')?.dataset.titleCardLink
        : undefined,
    );
  }
  const [edges, setEdges] = useState({
    left: false,
    right: false,
  });

  const titleCount = titles.length;
  useEffect(() => {
    if (titleCount === 0) return;
    const element = railRef.current;
    if (!element) return;
    const update = () => {
      const left = element.scrollLeft > 1;
      const right = element.scrollWidth - element.clientWidth - element.scrollLeft > 1;
      setEdges((previous) =>
        previous.left === left && previous.right === right
          ? previous
          : {
              left,
              right,
            },
      );
    };
    update();
    element.addEventListener('scroll', update, {
      passive: true,
    });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', update);
    };
  }, [
    titleCount,
  ]);

  if (titleCount === 0) {
    return null;
  }

  const scroll = (direction: 1 | -1) => {
    const element = railRef.current;
    if (!element) {
      return;
    }

    // Different releases can have portrait, square, or landscape boxes on the same shelf.
    const offsets = Array.from(element.children, (child) => (child as HTMLElement).offsetLeft);
    const starts = offsets.map((left) => left - offsets[0]);
    const { scrollLeft, clientWidth, scrollWidth } = element;
    const destination =
      direction > 0
        ? (starts.filter((x) => x > scrollLeft + 1 && x <= scrollLeft + clientWidth).at(-1) ??
          starts.find((x) => x > scrollLeft + 1) ??
          scrollWidth)
        : (starts.find((x) => x < scrollLeft - 1 && x >= scrollLeft - clientWidth) ??
          starts.filter((x) => x < scrollLeft - 1).at(-1) ??
          0);
    element.scrollTo({
      left: Math.max(0, Math.min(destination, scrollWidth - clientWidth)),
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    });
  };

  return (
    <Stack
      gap="xs"
      data-controller-shelf={title}
      className="romd-art-shelf"
    >
      {!renderCard && (
        <RailBackdrop title={preview ? titles.find((game) => game.id === preview) : undefined} />
      )}
      <Group
        align="baseline"
        gap="sm"
        wrap="nowrap"
      >
        <Title
          order={2}
          className="romd-section-heading"
        >
          {seeAllTo && !seeAllLabel ? (
            <Anchor
              component={Link}
              to={seeAllTo}
              className="romd-shelf-heading-link"
              data-controller-more={seeAllTo.startsWith('/collections/') ? 'Collection' : 'See all'}
            >
              {title}
              <IconChevronRight
                size={16}
                aria-hidden
              />
            </Anchor>
          ) : (
            title
          )}
        </Title>
        {seeAllLabel && seeAllTo && (
          <Anchor
            component={Link}
            to={seeAllTo}
            aria-label={`${seeAllLabel} in ${title}`}
            data-controller-more
          >
            {seeAllLabel}
          </Anchor>
        )}
        {action}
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

      <Box className="romd-rail-wrap">
        <RailArrow
          side="left"
          disabled={!edges.left}
          controls={railId}
          onClick={() => scroll(-1)}
        />
        <Box
          component="ul"
          id={railId}
          data-left={edges.left || undefined}
          data-right={edges.right || undefined}
          ref={railRef}
          onFocus={(event) => previewCover(event.target)}
          onBlur={() => setPreview(undefined)}
          onPointerOver={(event) => {
            if (event.pointerType === 'mouse') previewCover(event.target);
          }}
          onPointerLeave={() => setPreview(undefined)}
          data-navigation-rail={seeAllTo ?? title}
          className="romd-rail romd-plain-list"
        >
          {titles.map((railTitle, index) => (
            <TitleCardContext
              key={railTitle.id}
              value={railTitle}
            >
              {renderCard ? (
                renderCard(railTitle, `${index + 1} / ${titleCount}`)
              ) : (
                <PosterCard
                  title={railTitle}
                  collectionId={collectionId}
                  position={`${index + 1} / ${titleCount}`}
                  caption="reveal"
                />
              )}
            </TitleCardContext>
          ))}
        </Box>
        <RailArrow
          side="right"
          disabled={!edges.right}
          controls={railId}
          onClick={() => scroll(1)}
        />
      </Box>
    </Stack>
  );
}

interface RailArrowProps {
  side: 'left' | 'right';
  disabled: boolean;
  controls: string;
  onClick: () => void;
}

function RailArrow({ side, onClick, disabled, controls }: RailArrowProps) {
  return (
    <Box
      className="romd-rail-arrow"
      data-controller-skip
      data-disabled={disabled || undefined}
      style={{
        position: 'absolute',
        top: 0,
        bottom: 28,
        [side]: 0,
        zIndex: 5,
        display: 'flex',
        alignItems: 'center',
        paddingInline: 4,
      }}
    >
      <ActionIcon
        disabled={disabled}
        aria-controls={controls}
        variant="subtle"
        color="gray"
        radius="xl"
        size="lg"
        aria-label={side === 'left' ? 'Scroll left' : 'Scroll right'}
        onClick={onClick}
      >
        {side === 'left' ? <IconChevronLeft size={18} /> : <IconChevronRight size={18} />}
      </ActionIcon>
    </Box>
  );
}

const RAIL_PLACEHOLDERS = [
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
];

/** A rail's heading and poster row while its titles load. It clips instead of scrolling, so it takes no focus. */
export function TitleRailSkeleton() {
  return (
    <Stack
      gap="xs"
      className="romd-loading-placeholder"
      aria-hidden
    >
      <TextSkeleton
        typeRole="romd-section-heading"
        width="11rem"
      />
      <Box className="romd-rail-wrap">
        <Box
          className="romd-rail"
          style={{
            overflow: 'hidden',
          }}
        >
          {RAIL_PLACEHOLDERS.map((placeholder) => (
            <Skeleton
              key={placeholder}
              radius="lg"
              style={{
                aspectRatio: 'var(--romd-poster-aspect)',
              }}
            />
          ))}
        </Box>
      </Box>
    </Stack>
  );
}
