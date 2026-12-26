import {
  GameDetailHero,
  GameMetadata,
  type GameMetadataProps,
  TextSkeleton,
} from '@romd/consumer-ui';
import { consumerServerOrigin } from '../api/server';
import '@romd/consumer-ui/styles.css';
import {
  Accordion,
  Badge,
  Button,
  Group,
  Skeleton,
  Stack,
  Tabs,
  Text,
  Tooltip,
} from '@mantine/core';
import { useReducedMotion } from '@mantine/hooks';
import type {
  ConsumerRelease,
  ConsumerTitleCard,
  ConsumerTitleDetail,
} from '@romd/consumer-api-client';
import { systemKeys } from '@romd/foundation/catalog';
import { SHIPWEB_RUNTIME } from '@romd/player-protocol';
import {
  IconArrowLeft,
  IconCheck,
  IconDownload,
  IconPlayerPlayFilled,
  IconRefresh,
} from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useContext, useEffect, useId, useState } from 'react';
import {
  Link,
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
  useSearchParams,
} from 'react-router';
import { ArtworkFallback } from '../components/library/ArtworkFallback';
import { ArtworkImage } from '../components/library/ArtworkImage';
import { DiscSetDownloads } from '../components/library/DiscSetDownloads';
import { PlayLaterButton } from '../components/library/PlayLaterButton';
import { ReleaseManifestPanel } from '../components/library/ReleaseManifestPanel';
import { ReleaseVersionMenu } from '../components/library/ReleaseVersionMenu';
import { TitleDiscovery } from '../components/library/TitleDiscovery';
import { TitleMediaGallery } from '../components/library/TitleMediaGallery';
import {
  type FeaturedGameSelection,
  FeaturedGameTransition,
} from '../components/navigation/FeaturedGameTransition';
import { TitlePreviewContext } from '../components/navigation/TitleCardContext';
import { TitleLink } from '../components/navigation/TitleLink';
import { type ReturnContext, readReturnContext } from '../components/navigation/titleNavigation';
import { StatusState } from '../components/status/StatusState';
import { useBrowserPlaybackCapability } from '../hooks/useBrowserPlaybackCapability';
import { useTitleDetail } from '../hooks/useConsumerLibrary';
import { useDiscPlayability } from '../hooks/useDiscPlayability';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { usePlayLaterMembership } from '../hooks/usePlayLater';
import { useTitleResume } from '../hooks/useTitleResume';
import {
  type BrowserPlaybackPreflight,
  getBrowserPlaybackPreflight,
} from '../services/browserPlayback';
import { resumeIntent, type TitleResume } from '../services/browserResume';
import { getDownloadVerificationUnavailableReason } from '../services/downloadVerification';
import { takeExitSave } from '../services/exitSave';
import { ConsumerGameUnavailableError } from '../services/libraryErrors';
import type { PlayerCapabilityResult } from '../services/playerBridge';
import { canPlayWithShipWeb } from '../services/shipWebPlayback';
import { artworkDeliveryUrl, selectArtwork, titleLogoWidth } from '../utils/artwork';
import { formatBytes } from '../utils/format';
import { releaseVersionName } from '../utils/library';
import { formatDuration } from '../utils/playTime';
import { buildTitleGallery } from '../utils/titleGallery';
import classes from './TitleDetail.module.css';

const releaseDateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'long',
  timeZone: 'UTC',
});

