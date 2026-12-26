import type { ResolvedArtwork } from '@romd/consumer-api-client';
import { artworkAspectRatios, artworkObjectStyle } from '@romd/consumer-ui';
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { consumerServerOrigin } from '../../api/server';
import { userManager } from '../../auth/userManager';
import { artworkCacheKey, loadRecentArtwork } from '../../services/artworkCache';
import { type ArtworkRole, artworkDeliveryUrl, selectArtwork } from '../../utils/artwork';

interface ArtworkImageProps {
  artwork?: ReadonlyArray<ResolvedArtwork>;
  artworkRole?: ArtworkRole;
  alt?: string;
  style?: CSSProperties;
  fullImagePosition?: 'center' | 'center bottom';
  /** Use the decoded cover as a soft mat behind a differently shaped box. */
  fillGaps?: boolean;
  fallback?: ReactNode;
  missingArtworkLabel?: ReactNode;
  priority?: boolean;
  /** Source width available before layout for artwork captured in a view transition. */
  transitionWidth?: number;
  onReady?: () => void;
  onError?: () => void;
}

export function ArtworkImage({
  artwork,
  artworkRole: role = 'Poster',
  alt = '',
  style,
  fullImagePosition,
  fillGaps,
  fallback,
  missingArtworkLabel,
  priority = false,
  transitionWidth,
  onReady,
  onError,
}: ArtworkImageProps) {
  const element = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  // Transition images need a source on the first render so React can wait for decoding.
  const [captureWidth] = useState(transitionWidth);
  const showImmediately = captureWidth !== undefined;
  const [width, setWidth] = useState<number | null>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined');
  const [account, setAccount] = useState<string | null>();
  const [cachedImage, setCachedImage] = useState<{
    key: string;
    url: string;
  } | null>(null);
  const [loaded, setLoaded] = useState<{
    requestKey: string | null;
    url: string;
  } | null>(null);
  const [failedRequest, setFailedRequest] = useState<string | null>(null);
  const reportError = useEffectEvent(() => onError?.());
  const displayWidth = width ?? captureWidth ?? null;
  const selected =
    displayWidth === null
      ? null
      : selectArtwork(artwork, role, displayWidth, window.devicePixelRatio);
  const source = artworkDeliveryUrl(selected?.url, consumerServerOrigin());
  const unavailable = selected !== null && !source;
  const requestKey = source
    ? JSON.stringify([
        source,
        selected?.contentVersion,
      ])
    : null;
  const directFailed = requestKey !== null && failedRequest === requestKey;
  const directSettled =
    directFailed || (loaded?.requestKey === requestKey && loaded?.url === source);
  const shouldCache = visible || (directFailed && priority);
  const cacheKey =
    source && account && selected?.contentVersion
      ? artworkCacheKey(consumerServerOrigin(), account, selected.contentVersion, source)
      : source;

  useEffect(() => {
    // A rejected delivery URL has no image element to report the failure.
    if (!source) {
      if (unavailable) reportError();
      return;
    }
    let active = true;
    const refresh = async () => {
      try {
        const user = await userManager.getUser();
        if (active)
          setAccount(user && !user.expired ? `${user.profile.iss}:${user.profile.sub}` : null);
      } catch {
        if (active) setAccount(null);
      }
    };
    const clear = () => setAccount(null);
    void refresh();
    userManager.events.addUserLoaded(refresh);
    userManager.events.addUserUnloaded(clear);
    return () => {
      active = false;
      userManager.events.removeUserLoaded(refresh);
      userManager.events.removeUserUnloaded(clear);
    };
  }, [
    source,
    unavailable,
  ]);

  useLayoutEffect(() => {
    const target = element.current;
    if (!target || (showImmediately && role === 'Logo')) return;
    const measure = () => setWidth(target.getBoundingClientRect().width || 200);
    if (!showImmediately) measure();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    resize?.observe(target);
    return () => resize?.disconnect();
  }, [
    role,
    showImmediately,
  ]);

  useEffect(() => {
    const target = element.current;
    if (!target) return;
    const intersection =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
          });
    intersection?.observe(target);
    return () => intersection?.disconnect();
  }, []);

  useEffect(() => {
    if (role === 'Backdrop' || !source || !directSettled || account === undefined) return;
    if (!shouldCache) return;
    if (!cacheKey || !account) {
      if (directFailed) reportError();
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void loadRecentArtwork(source, cacheKey, controller.signal)
      .then((blob) => {
        // Warm the cache after the direct load. Only display a cached copy when it failed.
        if (controller.signal.aborted || !directFailed) return;
        if (!blob) {
          reportError();
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setCachedImage({
          key: cacheKey,
          url: objectUrl,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted && directFailed) reportError();
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [
    source,
    cacheKey,
    account,
    shouldCache,
    role,
    directSettled,
    directFailed,
  ]);

  const url = directFailed ? (cachedImage?.key === cacheKey ? cachedImage.url : null) : source;
  const ready = url !== null && loaded?.requestKey === requestKey && loaded?.url === url;
  const showImage = url !== null && (ready || showImmediately);
  const missingArtwork = !source || (directFailed && !ready);
  // A full cover loading behind a missing-artwork monogram reads as broken art, so it waits on a plain surface.
  const fullImagePending = fullImagePosition !== undefined && !missingArtwork && !showImage;
  useEffect(() => {
    const target = image.current;
    if (!showImmediately || role === 'Backdrop' || !url || !target) return;
    // A JSX onLoad opts the image out of React's transition decoding. Track it for the cache directly.
    const recordLoad = () =>
      setLoaded({
        requestKey,
        url,
      });
    if (target.complete && target.naturalWidth > 0) recordLoad();
    else target.addEventListener('load', recordLoad);
    return () => target.removeEventListener('load', recordLoad);
  }, [
    showImmediately,
    role,
    requestKey,
    url,
  ]);
  const srcSet =
    role === 'Backdrop'
      ? artwork
          ?.find((item) => item.role === role)
          ?.variants.filter(
            (item) => item.name.toLowerCase() !== 'original' && item.width > 0 && item.height > 0,
          )
          .flatMap((item) => {
            const safe = artworkDeliveryUrl(item.url, consumerServerOrigin());
            return safe
              ? [
                  `${safe} ${item.width}w`,
                ]
              : [];
          })
          .join(', ')
      : undefined;
  return (
    <div
      ref={element}
      data-artwork-missing={missingArtwork || undefined}
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: artworkAspectRatios[role],
        overflow: 'hidden',
        backgroundColor: fullImagePending ? 'var(--romd-portal-surface)' : undefined,
        ...style,
      }}
    >
      {fallback && (
        <div
          style={{
            position: role === 'Logo' ? 'relative' : 'absolute',
            minHeight: role === 'Logo' ? 'inherit' : undefined,
            visibility:
              ((role === 'Logo' || fullImagePosition) && showImage) || fullImagePending
                ? 'hidden'
                : undefined,
            inset: 0,
            display: 'grid',
            placeItems:
              role === 'Logo' ? 'var(--romd-logo-fallback-alignment, center start)' : 'center',
          }}
        >
          {fallback}
        </div>
      )}
      {fillGaps && ready && url && (
        <div
          aria-hidden
          className="romd-poster-mat"
          style={{
            backgroundImage: `url("${url}")`,
          }}
        />
      )}
      {url && (
        <img
          ref={image}
          className={role === 'Logo' ? undefined : 'romd-artwork-image'}
          src={url}
          alt={alt}
          srcSet={srcSet || undefined}
          sizes={srcSet ? '100vw' : undefined}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : undefined}
          decoding="async"
          onLoad={
            showImmediately
              ? undefined
              : () => {
                  setLoaded({
                    requestKey,
                    url,
                  });
                  onReady?.();
                }
          }
          onError={() => {
            if (directFailed) setCachedImage(null);
            else setFailedRequest(requestKey);
            if (directFailed || role === 'Backdrop') onError?.();
          }}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            opacity: showImage ? 1 : 0,
            visibility: role === 'Logo' && !showImage ? 'hidden' : undefined,
            ...(fullImagePosition
              ? {
                  objectFit: 'contain',
                  objectPosition: fullImagePosition,
                }
              : artworkObjectStyle(role, selected)),
          }}
        />
      )}
      {missingArtwork && missingArtworkLabel}
    </div>
  );
}
