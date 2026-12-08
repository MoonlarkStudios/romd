import {
  GameDetailHero,
  GameMetadata,
  type GameMetadataProps,
  PlatformMark,
} from '@romd/consumer-ui';
import { consumerServerOrigin } from '../api/server';
import '@romd/consumer-ui/styles.css';
import {
  Accordion,
  AspectRatio,
  Badge,
  Button,
  Group,
  Image,
  Modal,
  SimpleGrid,
  Stack,
  Tabs,
  Text,
  Title,
} from '@mantine/core';
import { useReducedMotion } from '@mantine/hooks';
import type {
  ConsumerMediaRef,
  ConsumerRelease,
  ConsumerTitleCard,
  ConsumerTitleDetail,
} from '@romd/consumer-api-client';
import { SHIPWEB_RUNTIME } from '@romd/player-protocol';
import { IconArrowLeft, IconDownload, IconPlayerPlayFilled } from '@tabler/icons-react';
import { type ReactNode, useContext, useId, useState } from 'react';
import { Link, useLocation, useOutletContext, useParams, useSearchParams } from 'react-router';
import { ArtworkFallback } from '../components/library/ArtworkFallback';
import { ArtworkImage } from '../components/library/ArtworkImage';
import { DiscSetDownloads } from '../components/library/DiscSetDownloads';
import { PlayLaterButton } from '../components/library/PlayLaterButton';
import { ReleaseManifestPanel } from '../components/library/ReleaseManifestPanel';
import { ReleaseVersionMenu } from '../components/library/ReleaseVersionMenu';
import {
  type FeaturedGameSelection,
  FeaturedGameTransition,
} from '../components/navigation/FeaturedGameTransition';
import { TitleCardTransitionContext } from '../components/navigation/TitleCardTransition';
import { TitleLink } from '../components/navigation/TitleLink';
import { type ReturnContext, readReturnContext } from '../components/navigation/titleNavigation';
import { StatusState } from '../components/status/StatusState';
import { useBrowserPlaybackCapability } from '../hooks/useBrowserPlaybackCapability';
import { useTitleDetail } from '../hooks/useConsumerLibrary';
import { usePlayLaterMembership } from '../hooks/usePlayLater';
import {
  type BrowserPlaybackPreflight,
  getBrowserPlaybackPreflight,
} from '../services/browserPlayback';
import { getDownloadVerificationUnavailableReason } from '../services/downloadVerification';
import { ConsumerGameUnavailableError } from '../services/libraryErrors';
import type { PlayerCapabilityResult } from '../services/playerBridge';
import { canPlayWithShipWeb } from '../services/shipWebPlayback';
import { artworkDeliveryUrl, selectArtwork, titleLogoWidth } from '../utils/artwork';
import { formatBytes } from '../utils/format';
import { formatList, releaseVersionCaption } from '../utils/library';
import classes from './TitleDetail.module.css';