export function TitleDetail() {
  const { titleId } = useParams();
  const titleQuery = useTitleDetail(titleId);
  const capability = useBrowserPlaybackCapability();
  const player = capability.isError ? undefined : capability.data;
  const discovering = capability.isLoading || (capability.isError && capability.isFetching);
  const location = useLocation();
  const returnTo = readReturnContext(location.state);
  const openedCard = useContext(TitlePreviewContext)?.title;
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
  // The opened card already holds the header's name, artwork and metadata.
  const preview = featuredTitle ?? (openedCard && openedCard.id === titleId ? openedCard : null);
  useDocumentTitle(titleQuery.data?.name ?? preview?.name);
  const [params, setParams] = useSearchParams();
  const [expandedRelease, setExpandedRelease] = useState<string | null>(null);
  const [downloadRelease, setDownloadRelease] = useState<string | null>(null);
  const title = titleQuery.data;
  const navigate = useNavigate();
  const requestedRelease = title?.releases.find((item) => item.id === params.get('release'));
  const {
    resume,
    checking: checkingSave,
    failedReleaseId,
    retry,
  } = useTitleResume(title, requestedRelease?.id ?? null, player);
  const selectedRelease =
    requestedRelease ??
    title?.releases.find((release) => release.id === (resume?.releaseId ?? failedReleaseId)) ??
    title?.releases.find((release) => release.id === title.defaultReleaseId) ??
    title?.releases[0] ??
    null;
  const discCheck = useDiscPlayability(title, selectedRelease, player);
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
    return (
      <div className={classes.page}>
        <TitleOverview
          title={preview}
          returnTo={returnTo}
          transitionEnabled={transitionEnabled}
          actions={<HeroActionsSkeleton />}
        />
        <StatusState
          kind="loading"
          label="Loading game information"
          skeleton={<TitleDetailsSkeleton />}
        />
      </div>
    );
  if (titleQuery.isError || !title)
    return (
      <Stack gap="var(--romd-page-gap)">
        <Group>
          <TitleBackButton returnTo={returnTo} />
        </Group>
        {titleQuery.error instanceof ConsumerGameUnavailableError ? (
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
        ) : (
          <StatusState
            kind="error"
            message="This title could not be loaded."
            onRetry={() => void titleQuery.refetch()}
            retrying={titleQuery.isRefetching}
          />
        )}
      </Stack>
    );

  const media = buildTitleGallery(title, consumerServerOrigin());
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
        // Moving across tabs with the pad shouldn't create a history entry per step.
        replace: document.documentElement.hasAttribute('data-navigation-input'),
        state: location.state,
      },
    );
  const preflight = selectedRelease
    ? getCapabilityGatedPreflight(title, selectedRelease, player, discovering)
    : null;
  const playback =
    preflight?.status === 'needs-manifest' ? (discCheck.data ?? preflight) : preflight;
  const checkingDisc = playback?.status === 'needs-manifest';
  const canPlayShipWeb =
    tab === 'releases' &&
    selectedRelease &&
    player?.status === 'available' &&
    player.capability.shipWeb &&
    !getDownloadVerificationUnavailableReason() &&
    canPlayWithShipWeb(title, selectedRelease);
  return (
    <div className={classes.page}>
      <TitleOverview
        title={title}
        returnTo={returnTo}
        transitionEnabled={transitionEnabled}
        actions={
          <HeroActions
            title={title}
            releases={title.releases}
            defaultReleaseId={title.defaultReleaseId ?? null}
            selectedRelease={selectedRelease}
            playback={playback}
            resume={
              playback?.status === 'playable' && resume?.releaseId === selectedRelease?.id
                ? resume
                : null
            }
            onResume={(path, save) =>
              void navigate(path, {
                state: {
                  ...resumeIntent(save),
                  titleReturn: returnTo,
                },
              })
            }
            retry={retry}
            checking={
              checkingSave
                ? 'save'
                : discovering || (checkingDisc && discCheck.isFetching)
                  ? 'player'
                  : undefined
            }
            checkFailed={checkingDisc && discCheck.isError}
            onCheck={() => {
              if (playback?.status === 'needs-player') void capability.refetch();
              else if (checkingDisc) void discCheck.refetch();
            }}
            playLaterAction={
              <PlayLaterButton
                title={title}
                membership={playLater.get(title.id)}
              />
            }
            onSelectRelease={(id) => {
              setExpandedRelease(null);
              setDownloadRelease(null);
              select('release', id);
            }}
            onDownload={() => {
              setExpandedRelease(selectedRelease?.id ?? null);
              setDownloadRelease(selectedRelease?.id ?? null);
              select('tab', 'releases');
            }}
          />
        }
      />
      <Tabs
        data-controller-tabs
        value={tab}
        onChange={(value) => {
          setDownloadRelease(null);
          select('tab', value ?? 'details');
        }}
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
                    fullImagePosition="center"
                    fallback={<ArtworkFallback name={title.name} />}
                  />
                </div>
              )}
              <Text
                component="div"
                className={classes.description}
              >
                {descriptionParagraphs(
                  title.description ?? 'A description has not been added yet.',
                ).map(({ key, text }) => (
                  <p key={key}>{text}</p>
                ))}
              </Text>
            </div>
            {(title.developer || title.publisher || title.releaseDate) && (
              <dl className={classes.credits}>
                {title.developer && (
                  <>
                    <dt>Developer</dt>
                    <dd>{title.developer}</dd>
                  </>
                )}
                {title.publisher && (
                  <>
                    <dt>Publisher</dt>
                    <dd>{title.publisher}</dd>
                  </>
                )}
                {title.releaseDate && (
                  <>
                    <dt>Released</dt>
                    <dd>
                      <time dateTime={title.releaseDate}>
                        {releaseDateFormat.format(new Date(title.releaseDate))}
                      </time>
                    </dd>
                  </>
                )}
              </dl>
            )}
          </div>
          <div className={classes.discovery}>
            <TitleMediaGallery
              key={title.id}
              name={title.name}
              images={media.filter((image) => image.group === 'Screenshots')}
              preview
            />
            <TitleDiscovery
              title={title}
              origin={returnTo}
            />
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
            ) : (
              <Accordion
                value={expandedRelease === selectedRelease?.id ? expandedRelease : null}
                onChange={(id) => {
                  setDownloadRelease(null);
                  setExpandedRelease(id);
                  if (id && id !== selectedRelease?.id) select('release', id);
                }}
              >
                {title.releases.map((release) => {
                  const selected = release.id === selectedRelease?.id;
                  const showSelection = selected && title.releases.length > 1;
                  return (
                    <Accordion.Item
                      key={release.id}
                      value={release.id}
                    >
                      <Accordion.Control aria-current={showSelection || undefined}>
                        <span className={classes.releaseRow}>
                          <span className={classes.releaseIdentity}>
                            <span className={classes.releaseName}>
                              {releaseVersionName(release)}
                            </span>
                            {showSelection && (
                              <IconCheck
                                size={16}
                                aria-label="Selected version"
                                role="img"
                              />
                            )}
                            {!release.isComplete && (
                              <Badge
                                component="span"
                                size="sm"
                                color="bronze"
                              >
                                Missing files
                              </Badge>
                            )}
                            {release.languages.length > 0 && (
                              <span className={classes.releaseLanguages}>
                                {release.languages.join(', ')}
                              </span>
                            )}
                          </span>
                          <span className={classes.releaseSize}>
                            {formatBytes(release.sizeBytes)}
                          </span>
                          <span>Files</span>
                        </span>
                      </Accordion.Control>
                      <Accordion.Panel>
                        {selected && expandedRelease === release.id && (
                          <ReleaseManifestPanel
                            key={release.id}
                            release={release}
                            autoDownload={downloadRelease === release.id}
                            onDownloadStarted={() => setDownloadRelease(null)}
                          />
                        )}
                      </Accordion.Panel>
                    </Accordion.Item>
                  );
                })}
              </Accordion>
            )}
            {canPlayShipWeb && selectedRelease && (
              <Button
                mt="sm"
                variant="subtle"
                component={TitleLink}
                to={`/titles/${title.id}/releases/${selectedRelease.id}/play?runtime=${SHIPWEB_RUNTIME}`}
              >
                Play with Ship of Harkinian
              </Button>
            )}
          </div>
        </Tabs.Panel>
        <Tabs.Panel
          value="media"
          className={classes.panel}
        >
          <TitleMediaGallery
            key={title.id}
            name={title.name}
            images={media}
          />
        </Tabs.Panel>
      </Tabs>
    </div>
  );
}

