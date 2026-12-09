import type { ConsumerTitleDetail } from '../types/consumerTitle';
import { type ArtworkRole, artworkDeliveryUrl, selectArtwork } from './artwork';

export interface GalleryImage {
  group: 'Screenshots' | 'Artwork';
  label: string;
  url: string;
  thumbnail: string;
}

const mediaLabels: Record<string, string> = {
  screenshot: 'Screenshot',
  titlescreen: 'Title screen',
  cover: 'Cover',
  box3d: '3D box',
  banner: 'Banner',
  logo: 'Logo',
  background: 'Background',
};

const artworkRoles: ReadonlyArray<
  [
    ArtworkRole,
    string,
  ]
> = [
  [
    'Poster',
    'Cover',
  ],
  [
    'Hero',
    'Banner',
  ],
  [
    'Logo',
    'Logo',
  ],
  [
    'Backdrop',
    'Background',
  ],
];

export function buildTitleGallery(
  title: Pick<ConsumerTitleDetail, 'artwork' | 'media'>,
  origin: string,
) {
  const images: GalleryImage[] = [];
  const seen = new Set<string>();
  function add(image: GalleryImage, aliases: string[] = []) {
    const keys = [
      image.url,
      ...aliases,
    ];
    const duplicate = keys.some((key) => seen.has(key));
    for (const key of keys) seen.add(key);
    if (!duplicate) images.push(image);
  }

  // Keep a gameplay shot in Screenshots even when another role uses the same file.
  const media = title.media.flatMap((item) => {
    const type = item.type.toLowerCase();
    const label = mediaLabels[type];
    const url = artworkDeliveryUrl(item.url, origin);
    if (!label || !url) return [];
    const group = type === 'screenshot' || type === 'titlescreen' ? 'Screenshots' : 'Artwork';
    return [
      {
        group,
        label,
        url,
        thumbnail: url,
      } satisfies GalleryImage,
    ];
  });
  for (const item of media) {
    if (item.group === 'Screenshots') add(item);
  }

  for (const [role, label] of artworkRoles) {
    const art = title.artwork?.find((item) => item.role === role);
    if (!art) continue;
    const url = artworkDeliveryUrl(art.url, origin);
    if (!url) continue;
    const variant = selectArtwork(
      [
        art,
      ],
      role,
      288,
      window.devicePixelRatio,
    );
    const thumbnail = artworkDeliveryUrl(variant?.url, origin) ?? url;
    const aliases: string[] = [];
    if (art.assetId) aliases.push(`asset:${art.assetId}`);
    if (art.contentVersion) aliases.push(`content:${art.contentVersion}`);
    for (const variant of art.variants) {
      aliases.push(`content:${variant.contentVersion}`);
      const variantUrl = artworkDeliveryUrl(variant.url, origin);
      if (variantUrl) aliases.push(variantUrl);
    }
    add(
      {
        group: 'Artwork',
        label,
        url,
        thumbnail,
      },
      aliases,
    );
  }
  for (const item of media) {
    if (item.group === 'Artwork') add(item);
  }
  return images;
}
