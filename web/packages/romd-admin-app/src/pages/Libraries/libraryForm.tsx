import type {
  Library,
  LibraryAttachmentRequest,
  LibraryConfiguration,
  RatingBasisSelection,
  RatingBoard,
} from '@romd/admin-api-client';
import type { SourceSettings } from './LibrarySource';
import {
  defaultContentRatingPolicy,
  defaultLibraryConfiguration,
  type MaxMinimumAgeValue,
  type TitleSelectionModeValue,
  titleSelectionModeOptions,
  type UnknownMetadataPolicyValue,
  unknownMetadataPolicyOptions,
} from './libraryOptions';

export interface LibraryFormState extends SourceSettings {
  libraryInputs: NonNullable<LibraryConfiguration['libraryInputs']>;
  requiredCollectionIds: string[];
  excludedCollectionIds: string[];
  includeAllTrackedGames: boolean;
  includeAllTitles: boolean;
  shelves: LibraryAttachmentRequest[];
  includeMatchingGames: boolean;
  matchingSystemKeys: string[];
  matchingGenres: string[];
  name: string;
  isDefault: boolean;
  titleSelectionMode: TitleSelectionModeValue;
  sourceCollectionIds: string[];
  bundles: NonNullable<LibraryConfiguration['bundles']>;
  allowedSystemKeys: string[];
  excludedDatIds: string[];
  selectedDiscSetIds: string[];
  contentRatingBasisSelection: RatingBasisSelection;
  contentRatingBoardPreference: RatingBoard[];
  maxMinimumAge: MaxMinimumAgeValue;
  allowRefusedClassification: boolean;
  unknownRatingPolicy: UnknownMetadataPolicyValue;
  allowedGenres: string[];
  unknownGenrePolicy: UnknownMetadataPolicyValue;
  showMissingGames: boolean;
  includeUntrackedTitles: boolean;
  includeTitleIds: string[];
  excludeTitleIds: string[];
}

function isMaxMinimumAgeValue(value: string): value is MaxMinimumAgeValue {
  return value === 'none' || /^\d+$/.test(value);
}

function isTitleSelectionModeValue(value: string): value is TitleSelectionModeValue {
  return titleSelectionModeOptions.some((option) => option.value === value);
}

function isUnknownMetadataPolicyValue(value: string): value is UnknownMetadataPolicyValue {
  return unknownMetadataPolicyOptions.some((option) => option.value === value);
}

function normalizeMaxMinimumAge(value: string | number | null | undefined): MaxMinimumAgeValue {
  const normalized = value == null ? 'none' : String(value);
  return isMaxMinimumAgeValue(normalized) ? normalized : '18';
}

function normalizeTitleSelectionMode(value: string | null | undefined): TitleSelectionModeValue {
  const normalized = String(value ?? defaultLibraryConfiguration.titleSelectionMode);
  return isTitleSelectionModeValue(normalized) ? normalized : 'Rules';
}

function normalizeUnknownMetadataPolicy(
  value: string | null | undefined,
  fallback: UnknownMetadataPolicyValue,
): UnknownMetadataPolicyValue {
  const normalized = String(value ?? fallback);
  return isUnknownMetadataPolicyValue(normalized) ? normalized : fallback;
}

export function toFormState(library: Library | null): LibraryFormState {
  const configuration = library?.configuration ?? defaultLibraryConfiguration;
  const contentRatingPolicy = configuration.contentRatingPolicy ?? defaultContentRatingPolicy;

  return {
    sourceLibraryId: configuration.sourceLibraryId ?? null,
    sourceMode: configuration.sourceMode ?? 'Published',
    inheritCollections: configuration.inheritCollections ?? false,
    name: library?.name ?? '',
    isDefault: library?.isDefault ?? false,
    libraryInputs: configuration.libraryInputs ?? [],
    requiredCollectionIds: configuration.requiredCollectionIds ?? [],
    excludedCollectionIds: configuration.excludedCollectionIds ?? [],
    includeAllTrackedGames: configuration.includeAllTrackedGames ?? false,
    includeAllTitles: configuration.includeAllTitles ?? false,
    shelves: configuration.shelves ?? [],
    includeMatchingGames: configuration.includeMatchingGames ?? false,
    matchingSystemKeys: configuration.matchingSystemKeys ?? [],
    matchingGenres: configuration.matchingGenres ?? [],
    bundles: configuration.bundles ?? [],
    sourceCollectionIds: [
      ...(configuration.sourceCollectionIds ?? []),
    ],
    titleSelectionMode: normalizeTitleSelectionMode(configuration.titleSelectionMode),
    allowedSystemKeys: [
      ...(configuration.allowedSystemKeys ?? []),
    ],
    selectedDiscSetIds: [
      ...(configuration.selectedDiscSetIds ?? []),
    ],
    excludedDatIds: [
      ...(configuration.excludedDatIds ?? []),
    ],
    contentRatingBasisSelection:
      contentRatingPolicy.basisSelection ??
      defaultContentRatingPolicy.basisSelection ??
      'Strictest',
    contentRatingBoardPreference: [
      ...(contentRatingPolicy.boardPreference ?? defaultContentRatingPolicy.boardPreference ?? []),
    ],
    maxMinimumAge: normalizeMaxMinimumAge(contentRatingPolicy.maxMinimumAge),
    allowRefusedClassification: contentRatingPolicy.allowRefusedClassification ?? false,
    unknownRatingPolicy: normalizeUnknownMetadataPolicy(
      contentRatingPolicy.unknownRatingPolicy,
      'NeedsReview',
    ),
    allowedGenres: [
      ...(configuration.allowedGenres ?? []),
    ],
    unknownGenrePolicy: normalizeUnknownMetadataPolicy(configuration.unknownGenrePolicy, 'Allow'),
    showMissingGames: configuration.showMissingGames ?? false,
    includeUntrackedTitles: configuration.includeUntrackedTitles ?? false,
    includeTitleIds: [
      ...(configuration.includeTitleIds ?? []),
    ],
    excludeTitleIds: [
      ...(configuration.excludeTitleIds ?? []),
    ],
  };
}