function TitleOverview({
  title,
  returnTo,
  transitionEnabled,
  actions,
}: {
  title: (Pick<ConsumerTitleCard, 'id' | 'name' | 'artwork'> & GameMetadataProps) | null;
  returnTo: ReturnContext;
  transitionEnabled: boolean;
  actions?: ReactNode;
}) {
  const [failedBackdrop, setFailedBackdrop] = useState<string | null>(null);
  const backdrop = title?.artwork?.find(
    (item) => item.role === 'Backdrop' && artworkDeliveryUrl(item.url, consumerServerOrigin()),
  );
  const backdropKey = `${title?.id}:${backdrop?.contentVersion}:${backdrop?.url}`;
  const hasBackdrop = Boolean(backdrop && failedBackdrop !== backdropKey);

  return (
    <FeaturedGameTransition
      enabled={transitionEnabled}
      titleId={title?.id}
      part="hero"
    >
      {/* Give the snapshot one host element, including the presentation provider's styles. */}
      <div>
        <GameDetailHero
          {...(title
            ? {
                name: title.name,
              }
            : {
                loading: true,
              })}
          backdrop={
            title && hasBackdrop ? (
              <ArtworkImage
                artwork={title.artwork}
                artworkRole="Backdrop"
                priority
                transitionWidth={transitionEnabled ? window.innerWidth : undefined}
                style={{
                  height: '100%',
                  aspectRatio: 'auto',
                }}
                onError={() => setFailedBackdrop(backdropKey)}
              />
            ) : undefined
          }
          poster={
            title && (
              <ArtworkImage
                artwork={title.artwork}
                fullImagePosition="center"
                priority
                fallback={<ArtworkFallback name={title.name} />}
              />
            )
          }
          logoUrl={artworkDeliveryUrl(
            selectArtwork(title?.artwork, 'Logo', titleLogoWidth, window.devicePixelRatio)?.url,
            consumerServerOrigin(),
          )}
          wrapLogo={
            transitionEnabled
              ? (logo) => (
                  <FeaturedGameTransition
                    enabled={transitionEnabled}
                    titleId={title?.id}
                    part="logo"
                  >
                    {logo}
                  </FeaturedGameTransition>
                )
              : undefined
          }
          metadata={title && <GameMetadata {...title} />}
          backAction={<TitleBackButton returnTo={returnTo} />}
          actions={actions}
        />
      </div>
    </FeaturedGameTransition>
  );
}

