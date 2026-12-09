import type { ConsumerMediaRef, ConsumerRelease } from '@romd/consumer-api-client';

export function getMediaByType(media: ConsumerMediaRef[], types: string[]): ConsumerMediaRef[] {
  const normalizedTypes = types.map((type) => type.toLowerCase());

  return media.filter((item) => normalizedTypes.includes(item.type.toLowerCase()));
}

export function getPreferredMedia(
  media: ConsumerMediaRef[],
  types: string[],
): ConsumerMediaRef | null {
  const typedMedia = getMediaByType(media, types);

  return (
    typedMedia.find((item) => item.isPrimary) ??
    typedMedia[0] ??
    media.find((item) => item.isPrimary) ??
    media[0] ??
    null
  );
}

export function formatList(values: readonly string[], fallback = 'Unspecified'): string {
  return values.length > 0 ? values.join(', ') : fallback;
}

export function releaseVersionName(release: ConsumerRelease): string {
  return [
    formatList(release.regions, release.name),
    release.revision,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function releaseVersionCaption(
  selected: ConsumerRelease,
  releases: ConsumerRelease[],
): string {
  const name = releaseVersionName(selected);
  const sharesName = releases.some(
    (release) => release.id !== selected.id && releaseVersionName(release) === name,
  );
  return sharesName ? `${name} · ${formatList(selected.languages, 'Language unspecified')}` : name;
}
