import { ActionIcon, Button, Group, Stack, Text } from '@mantine/core';
import type {
  CatalogTitle,
  Library,
  LibraryConfiguration,
  RatingBasisSelection,
  RatingBoard,
} from '@romd/admin-api-client';
import { IconX } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { gamePosterUrl } from '../../components/artworkPresentation';
import { GameCover } from '../../components/GameCover';
import { TitleSearchSelect } from '../../components/TitleSearchSelect';
import {
  type TitlePickerGame,
  titleLookupKeys,
  usePickedGameMap,
} from '../../hooks/api/useLibraryManagement';
import classes from './Libraries.module.css';
import type { SourceSettings } from './LibrarySource';
import {
  defaultContentRatingPolicy,
  defaultLibraryConfiguration,
  type MaxMinimumAgeValue,
  maxMinimumAgeOptions,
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
  return maxMinimumAgeOptions.some((option) => option.value === value);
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

export function TitleOverridePicker({
  label,
  description,
  value,
  onChange,
  excludeIds = [],
  localFirst,
  withinPortal,
}: {
  label: string;
  description?: string;
  value: string[];
  onChange: (ids: string[]) => void;
  excludeIds?: string[];
  localFirst?: boolean;
  withinPortal?: boolean;
}) {
  // Only resolve the visible picks. A library can contain tens of thousands of IDs.
  const pageSize = 6;
  const [page, setPage] = useState<number>();
  const last = Math.max(0, Math.ceil(value.length / pageSize) - 1);
  const current = Math.min(page ?? last, last);
  const open = value.length <= pageSize || page !== undefined;
  const start = current * pageSize;
  const visible = open ? value.slice(start, start + pageSize) : [];
  const games = usePickedGameMap(visible);
  const queryClient = useQueryClient();

  const handleAdd = (titleId: string | null, title: CatalogTitle | null) => {
    if (!titleId || value.includes(titleId)) {
      return;
    }

    if (title) {
      queryClient.setQueryData<TitlePickerGame>(titleLookupKeys.detail(titleId), {
        id: titleId,
        name: title.name,
        posterUrl: gamePosterUrl(title.artwork),
      });
    }

    setPage(Math.floor(value.length / pageSize));
    onChange([
      ...value,
      titleId,
    ]);
  };

  const handleRemove = (titleId: string) => {
    onChange(value.filter((id) => id !== titleId));
  };

  return (
    <Stack gap="xs">
      <TitleSearchSelect
        value={null}
        onChange={handleAdd}
        label={label}
        placeholder="Search by title…"
        clearAfterSelect
        localFirst={localFirst}
        withinPortal={withinPortal}
        excludeIds={[
          ...excludeIds,
          ...value,
        ]}
      />
      {description && (
        <Text
          size="xs"
          c="dimmed"
        >
          {description}
        </Text>
      )}
      {value.length > pageSize && (
        <Group
          gap="xs"
          justify="space-between"
        >
          <Text
            size="sm"
            fw={600}
          >
            {value.length.toLocaleString()} selected
          </Text>
          <Button
            type="button"
            size="compact-sm"
            variant="subtle"
            onClick={() => setPage(open ? undefined : 0)}
          >
            {open ? 'Hide picks' : 'Show picks'}
          </Button>
        </Group>
      )}
      {visible.length > 0 && (
        <ul
          className={classes.pickedGames}
          aria-label={`${label} selection`}
        >
          {visible.map((titleId) => {
            const game = games.get(titleId);
            const name = game?.name ?? titleId;
            return (
              <Group
                component="li"
                key={titleId}
                gap="sm"
                wrap="nowrap"
              >
                <GameCover url={game?.posterUrl} />
                <Text
                  size="sm"
                  lineClamp={2}
                  flex={1}
                >
                  {name}
                </Text>
                <ActionIcon
                  aria-label={`Remove ${name}`}
                  variant="subtle"
                  color="gray"
                  onClick={() => handleRemove(titleId)}
                >
                  <IconX size={16} />
                </ActionIcon>
              </Group>
            );
          })}
        </ul>
      )}
      {open && last > 0 && (
        <Group
          justify="space-between"
          gap={4}
        >
          <Button
            type="button"
            size="compact-xs"
            variant="default"
            disabled={!current}
            onClick={() => setPage(current - 1)}
          >
            Previous
          </Button>
          <Text size="xs">
            {(start + 1).toLocaleString()}–{(start + visible.length).toLocaleString()}
          </Text>
          <Button
            type="button"
            size="compact-xs"
            variant="default"
            disabled={current === last}
            onClick={() => setPage(current + 1)}
          >
            Next
          </Button>
        </Group>
      )}
    </Stack>
  );
}