function TitleBackButton({ returnTo }: { returnTo: ReturnContext }) {
  return (
    <Button
      variant="subtle"
      color="gray"
      leftSection={<IconArrowLeft size={16} />}
      component={Link}
      to={returnTo.href}
      data-controller-back
      state={{
        restoreTitleReturn: returnTo,
      }}
    >
      {returnTo.label}
    </Button>
  );
}

/** The primary action above the Download and Play Later row. */
function HeroActionsSkeleton() {
  return (
    <Stack
      className={`${classes.heroActions} romd-loading-placeholder`}
      gap={6}
      aria-hidden
    >
      <Skeleton
        height={60}
        radius="sm"
      />
      <Group gap="xs">
        <Skeleton
          height={42}
          width="7.5rem"
          radius="sm"
        />
        <Skeleton
          height={42}
          width="8.5rem"
          radius="sm"
        />
      </Group>
    </Stack>
  );
}

const TAB_PLACEHOLDER_WIDTHS = [
  '4rem',
  '4.5rem',
  '3.5rem',
];
const DESCRIPTION_PLACEHOLDER_WIDTHS = [
  '100%',
  '96%',
  '92%',
  '58%',
];

/** The tab row and description while a game's details load. */
function TitleDetailsSkeleton() {
  return (
    <div
      className={`${classes.tabs} romd-loading-placeholder`}
      aria-hidden
    >
      <Group
        gap="lg"
        py="lg"
        wrap="nowrap"
      >
        {TAB_PLACEHOLDER_WIDTHS.map((width) => (
          <TextSkeleton
            key={width}
            typeRole="romd-body"
            width={width}
          />
        ))}
      </Group>
      <Stack
        gap={0}
        maw="64ch"
        className={classes.panel}
      >
        {DESCRIPTION_PLACEHOLDER_WIDTHS.map((width) => (
          <TextSkeleton
            key={width}
            typeRole="romd-body"
            width={width}
          />
        ))}
      </Stack>
    </div>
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
  if (isLoading) {
    return {
      status: 'download-only',
      reason: 'Checking browser player availability.',
    };
  }
  if (!capabilityResult) {
    const initial = getBrowserPlaybackPreflight(title, release);
    if (initial.status === 'download-only') return initial;
    return {
      status: 'needs-player',
    };
  }
  if (capabilityResult.status === 'unavailable') {
    return {
      status: 'download-only',
      reason: capabilityResult.reason,
    };
  }
  return getBrowserPlaybackPreflight(title, release, capabilityResult.capability);
}

function SavedFrame({ image }: { image: Blob }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const source = URL.createObjectURL(image);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [
    image,
  ]);
  return url ? (
    <img
      className={classes.savedFrame}
      src={url}
      alt=""
    />
  ) : null;
}

