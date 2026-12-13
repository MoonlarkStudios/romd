import { Carousel } from '@mantine/carousel';
import { Box, Button, UnstyledButton, VisuallyHidden } from '@mantine/core';
import { useReducedMotion } from '@mantine/hooks';
import type { ConsumerCollection, ConsumerTitleCard } from '@romd/consumer-api-client';
import { GameSpotlight, GameSpotlightSkeleton } from '@romd/consumer-ui';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import type { EmblaCarouselType } from 'embla-carousel';
import { useState } from 'react';
import { Link, useOutletContext } from 'react-router';
import { titleLogoWidth } from '../../utils/artwork';
import {
  type FeaturedGameSelection,
  FeaturedGameTransition,
} from '../navigation/FeaturedGameTransition';
import { TitleLink } from '../navigation/TitleLink';
import { ArtworkFallback } from './ArtworkFallback';
import { ArtworkImage } from './ArtworkImage';
import { SpotlightMetadata } from './SpotlightMetadata';

type SpotlightTitle = ConsumerTitleCard & {
  collection?: ConsumerCollection;
};
function pickControl(side: 'next' | 'previous') {
  return {
    'aria-label': side === 'next' ? 'Next featured game' : 'Previous featured game',
    'data-controller-action': `${side}-pick`,
  };
}

export function SpotlightCarousel({ titles }: { titles: SpotlightTitle[] }) {
  const selection = useOutletContext<FeaturedGameSelection | null>();
  const [initialSlide] = useState(() =>
    Math.max(
      0,
      titles.findIndex((title) => title.id === selection?.[0]?.id),
    ),
  );
  const [active, setActive] = useState(initialSlide);
  const [embla, setEmbla] = useState<EmblaCarouselType | null>(null);
  const reducedMotion = useReducedMotion(undefined, {
    getInitialValueInEffect: false,
  });
  const multiple = titles.length > 1;
  return (
    <Box
      className="romd-spotlight-carousel"
      data-controller-spotlight
    >
      {/* Mantine's root is the carousel region; naming it makes it the one landmark for this block. */}
      <Carousel
        aria-label="Featured games"
        style={{
          '--romd-spotlight-start-index': initialSlide,
        }}
        initialSlide={initialSlide}
        getEmblaApi={setEmbla}
        onSlideChange={(index) => {
          setActive(index);
          const title = titles[index];
          if (title) selection?.[1](title);
        }}
        emblaOptions={{
          loop: multiple,
          duration: reducedMotion ? 0 : undefined,
        }}
        withControls={multiple}
        withKeyboardEvents={false}
        controlSize={44}
        nextControlIcon={<IconChevronRight size={24} />}
        previousControlIcon={<IconChevronLeft size={24} />}
        nextControlProps={pickControl('next')}
        previousControlProps={pickControl('previous')}
        classNames={{
          container: 'romd-spotlight-slides',
          control: 'romd-spotlight-control',
          controls: 'romd-spotlight-controls',
        }}
      >
        {titles.map((title, index) => (
          <Carousel.Slide
            key={title.id}
            role="group"
            aria-roledescription="slide"
            aria-label={`${index + 1} of ${titles.length}: ${title.name}`}
            aria-hidden={index !== active}
            inert={index !== active}
          >
            <TitleSpotlight
              title={title}
              active={index === active}
              transitionEnabled={
                !reducedMotion &&
                index === active &&
                typeof document.startViewTransition === 'function'
              }
              onOpen={() => selection?.[1](title)}
            />
          </Carousel.Slide>
        ))}
      </Carousel>
      {multiple && (
        <nav
          className="romd-spotlight-pagination"
          data-controller-skip
          aria-label="Choose featured game"
        >
          {titles.map((title, index) => (
            <UnstyledButton
              key={title.id}
              className="romd-spotlight-indicator"
              aria-label={`Show ${title.name}`}
              aria-current={active === index ? 'true' : undefined}
              onClick={() => embla?.scrollTo(index, reducedMotion)}
            >
              <span />
            </UnstyledButton>
          ))}
        </nav>
      )}
      <VisuallyHidden
        aria-live="polite"
        aria-atomic="true"
      >
        {titles[active]?.name}, {active + 1} of {titles.length}
      </VisuallyHidden>
    </Box>
  );
}

/** The featured block's full-bleed frame while its games load. */
export function SpotlightCarouselSkeleton() {
  return (
    <Box
      className="romd-spotlight-carousel"
      data-controller-loading
    >
      <GameSpotlightSkeleton />
    </Box>
  );
}

function TitleSpotlight({
  title,
  active,
  transitionEnabled,
  onOpen,
}: {
  title: SpotlightTitle;
  active: boolean;
  transitionEnabled: boolean;
  onOpen: () => void;
}) {
  const { collection } = title;
  const [failedArt, setFailedArt] = useState<string[]>([]);
  const availableArt = (role: string) =>
    title.artwork?.find((item) => item.role === role && item.url && !failedArt.includes(item.url));
  const hero = availableArt('Hero') ?? availableArt('Backdrop');
  const heroUrl = hero?.url;
  const sourceWidth = hero?.originalWidth ?? hero?.width;
  return (
    <FeaturedGameTransition
      enabled={transitionEnabled}
      part="hero"
    >
      <GameSpotlight
        name={title.name}
        headingOrder={2}
        eyebrow={
          collection && <span className="romd-eyebrow romd-feature-label">{collection.name}</span>
        }
        art={
          heroUrl && (
            <ArtworkImage
              key={heroUrl}
              artwork={title.artwork}
              artworkRole={hero?.role === 'Backdrop' ? 'Backdrop' : 'Hero'}
              alt=""
              priority={active}
              transitionWidth={transitionEnabled ? window.innerWidth : undefined}
              onError={() =>
                setFailedArt((failed) => [
                  ...failed,
                  heroUrl,
                ])
              }
              style={{
                height: '100%',
                imageRendering: sourceWidth && sourceWidth <= 480 ? 'pixelated' : undefined,
              }}
            />
          )
        }
        poster={
          <ArtworkImage
            artwork={title.artwork}
            priority={active}
            fallback={<ArtworkFallback name={title.name} />}
          />
        }
        logo={
          availableArt('Logo') && (
            <FeaturedGameTransition
              enabled={transitionEnabled}
              part="logo"
            >
              <ArtworkImage
                artwork={title.artwork}
                artworkRole="Logo"
                priority={active}
                transitionWidth={transitionEnabled ? titleLogoWidth : undefined}
                style={{
                  minHeight: 'inherit',
                  aspectRatio: 'auto',
                }}
                fallback={<span>{title.name}</span>}
              />
            </FeaturedGameTransition>
          )
        }
        metadata={
          <>
            <SpotlightMetadata title={title} />
            {collection?.description && (
              <p className="romd-body romd-feature-intro">{collection.description}</p>
            )}
          </>
        }
        actions={
          <>
            <Button
              size="md"
              component={TitleLink}
              collectionId={collection?.id}
              to={`/titles/${title.id}`}
              state={{
                featuredTitleId: title.id,
              }}
              onClick={onOpen}
              data-controller-default
              data-controller-label={title.name}
              data-controller-select="View game"
              data-controller-system={title.system.compactLabel}
              variant="default"
              className="romd-spotlight-details"
            >
              View game
            </Button>
            {collection && (
              <Button
                size="md"
                variant="default"
                component={Link}
                to={`/collections/${collection.id}`}
                data-controller-label={collection.name}
                data-controller-select="Open collection"
              >
                Open collection
              </Button>
            )}
          </>
        }
      />
    </FeaturedGameTransition>
  );
}
