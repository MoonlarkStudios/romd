import romdMark from '@romd/foundation/brand/romd-mark-dark.svg';
import type { ConsumerTitleDetail } from '../../types/consumerTitle';
import { ArtworkFallback } from '../library/ArtworkFallback';
import { ArtworkImage } from '../library/ArtworkImage';
import classes from './PlayerCase.module.css';

/** A boxed cover when the library has one, a cartridge with a generated label otherwise. */
export function PlayerCase({ title }: { title: ConsumerTitleDetail }) {
  // Square and landscape boxes should keep their shape. Limit how tall a
  // narrow scan can make the case, including when the viewport is short.
  const poster = title.artwork?.find((art) => art.role === 'Poster');
  const aspect =
    poster?.width && poster.height ? Math.max(2 / 3, poster.width / poster.height) : 2 / 3;
  return (
    <div
      className={classes.display}
      aria-hidden="true"
    >
      <div className={classes.case}>
        <ArtworkImage
          artwork={title.artwork}
          artworkRole="Poster"
          fullImagePosition="center"
          style={{
            aspectRatio: `var(--cartridge-aspect, ${aspect})`,
          }}
          priority
          fallback={
            <div className={classes.cartridge}>
              <div className={classes.grip} />
              <div className={classes.label}>
                <ArtworkFallback name={title.name} />
                <img
                  src={romdMark}
                  alt=""
                />
                <span className="romd-eyebrow">{title.system.compactLabel}</span>
              </div>
            </div>
          }
        />
      </div>
    </div>
  );
}
