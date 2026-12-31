import type {
  LibraryConfiguration,
  LibraryTitleSelectionMode,
  UnknownMetadataPolicy,
} from '@romd/admin-api-client';

export type MaxMinimumAgeValue = `${number}` | 'none';
export type UnknownMetadataPolicyValue = UnknownMetadataPolicy;
export type TitleSelectionModeValue = LibraryTitleSelectionMode;
export type ConfigurationState = 'Valid' | 'Invalid' | 'RequiresMigration';

export const titleSelectionModeOptions: {
  value: TitleSelectionModeValue;
  label: string;
}[] = [
  {
    value: 'Rules',
    label: 'Rule-based',
  },
  {
    value: 'IncludeOnly',
    label: 'Handpick games',
  },
  {
    value: 'Builder',
    label: 'Library builder',
  },
];

export const maxMinimumAgeOptions = [
  ...Array.from(
    {
      length: 19,
    },
    (_, age) => ({
      value: String(age),
      label: `${age}+`,
    }),
  ),
  {
    value: 'none',
    label: 'No ceiling',
  },
];

export const unknownMetadataPolicyOptions: {
  value: UnknownMetadataPolicyValue;
  label: string;
}[] = [
  {
    value: 'Allow',
    label: 'Show',
  },
  {
    value: 'Hide',
    label: 'Hide',
  },
  {
    value: 'NeedsReview',
    label: 'Flag for review',
  },
];

export const defaultContentRatingPolicy: NonNullable<LibraryConfiguration['contentRatingPolicy']> =
  {
    basisSelection: 'Strictest',
    boardPreference: [
      'Esrb',
      'Pegi',
      'Cero',
      'Usk',
      'Grac',
      'ClassInd',
      'Acb',
    ],
    maxMinimumAge: 18,
    allowRefusedClassification: false,
    unknownRatingPolicy: 'NeedsReview',
  };

export const defaultLibraryConfiguration: Required<LibraryConfiguration> = {
  titleSelectionMode: 'Rules',
  sourceCollectionIds: [],
  bundles: [],
  excludedCollectionIds: [],
  requiredCollectionIds: [],
  libraryInputs: [],
  includeAllTrackedGames: false,
  includeAllTitles: false,
  shelves: [],
  includeMatchingGames: false,
  matchingSystemKeys: [],
  matchingGenres: [],
  sourceLibraryId: null,
  sourceMode: 'Published',
  inheritCollections: false,
  allowedSystemKeys: [],
  excludedDatIds: [],
  contentRatingPolicy: defaultContentRatingPolicy,
  allowedGenres: [],
  unknownGenrePolicy: 'Allow',
  showMissingGames: false,
  includeUntrackedTitles: false,
  includeTitleIds: [],
  excludeTitleIds: [],
  selectedDiscSetIds: [],
};

export const allTitlesLibraryConfiguration: LibraryConfiguration = {
  ...defaultLibraryConfiguration,
  includeUntrackedTitles: true,
  contentRatingPolicy: {
    ...defaultContentRatingPolicy,
    maxMinimumAge: null,
    allowRefusedClassification: true,
    unknownRatingPolicy: 'Allow',
  },
};

export function getTitleSelectionModeLabel(value: string | null | undefined): string {
  return (
    titleSelectionModeOptions.find((option) => option.value === String(value))?.label ?? 'Unknown'
  );
}

export function getMaxMinimumAgeLabel(value: string | number | null | undefined): string {
  return (
    maxMinimumAgeOptions.find((option) => option.value === String(value ?? 'none'))?.label ??
    'Unknown'
  );
}

export function getUnknownMetadataPolicyLabel(value: string | null | undefined): string {
  return (
    unknownMetadataPolicyOptions.find((option) => option.value === String(value))?.label ??
    'Unknown'
  );
}

export function getConfigurationStateColor(state: string): string {
  if (state === 'Valid') {
    return 'green';
  }

  if (state === 'Invalid') {
    return 'red';
  }

  if (state === 'RequiresMigration') {
    return 'yellow';
  }

  return 'gray';
}

export function isConfigurationState(value: string): value is ConfigurationState {
  return value === 'Valid' || value === 'Invalid' || value === 'RequiresMigration';
}