export function TitleDetail() {
  const { titleId } = useParams();
  const titleQuery = useTitleDetail(titleId);
  const capability = useBrowserPlaybackCapability();
  const location = useLocation();
  const returnTo = readReturnContext(location.state);
  const cardTransition = useContext(TitleCardTransitionContext);
  const cardSelection = cardTransition?.selection;
  const cardMotion = Boolean(
    cardTransition?.motionAllowed &&
      returnTo.titleCard?.titleId === titleId &&
      cardSelection?.title.id === titleId &&
      cardSelection?.card.entryKey === returnTo.titleCard?.entryKey &&
      cardSelection?.sourcePath === returnTo.href.split(/[?#]/)[0],
  );
  const cardCoverWidth = cardMotion ? cardSelection?.coverWidth : undefined;
  const [featuredGame] = useOutletContext<FeaturedGameSelection | null>() ?? [];
  const featuredTitle =
    location.state?.featuredTitleId === titleId && featuredGame?.id === titleId
      ? featuredGame
      : null;
  const reducedMotion = useReducedMotion(undefined, {
    getInitialValueInEffect: false,
  });
  const transitionEnabled =
    Boolean(featuredTitle) && !reducedMotion && typeof document.startViewTransition === 'function';
  const transitionPreview = transitionEnabled
    ? featuredTitle
    : cardMotion
      ? cardSelection?.title
      : null;
  const [params, setParams] = useSearchParams();
  const [activeMedia, setActiveMedia] = useState<ConsumerMediaRef | null>(null);
  const [downloadRelease, setDownloadRelease] = useState<string | null>(null);
  const title = titleQuery.data;
  const playLater = usePlayLaterMembership(
    title
      ? [
          {
            items: [
              title,
            ],
          },
        ]
      : [],
  );
  if (titleQuery.isLoading)
    return transitionPreview ? (
      <div className={classes.page}>
        <TitleOverview
          title={transitionPreview}
          returnTo={returnTo}
          transitionEnabled={transitionEnabled}
          cardMotion={cardMotion}
          cardCoverWidth={cardCoverWidth}
        />
        <StatusState
          kind="loading"
          label="Loading game information"
        />
      </div>
    ) : (
      <StatusState kind="loading" />
    );
  if (titleQuery.error instanceof ConsumerGameUnavailableError)
    return (
      <StatusState
        kind="empty"
        title="This game is no longer available in your library"
        action={
          <Button
            component={Link}
            to="/library"
            variant="light"
          >
            Browse games
          </Button>
        }
      />
    );
  if (titleQuery.isError || !title)
    return (
      <StatusState
        kind="error"
        message="This title could not be loaded."
        onRetry={() => void titleQuery.refetch()}
        retrying={titleQuery.isRefetching}
      />
    );

  const media = title.media.filter(
    (item) =>
      ![
        'video',
        'background',
        'logo',
      ].includes(item.type.toLowerCase()),
  );
  const requestedTab = params.get('tab');
  const tab = [
    'details',
    'releases',
    ...(media.length
      ? [
          'media',
        ]
      : []),
  ].includes(requestedTab ?? '')
    ? (requestedTab ?? 'details')
    : 'details';
  const select = (key: string, value: string) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.set(key, value);
        return next;
      },
      {
        preventScrollReset: true,
        state: location.state,
      },
    );
  const selectedRelease =
    title.releases.find((release) => release.id === params.get('release')) ??
    title.releases.find((release) => release.id === title.defaultReleaseId) ??
    title.releases[0] ??
    null;
  const playback = selectedRelease
    ? getCapabilityGatedPreflight(title, selectedRelease, capability.data, capability.isLoading)
    : null;
  const canPlayShipWeb =
    tab === 'releases' &&
    selectedRelease &&
    capability.data?.status === 'available' &&
    capability.data.capability.shipWeb &&
    !getDownloadVerificationUnavailableReason() &&
    canPlayWithShipWeb(title, selectedRelease);
  const releasePlayUrl =
    selectedRelease && `/titles/${title.id}/releases/${selectedRelease.id}/play`;
  const releasePlayAction = releasePlayUrl && (
    <>
      {playback?.status === 'playable' && (
        <Button
          component={TitleLink}
          to={releasePlayUrl}
          leftSection={<IconPlayerPlayFilled size={16} />}
        >
          Play
        </Button>
      )}
      {canPlayShipWeb && (
        <Button
          variant="default"
          component={TitleLink}
          to={`${releasePlayUrl}?runtime=${SHIPWEB_RUNTIME}`}
        >
          Play with Ship of Harkinian
        </Button>
      )}
      {playback?.status !== 'playable' && !canPlayShipWeb && (
        <Text
          size="sm"
          c="dimmed"
        >
          {capability.isLoading
            ? 'Checking play availability…'
            : 'Browser play is unavailable for this release.'}
        </Text>
      )}
    </>
  );
  return (
    <div className={classes.page}>
      <TitleOverview
        title={title}
        returnTo={returnTo}
        transitionEnabled={transitionEnabled}
        cardMotion={cardMotion}
        cardCoverWidth={cardCoverWidth}
        actions={
          <HeroActions
            titleId={title.id}
            releases={title.releases}
            defaultReleaseId={title.defaultReleaseId ?? null}
            selectedRelease={selectedRelease}
            playback={playback}
            checking={capability.isLoading}
            playLaterAction={
              <PlayLaterButton
                title={title}
                membership={playLater.get(title.id)}
              />
            }
            onSelectRelease={(id) => select('release', id)}
            onDownload={() => {
              setDownloadRelease(selectedRelease?.id ?? null);
              select('tab', 'releases');
            }}
          />
        }
      />
      <Tabs
        value={tab}
        onChange={(value) => select('tab', value ?? 'details')}
        keepMounted={false}
        className={classes.tabs}
      >
        <Tabs.List
          className={classes.tabList}
          aria-label="Game information"
        >
          <Tabs.Tab value="details">Details</Tabs.Tab>
          <Tabs.Tab value="releases">Releases</Tabs.Tab>
          {media.length > 0 && <Tabs.Tab value="media">Media</Tabs.Tab>}
        </Tabs.List>
        <Tabs.Panel
          value="details"
          className={classes.panel}
        >
          <div className={classes.details}>
            <div className={classes.summary}>
              {title.artwork?.some((item) => item.role === 'Poster') && (
                <div className={classes.detailsPoster}>
                  <ArtworkImage
                    artwork={title.artwork}
                    alt={`${title.name} box art`}
                    titleCoverId={cardMotion ? title.id : undefined}
                    transitionWidth={cardCoverWidth}
                    style={{
                      aspectRatio: '3 / 4',
                    }}
                    fallback={<ArtworkFallback name={title.name} />}
                  />
                </div>
              )}
              <Stack
                gap="md"
                className={classes.summaryText}
              >
                <Title
                  order={2}
                  className="romd-section-heading"
                >
                  {title.name}
                </Title>
                <Text className={classes.description}>
                  {title.description ?? 'A description has not been added yet.'}
                </Text>
              </Stack>
            </div>
            <SimpleGrid
              cols={{
                base: 2,
                sm: 3,
              }}
              spacing="xl"
            >
              {[
                [
                  'Developer',
                  title.developer,
                ],
                [
                  'Publisher',
                  title.publisher,
                ],
                [
                  'Released',
                  title.releaseDate,
                ],
                [
                  'Genre',
                  title.genre,
                ],
                [
                  'Players',
                  title.players?.toString(),
                ],
              ].flatMap(([label, value]) =>
                label && value
                  ? [
                      <InfoCell
                        key={label}
                        label={label}
                        value={value}
                      />,
                    ]
                  : [],
              )}
              <Stack gap={2}>
                <Text className="romd-eyebrow">Platform</Text>
                <Text
                  component="div"
                  size="sm"
                  fw={600}
                >
                  <PlatformMark system={title.system} />
                </Text>
              </Stack>
            </SimpleGrid>
          </div>
        </Tabs.Panel>
        <Tabs.Panel
          value="releases"
          className={classes.panel}
        >
          <div
            id="release-download"
            className={classes.releaseContent}
          >
            <DiscSetDownloads titleId={title.id} />
            {title.releases.length === 0 ? (
              <Text>No release is available yet.</Text>
            ) : title.releases.length === 1 ? (
              <ReleaseManifestPanel
                key={selectedRelease?.id}
                release={selectedRelease}
                autoDownload={downloadRelease === selectedRelease?.id}
                onDownloadStarted={() => setDownloadRelease(null)}
                playAction={releasePlayAction}
              />
            ) : (
              <Stack gap="md">
                <Text c="dimmed">Choose the version you want to play or download.</Text>
                <Accordion
                  variant="separated"
                  radius="md"
                  value={selectedRelease?.id ?? null}
                  onChange={(id) => {
                    if (id) {
                      setDownloadRelease(null);
                      select('release', id);
                    }
                  }}
                >
                  {title.releases.map((release) => (
                    <Accordion.Item
                      key={release.id}
                      value={release.id}
                    >
                      <Accordion.Control>
                        <Stack gap="xs">
                          <Group
                            gap="sm"
                            wrap="wrap"
                          >
                            <Text fw={600}>{formatList(release.regions, release.name)}</Text>
                            {release.id === title.defaultReleaseId && (
                              <Badge variant="light">Default</Badge>
                            )}
                            {!release.isComplete && <Badge color="bronze">Missing files</Badge>}
                          </Group>
                          <Text
                            size="sm"
                            c="dimmed"
                          >
                            {[
                              formatList(release.languages, 'Language unspecified'),
                              release.revision,
                              formatBytes(release.sizeBytes),
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </Text>
                        </Stack>
                      </Accordion.Control>
                      <Accordion.Panel>
                        {release.id === selectedRelease?.id && (
                          <ReleaseManifestPanel
                            key={release.id}
                            showSummary={false}
                            release={release}
                            autoDownload={downloadRelease === release.id}
                            onDownloadStarted={() => setDownloadRelease(null)}
                            playAction={releasePlayAction}
                          />
                        )}
                      </Accordion.Panel>
                    </Accordion.Item>
                  ))}
                </Accordion>
              </Stack>
            )}
          </div>
        </Tabs.Panel>
        <Tabs.Panel
          value="media"
          className={classes.panel}
        >
          {media.length ? (
            <SimpleGrid
              cols={{
                base: 2,
                sm: 3,
                lg: 4,
              }}
            >
              {media.map((item, index) => (
                <AspectRatio
                  key={item.id}
                  ratio={4 / 3}
                >
                  <button
                    className={classes.media}
                    type="button"
                    onClick={() => setActiveMedia(item)}
                    aria-label={`View ${item.type} ${index + 1}`}
                  >
                    <img
                      src={artworkDeliveryUrl(item.url, consumerServerOrigin()) ?? undefined}
                      alt={`${title.name} — ${item.type}`}
                      loading="lazy"
                    />
                  </button>
                </AspectRatio>
              ))}
            </SimpleGrid>
          ) : (
            <Text>No media is available yet.</Text>
          )}
        </Tabs.Panel>
      </Tabs>
      <Modal
        opened={activeMedia !== null}
        onClose={() => setActiveMedia(null)}
        size="xl"
        title={activeMedia?.type ?? 'Media'}
        centered
      >
        {activeMedia && (
          <Image
            src={artworkDeliveryUrl(activeMedia.url, consumerServerOrigin()) ?? undefined}
            alt={`${title.name} — ${activeMedia.type}`}
            fit="contain"
            mah="75vh"
          />
        )}
      </Modal>
    </div>
  );
}

function TitleOverview({
  title,
  returnTo,
  transitionEnabled,
  cardMotion,
  cardCoverWidth,
  actions,
}: {
  title: Pick<ConsumerTitleCard, 'id' | 'name' | 'artwork'> & GameMetadataProps;
  returnTo: ReturnContext;
  transitionEnabled: boolean;
  cardMotion: boolean;
  cardCoverWidth?: number;
  actions?: ReactNode;
}) {
  const [failedBackdrop, setFailedBackdrop] = useState<string | null>(null);
  const backdrop = title.artwork?.find(
    (item) => item.role === 'Backdrop' && artworkDeliveryUrl(item.url, consumerServerOrigin()),
  );
  const backdropKey = `${title.id}:${backdrop?.contentVersion}:${backdrop?.url}`;
  const hasBackdrop = Boolean(backdrop && failedBackdrop !== backdropKey);

  return (
    <FeaturedGameTransition
      enabled={transitionEnabled}
      part="hero"
    >
      {/* Give the snapshot one host element, including the presentation provider's styles. */}
      <div>
        <GameDetailHero
          name={title.name}
          backdrop={
            hasBackdrop ? (
              <ArtworkImage
                artwork={title.artwork}
                artworkRole="Backdrop"
                priority
                transitionWidth={transitionEnabled || cardMotion ? window.innerWidth : undefined}
                style={{
                  height: '100%',
                  aspectRatio: 'auto',
                }}
                onError={() => setFailedBackdrop(backdropKey)}
              />
            ) : undefined
          }
          poster={
            <ArtworkImage
              artwork={title.artwork}
              priority
              titleCoverId={cardMotion ? title.id : undefined}
              transitionWidth={cardCoverWidth}
              fallback={<ArtworkFallback name={title.name} />}
            />
          }
          logoUrl={artworkDeliveryUrl(
            selectArtwork(title.artwork, 'Logo', titleLogoWidth, window.devicePixelRatio)?.url,
            consumerServerOrigin(),
          )}
          wrapLogo={
            transitionEnabled
              ? (logo) => (
                  <FeaturedGameTransition
                    enabled={transitionEnabled}
                    part="logo"
                  >
                    {logo}
                  </FeaturedGameTransition>
                )
              : undefined
          }
          metadata={<GameMetadata {...title} />}
          backAction={
            <Button
              variant="subtle"
              color="gray"
              leftSection={<IconArrowLeft size={16} />}
              component={Link}
              to={returnTo.href}
              viewTransition={cardMotion}
              state={{
                restoreTitleReturn: returnTo,
              }}
            >
              {returnTo.label}
            </Button>
          }
          actions={actions}
        />
      </div>
    </FeaturedGameTransition>
  );
}

function getCapabilityGatedPreflight(
  title: Pick<ConsumerTitleDetail, 'system'>,
  release: ConsumerRelease,
  capabilityResult: PlayerCapabilityResult | undefined,
  isLoading: boolean,
): BrowserPlaybackPreflight {
  const verificationUnavailableReason = getDownloadVerificationUnavailableReason();
  if (verificationUnavailableReason) {
    return {
      status: 'download-only',
      reason: verificationUnavailableReason,
    };
  }
  if (isLoading || !capabilityResult) {
    return {
      status: 'download-only',
      reason: 'Checking browser player availability.',
    };
  }
  if (capabilityResult.status === 'unavailable') {
    return {
      status: 'download-only',
      reason: capabilityResult.reason,
    };
  }
  return getBrowserPlaybackPreflight(title, release, capabilityResult.capability.cores);
}

interface HeroActionsProps {
  titleId: string;
  releases: ConsumerRelease[];
  defaultReleaseId: string | null;
  selectedRelease: ConsumerRelease | null;
  playback: ReturnType<typeof getBrowserPlaybackPreflight> | null;
  checking: boolean;
  playLaterAction: ReactNode;
  onSelectRelease: (releaseId: string) => void;
  onDownload: () => void;
}

function HeroActions({
  titleId,
  releases,
  defaultReleaseId,
  selectedRelease,
  playback,
  checking,
  playLaterAction,
  onSelectRelease,
  onDownload,
}: HeroActionsProps) {
  const captionId = useId();
  if (!selectedRelease) {
    return (
      <Group gap="sm">
        <Text
          size="sm"
          c="dimmed"
        >
          No owned version is available.
        </Text>
        {playLaterAction}
      </Group>
    );
  }

  const playable = playback?.status === 'playable';
  const hasVersions = releases.length > 1;
  const action = checking ? 'Checking play availability' : playable ? 'Play Now' : 'Download';
  const primaryProps = {
    size: 'md',
    color: 'mint',
    className: classes.primaryAction,
    'aria-label': action,
    'aria-describedby': hasVersions ? captionId : undefined,
  };
  const label = (
    <span className={classes.actionLabel}>
      <span>{action}</span>
      {hasVersions && (
        <span
          id={captionId}
          className={classes.versionCaption}
        >
          {releaseVersionCaption(selectedRelease, releases)}
        </span>
      )}
    </span>
  );

  return (
    <Stack
      className={classes.heroActions}
      gap={6}
    >
      <Button.Group
        className={classes.primaryGroup}
        data-split={hasVersions || undefined}
      >
        {checking ? (
          <Button
            {...primaryProps}
            loading
            disabled
          >
            {label}
          </Button>
        ) : playable ? (
          <Button
            {...primaryProps}
            component={TitleLink}
            to={`/titles/${titleId}/releases/${selectedRelease.id}/play`}
            leftSection={<IconPlayerPlayFilled size={18} />}
          >
            {label}
          </Button>
        ) : (
          <Button
            {...primaryProps}
            component="a"
            href="#release-download"
            onClick={onDownload}
            leftSection={<IconDownload size={18} />}
          >
            {label}
          </Button>
        )}
        {hasVersions && (
          <ReleaseVersionMenu
            releases={releases}
            selectedRelease={selectedRelease}
            defaultReleaseId={defaultReleaseId}
            captionId={captionId}
            onSelectRelease={onSelectRelease}
          />
        )}
      </Button.Group>
      <Group gap="xs">
        {playable && (
          <Button
            size="md"
            component="a"
            href="#release-download"
            onClick={onDownload}
            variant="subtle"
            color="gray"
            leftSection={<IconDownload size={18} />}
          >
            Download
          </Button>
        )}
        {playLaterAction}
      </Group>
      {!checking && !playable && playback?.status === 'download-only' && (
        <Text
          size="xs"
          c="dimmed"
        >
          {playback.reason}
        </Text>
      )}
    </Stack>
  );
}

interface InfoCellProps {
  label: string;
  value: string;
  mono?: boolean;
}

function InfoCell({ label, value, mono }: InfoCellProps) {
  return (
    <Stack gap={2}>
      <Text className="romd-eyebrow">{label}</Text>
      <Text
        fz={mono ? 12 : 'sm'}
        fw={600}
        ff={mono ? 'monospace' : undefined}
        style={{
          wordBreak: 'break-word',
        }}
      >
        {value}
      </Text>
    </Stack>
  );
}
