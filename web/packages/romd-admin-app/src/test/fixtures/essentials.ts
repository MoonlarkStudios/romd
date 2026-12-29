import type {
  LibraryPreviewStats,
  LibraryPreviewTitle,
  ListLibraryPreviewTitlesData,
  PageOfLibraryPreviewTitle,
  ResolvedArtwork,
} from '@romd/admin-api-client';

// Synthetic counterpart to EssentialsLibraryEndpointsTests. The 68th title is outside all shelves.
export type EssentialsStage = 'draft' | 'published' | 'swap' | 'emptyShelf' | 'sixFeatured';
const ten = (start: number) =>
  Array.from(
    {
      length: 10,
    },
    (_, i) => i + start,
  );
const shelves = [
  ten(1),
  [
    17,
    ...ten(8).slice(0, 9),
  ],
  ten(16),
  ten(24),
  ten(32),
  ten(40),
  ten(48),
  ten(58),
];
const titleId = (n: number) => `T${String(n).padStart(2, '0')}`;
const inDraft = (n: number, stage: EssentialsStage) =>
  stage === 'swap' ? n !== 11 : n <= (stage === 'emptyShelf' ? 57 : 67);

export function essentialsStats(stage: EssentialsStage = 'draft'): LibraryPreviewStats {
  const published = stage !== 'draft';
  const count = stage === 'emptyShelf' ? 57 : 67;
  return {
    observationId: `essentials-${stage}`,
    checkedAt: '2026-10-10T10:30:00Z',
    publishedAt: published ? '2026-10-10T10:00:00Z' : null,
    liveCount: published ? 67 : null,
    draft: {
      selectedCount: count,
      visibleCount: count,
      playableCount: count,
      incompleteCount: 0,
      untrackedCount: 0,
      hiddenCount: 0,
      hiddenReasons: [],
      uncoveredCount: stage === 'swap' ? 1 : 0,
      overlapCount: 13,
      addedCount: !published ? 67 : stage === 'swap' ? 1 : 0,
      removedCount: stage === 'emptyShelf' ? 10 : stage === 'swap' ? 1 : 0,
      emptyCollectionCount: stage === 'emptyShelf' ? 1 : 0,
      visibleFeaturedCount: stage === 'emptyShelf' ? 4 : stage === 'sixFeatured' ? 6 : 5,
      newlyVisibleCollectionCount: published ? 0 : 8,
      emptiedCollectionCount: stage === 'emptyShelf' ? 1 : 0,
    },
    collections: shelves.map((ids, i) => {
      const collectionId = String.fromCharCode(65 + i);
      return {
        collectionId,
        name:
          [
            'First Picks',
            'Family Night',
          ][i] ?? collectionId,
        description: null,
        coverUrl: `/media/${titleId(ids[0])}`,
        sortOrder: i,
        isFeatured:
          'ABDFH'.includes(collectionId) || (stage === 'sixFeatured' && collectionId === 'C'),
        totalCount: 10,
        liveCount: published ? 10 : null,
        draftCount: ids.filter((n) => inDraft(n, stage)).length,
      };
    }),
  };
}

const artwork: ResolvedArtwork[] = [
  'Poster',
  'Hero',
  'Logo',
  'Backdrop',
].map((role) => ({
  role,
  assetId: role,
  contentVersion: 'v1',
  url: `/artwork/T17/${role}/v1`,
  width: null,
  height: null,
  originalHeight: null,
  originalWidth: null,
  fit: role === 'Logo' ? 'Contain' : 'Cover',
  fallbackReason: 'None',
  variants: [],
  focalX: 35,
  focalY: 60,
}));

export function essentialsPage(
  query: NonNullable<ListLibraryPreviewTitlesData['query']>,
  stage: EssentialsStage = 'draft',
): PageOfLibraryPreviewTitle {
  const ids = query.collectionId
    ? (shelves[query.collectionId.charCodeAt(0) - 65] ?? [])
    : Array.from(
        {
          length: 68,
        },
        (_, i) => i + 1,
      );
  const titles = ids
    .map((n): LibraryPreviewTitle => {
      const id = titleId(n);
      const selected = inDraft(n, stage);
      const platformName = n % 2 ? 'Arcade' : 'Console';
      return {
        id,
        name: id,
        platformName,
        system: {
          key: platformName.toLowerCase(),
          name: platformName,
          compactLabel: platformName,
        },
        coverUrl: n === 11 ? null : n === 17 ? artwork[0].url : `/media/${id}`,
        artwork:
          n === 17
            ? artwork
            : n === 11
              ? []
              : [
                  {
                    ...artwork[0],
                    assetId: id,
                    url: `/media/${id}`,
                    focalX: 50,
                    focalY: 50,
                  },
                ],
        isPublished: stage !== 'draft' && n <= 67,
        isTracked: true,
        isSelected: selected,
        isEligible: selected,
        isOwned: true,
        isPlayable: true,
        reason: selected ? null : 'NotInIncludeList',
        attachedCollectionCount: shelves.filter((s) => s.includes(n)).length,
      };
    })
    .filter((t) => {
      if (query.query && !t.name.toLowerCase().includes(query.query.toLowerCase())) return false;
      if (query.reason && t.reason !== query.reason) return false;
      switch (query.view) {
        case 'Selected':
        case 'Draft':
        case 'Playable':
          return t.isSelected;
        case 'Live':
        case undefined:
          return t.isPublished;
        case 'HiddenOnShelf':
          return !t.isSelected;
        case 'Added':
          return !t.isPublished && t.isSelected;
        case 'Removed':
          return t.isPublished && !t.isSelected;
        case 'Uncovered':
          return t.isSelected && !t.attachedCollectionCount;
        case 'Overlap':
          return t.isSelected && t.attachedCollectionCount === 2;
        default:
          return false;
      }
    });
  const start = Number(query.cursor ?? 0);
  const end = start + (query.limit ?? 24);
  return {
    items: titles.slice(start, end),
    hasNextPage: end < titles.length,
    nextCursor: end < titles.length ? String(end) : null,
  };
}
