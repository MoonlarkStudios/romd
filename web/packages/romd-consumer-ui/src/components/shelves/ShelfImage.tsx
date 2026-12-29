import {
  type CSSProperties,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  type ArtworkRole,
  artworkAspectRatios,
  artworkObjectStyle,
} from '../../artwork/artworkCrop';
import { artworkDeliveryUrl, selectArtwork } from '../../artwork/delivery';
import { AssetOriginContext } from '../../assetOrigin';
import { ArtworkFallback } from './ArtworkFallback';
import type { ShelfGame } from './shelves';

export interface PosterProps {
  fullImagePosition: 'center' | 'center bottom';
  fillGaps?: boolean;
  style: CSSProperties;
  fallback: ReactNode;
}

/** Inert device art uses the same delivery variants, fit, focal point and fallback as the consumer. */
export function ShelfImage({
  game,
  artworkRole: role = 'Poster',
  fullImagePosition,
  fillGaps,
  fallback,
  style,
  onError,
}: Partial<PosterProps> & {
  game: ShelfGame;
  artworkRole?: ArtworkRole;
  onError?: () => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [failed, setFailed] = useState<string>();
  const origin = useContext(AssetOriginContext) ?? window.location.origin;
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    // offsetWidth is the simulated device width before DeviceFrame scaling.
    const update = () => setWidth(element.offsetWidth || 200);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const selected = selectArtwork(game.artwork, role, width, window.devicePixelRatio);
  const path = role === 'Poster' && game.artwork === undefined ? game.coverUrl : selected?.url;
  const url = width ? artworkDeliveryUrl(path, origin) : null;
  const missing = !url || failed === url;
  const reportFailure = useEffectEvent(() => onError?.());
  // A rejected delivery path has no <img> to trigger the next spotlight fallback.
  useEffect(() => {
    if (width && path && !url) reportFailure();
  }, [
    width,
    path,
    url,
  ]);
  return (
    <div
      ref={frame}
      data-artwork-missing={missing || undefined}
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: artworkAspectRatios[role],
        overflow: 'hidden',
        ...style,
      }}
    >
      {missing ? (
        (fallback ?? (role === 'Poster' && <ArtworkFallback name={game.name} />))
      ) : (
        <>
          {fillGaps && (
            <div
              className="romd-poster-mat"
              aria-hidden
              style={{
                backgroundImage: `url("${url}")`,
              }}
            />
          )}
          <img
            src={url}
            alt=""
            loading={role === 'Poster' ? 'lazy' : 'eager'}
            onError={() => {
              setFailed(url);
              onError?.();
            }}
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              ...(fullImagePosition
                ? {
                    objectFit: 'contain',
                    objectPosition: fullImagePosition,
                  }
                : artworkObjectStyle(role, selected)),
            }}
          />
        </>
      )}
    </div>
  );
}