const startNormallyHelp = 'Skip the snapshot. Your in-game saves are still available.';
const saveTime = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

function SaveCaption({ resume }: { resume: TitleResume }) {
  const { slot, savedAt } = resume.point;
  const cache = useQueryClient();
  const [notice, setNotice] = useState<ReturnType<typeof takeExitSave>>();
  useEffect(() => {
    const confirmed = takeExitSave(cache, resume);
    if (confirmed) setNotice(confirmed);
  }, [
    cache,
    resume,
  ]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), 6000);
    return () => window.clearTimeout(timer);
  }, [
    notice,
  ]);
  if (notice)
    return (
      <output className={classes.confirmation}>
        <IconCheck
          size={16}
          aria-hidden
        />{' '}
        Saved in this browser
        {notice.seconds != null && ` · ${formatDuration(notice.seconds)} played`}
      </output>
    );
  const source = slot === 'resume' ? 'Saved' : slot === 'quick' ? 'Quick save ·' : `Slot ${slot} ·`;
  return (
    <>
      {source} <time dateTime={new Date(savedAt).toISOString()}>{saveTime.format(savedAt)}</time>{' '}
      <span>· This browser</span>
    </>
  );
}

interface HeroActionsProps {
  resume: TitleResume | null;
  title: Pick<ConsumerTitleDetail, 'id' | 'name' | 'system'>;
  releases: ConsumerRelease[];
  defaultReleaseId: string | null;
  selectedRelease: ConsumerRelease | null;
  playback: ReturnType<typeof getBrowserPlaybackPreflight> | null;
  onResume: (path: string, save: TitleResume) => void;
  retry?: () => void;
  checking?: 'save' | 'player';
  checkFailed: boolean;
  onCheck: () => void;
  playLaterAction: ReactNode;
  onSelectRelease: (releaseId: string) => void;
  onDownload: () => void;
}