export function toConfiguration(form: LibraryFormState): LibraryConfiguration {
  const source = {
    sourceLibraryId: form.sourceLibraryId,
    sourceMode: form.sourceMode,
    inheritCollections: !!form.sourceLibraryId && form.inheritCollections,
  };
  const contentRatingPolicy = {
    basisSelection: form.contentRatingBasisSelection,
    boardPreference: form.contentRatingBoardPreference,
    maxMinimumAge: form.maxMinimumAge === 'none' ? null : Number(form.maxMinimumAge),
    allowRefusedClassification: form.allowRefusedClassification,
    unknownRatingPolicy: form.unknownRatingPolicy,
  };

  const builder = form.titleSelectionMode === 'Builder';
  const picks = form.titleSelectionMode === 'IncludeOnly';
  return {
    ...defaultLibraryConfiguration,
    ...source,
    titleSelectionMode: form.titleSelectionMode,
    sourceCollectionIds: builder ? form.sourceCollectionIds : [],
    ...(builder
      ? {
          bundles: form.bundles,
          includeAllTitles: form.includeAllTitles,
          shelves: form.shelves,
          libraryInputs: form.libraryInputs,
          requiredCollectionIds: form.requiredCollectionIds,
          excludedCollectionIds: form.excludedCollectionIds,
          ...(form.includeAllTrackedGames
            ? {
                includeAllTrackedGames: true,
              }
            : {}),
          includeMatchingGames: form.includeMatchingGames,
          matchingSystemKeys: form.includeMatchingGames ? form.matchingSystemKeys : [],
          matchingGenres: form.includeMatchingGames ? form.matchingGenres : [],
        }
      : {}),
    allowedSystemKeys: picks ? [] : form.allowedSystemKeys,
    excludedDatIds: form.excludedDatIds,
    selectedDiscSetIds: form.selectedDiscSetIds,
    contentRatingPolicy,
    allowedGenres: picks ? [] : form.allowedGenres,
    unknownGenrePolicy: picks
      ? defaultLibraryConfiguration.unknownGenrePolicy
      : form.unknownGenrePolicy,
    showMissingGames: form.showMissingGames,
    includeUntrackedTitles: form.includeUntrackedTitles,
    includeTitleIds: form.includeTitleIds,
    excludeTitleIds: picks ? [] : form.excludeTitleIds,
  };
}

// Retry only edits whose starting values are still current. Remote bundle membership can
// change independently of our local skip, so carry that skip onto the latest version by ID.
export function reconcileLibraryEdit(
  before: LibraryFormState,
  edited: LibraryFormState,
  current: LibraryFormState,
): LibraryFormState | undefined {
  const next = {
    ...current,
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const field of Object.keys(before) as (keyof LibraryFormState)[]) {
    if (same(edited[field], before[field]) || same(edited[field], current[field])) continue;
    if (same(before[field], current[field])) {
      Object.assign(next, {
        [field]: edited[field],
      });
      continue;
    }
    if (field !== 'bundles') return;
    if (
      !same(
        before.bundles.map((b) => b.id),
        edited.bundles.map((b) => b.id),
      )
    )
      return;
    next.bundles = [
      ...current.bundles,
    ];
    for (const local of edited.bundles) {
      const original = before.bundles.find((b) => b.id === local.id);
      if (!original || same(original, local)) continue;
      const index = next.bundles.findIndex((b) => b.id === local.id);
      if (index < 0) return;
      const latest = next.bundles[index];
      const skipped = new Set(latest.skippedCollectionIds);
      for (const id of original.collectionIds) {
        const skip = local.skippedCollectionIds?.includes(id) ?? false;
        if (skip === (original.skippedCollectionIds?.includes(id) ?? false)) continue;
        if (!latest.collectionIds.includes(id)) return;
        if (skip) skipped.add(id);
        else skipped.delete(id);
      }
      next.bundles[index] = {
        ...latest,
        skippedCollectionIds: [
          ...skipped,
        ],
      };
    }
  }
  return next;
}
