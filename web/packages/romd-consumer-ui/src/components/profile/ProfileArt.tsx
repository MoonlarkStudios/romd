import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { useAssetUrl } from '../../assetOrigin';
import { paintLandscape, sceneHeight, sceneWidth } from './profileLandscape';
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

export function ProfileArtworkImage({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  const url = useAssetUrl(src);
  return failed ? null : (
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
  return (
    <span
      className="romd-profile-avatar"
      aria-hidden="true"
    >
      {art.assetHash ? (
        <ProfileArtworkImage
          key={art.assetHash}
          src={`/api/assets/${art.assetHash}`}
        />
      ) : (
        <Sprite
          name={art.builtInKey}
          color={color}
        />
      )}
    </span>
  );
}

function Landscape({ scene, color }: { scene: string; color: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) paintLandscape(ctx, scene, color);
  }, [
    scene,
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
  const scene = backdrop?.builtInKey;
  return (
    <span
      className="romd-profile-portrait"
      data-backdrop={backdrop?.builtInKey}
      style={profileAccentStyle(color)}
    >
      {!backdropUrl && (scene === 'stars' || scene === 'afterglow' || scene === 'grid') && (
        <Landscape
          scene={scene}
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