function HeroActions({
  resume,
  title,
  releases,
  defaultReleaseId,
  selectedRelease,
  playback,
  checking,
  onResume,
  retry,
  checkFailed,
  onCheck,
  playLaterAction,
  onSelectRelease,
  onDownload,
}: HeroActionsProps) {
  const versionId = useId();
  const saveCaptionId = useId();
  const previewId = useId();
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
  const preview = playable && title.system.key === systemKeys.GameCube;
  const needsCheck = playback?.status === 'needs-manifest' || playback?.status === 'needs-player';
  const hasVersions = releases.length > 1;
  const launchLabel = retry
    ? 'Check again'
    : resume
      ? 'Resume'
      : needsCheck
        ? 'Check playability'
        : playable
          ? 'Play Now'
          : 'Download';
  const action =
    checking === 'save'
      ? 'Checking browser save'
      : checking === 'player'
        ? 'Checking play availability'
        : launchLabel;
  const saveCaption =
    !checking &&
    (retry
      ? 'Couldn’t check the save in this browser.'
      : resume && (
          <SaveCaption
            key={`${resume.saveId}:${resume.point.savedAt}`}
            resume={resume}
          />
        ));
  const description = [
    preview && previewId,
    hasVersions && versionId,
    saveCaption && saveCaptionId,
  ]
    .filter(Boolean)
    .join(' ');
  const playPath = `/titles/${title.id}/releases/${selectedRelease.id}/play`;
  const primaryProps = {
    size: 'md',
    color: 'mint',
    className: classes.primaryAction,
    'aria-label': action,
    'data-controller-default': true,
    'data-controller-label': title.name,
    'data-controller-system': title.system.compactLabel,
    'data-controller-select': action,
    'aria-describedby': description || undefined,
  };
  return (
    <Stack
      className={classes.heroActions}
      gap={6}
    >
      {preview && (
        <Text
          id={previewId}
          size="sm"
          className={classes.saveCaption}
        >
          GameCube Preview · Performance varies by game and device.
        </Text>
      )}
      <div
        className={classes.primaryGroup}
        data-resume={resume ? true : undefined}
        data-controller-loading={checking ? true : undefined}
      >
        {checking ? (
          <Button
            {...primaryProps}
            aria-busy
            disabled
          >
            Checking…
          </Button>
        ) : retry ? (
          <Button
            {...primaryProps}
            leftSection={<IconRefresh size={18} />}
            onClick={retry}
          >
            {action}
          </Button>
        ) : resume ? (
          <Button
            {...primaryProps}
            onClick={() => onResume(playPath, resume)}
            leftSection={resume.point.thumbnail && <SavedFrame image={resume.point.thumbnail} />}
          >
            <IconPlayerPlayFilled
              size={18}
              aria-hidden
            />
            {action}
          </Button>
        ) : needsCheck ? (
          <Button
            {...primaryProps}
            onClick={onCheck}
          >
            {action}
          </Button>
        ) : playable ? (
          <Button
            {...primaryProps}
            component={TitleLink}
            to={playPath}
            leftSection={<IconPlayerPlayFilled size={18} />}
          >
            {action}
          </Button>
        ) : (
          <Button
            {...primaryProps}
            component="a"
            href="#release-download"
            onClick={onDownload}
            leftSection={<IconDownload size={18} />}
          >
            {action}
          </Button>
        )}
        {hasVersions && (
          <ReleaseVersionMenu
            releases={releases}
            selectedRelease={selectedRelease}
            defaultReleaseId={defaultReleaseId}
            captionId={versionId}
            onSelectRelease={onSelectRelease}
          />
        )}
      </div>
      {saveCaption && (
        <Text
          id={saveCaptionId}
          className={classes.saveCaption}
          size="sm"
        >
          {saveCaption}
        </Text>
      )}
      <Group
        gap="xs"
        className={classes.secondaryActions}
      >
        {(resume || retry) && playable && !checking && (
          <Tooltip
            label={startNormallyHelp}
            events={{
              hover: true,
              focus: true,
              touch: true,
            }}
            position="bottom"
            multiline
            w={240}
            withArrow
          >
            <Button
              component={TitleLink}
              to={playPath}
              variant="subtle"
              color="gray"
              size="md"
              aria-description={startNormallyHelp}
            >
              Start normally
            </Button>
          </Tooltip>
        )}
        {(playable || retry || needsCheck) && (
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
      {needsCheck && !checking && (
        <Text
          size="xs"
          c="dimmed"
        >
          {playback?.status === 'needs-player'
            ? 'Could not check browser play availability. Try again.'
            : checkFailed
              ? 'Could not check this release. Try again.'
              : 'Check whether ROMD can supply the missing disc files.'}
        </Text>
      )}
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

/** Blank lines separate paragraphs; a single line break stays inside its paragraph. */
function descriptionParagraphs(description: string) {
  const occurrences = new Map<string, number>();
  return description
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((text) => {
      const occurrence = (occurrences.get(text) ?? 0) + 1;
      occurrences.set(text, occurrence);
      return {
        key: `${occurrence}:${text}`,
        text,
      };
    });
}
