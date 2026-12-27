import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { useAssetUrl } from '../../assetOrigin';
import { type BackdropPainter, backdropPainter } from './profileBackdrops';
import { sceneHeight, sceneWidth } from './profileLandscape';
import { spritePalette, spriteSize, sprites } from './profileSprites';

interface ProfileArt {
  builtInKey: string | null;
  assetHash: string | null;
}

export function profileAccentStyle(accent: string): CSSProperties {
  const style: CSSProperties & {
    '--profile-accent': string;
  } = {
    '--profile-accent': accent,
  };
  return style;
}

export function ProfileArtworkImage({
  src,
  fallback = null,
}: {
  src: string;
  fallback?: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const url = useAssetUrl(src);
  return failed ? (
    fallback
  ) : (
    <img
      src={url}
      alt=""
      onError={() => setFailed(true)}
    />
  );
}

function Sprite({ name, color }: { name: string | null; color: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;

    const pixels = name && Object.hasOwn(sprites, name) ? sprites[name] : sprites.otter;
    const palette = spritePalette(color);
    context.clearRect(0, 0, spriteSize, spriteSize);
    pixels.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        const pixel = row[x];
        if (pixel === '.') continue;
        context.fillStyle = palette[pixel];
        context.fillRect(x, y, 1, 1);
      }
    });
  }, [
    name,
    color,
  ]);

  return (
    <canvas
      ref={canvas}
      width={spriteSize}
      height={spriteSize}
    />
  );
}

export function ProfileAvatarArt({ art, color }: { art: ProfileArt; color: string }) {
  const sprite = (
    <Sprite
      name={art.builtInKey}
      color={color}
    />
  );
  return (
    <span
      className="romd-profile-avatar"
      aria-hidden="true"
    >
      {art.assetHash ? (
        <ProfileArtworkImage
          key={art.assetHash}
          src={`/api/assets/${art.assetHash}`}
          fallback={sprite}
        />
      ) : (
        sprite
      )}
    </span>
  );
}

function Backdrop({ paint, color }: { paint: BackdropPainter; color: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) paint(ctx, color);
  }, [
    paint,
    color,
  ]);
  return (
    <canvas
      aria-hidden
      ref={canvas}
      width={sceneWidth}
      height={sceneHeight}
    />
  );
}

export function ProfilePortrait({
  avatar,
  backdrop,
  color,
  avatarPreviewUrl,
  backdropPreviewUrl,
}: {
  avatar?: ProfileArt;
  backdrop?: ProfileArt;
  color: string;
  avatarPreviewUrl?: string;
  backdropPreviewUrl?: string;
}) {
  const backdropUrl =
    backdropPreviewUrl ?? (backdrop?.assetHash ? `/api/assets/${backdrop.assetHash}` : undefined);
  const paint = backdropPainter(backdrop?.builtInKey);
  return (
    <span
      className="romd-profile-portrait"
      style={profileAccentStyle(color)}
    >
      {!backdropUrl && paint && (
        <Backdrop
          paint={paint}
          color={color}
        />
      )}
      {backdropUrl && (
        <ProfileArtworkImage
          key={backdropUrl}
          src={backdropUrl}
        />
      )}
      {avatarPreviewUrl ? (
        <span
          className="romd-profile-avatar"
          aria-hidden="true"
        >
          <ProfileArtworkImage
            key={avatarPreviewUrl}
            src={avatarPreviewUrl}
          />
        </span>
      ) : (
        avatar && (
          <ProfileAvatarArt
            art={avatar}
            color={color}
          />
        )
      )}
    </span>
  );
}
