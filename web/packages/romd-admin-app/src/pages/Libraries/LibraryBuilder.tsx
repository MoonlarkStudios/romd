import {
  Alert,
  Anchor,
  Badge,
  Group,
  MultiSelect,
  Select,
  Stack,
  Switch,
  Text,
  Title,
} from '@mantine/core';
import { Link } from 'react-router';
import { useCatalogFilterFacets } from '../../hooks/api/useLibraryManagement';
import { usePlatforms } from '../../hooks/api/usePlatforms';
import { BundlePicker } from './BundlePicker';
import { CollectionSources } from './CollectionSources';
import classes from './Libraries.module.css';
import { type LibraryFormState, TitleOverridePicker } from './libraryForm';
import { type UnknownMetadataPolicyValue, unknownMetadataPolicyOptions } from './libraryOptions';

type Fields = {
  value: LibraryFormState;
  onChange: (patch: Partial<LibraryFormState>) => void;
  currentId?: string;
  shelves?: string[] | null;
  variant?: 'sources' | 'limits';
  dirty?: boolean;
  eligible?: Record<string, number> | null;
  libraryName?: string;
};

export function hasInclusions(form: LibraryFormState) {
  return (
    form.includeAllTrackedGames ||
    form.includeMatchingGames ||
    form.includeTitleIds.length > 0 ||
    form.sourceCollectionIds.length > 0 ||
    form.bundles.length > 0 ||
    form.libraryInputs.some((i) => i.role === 'Include')
  );
}

export function LibraryBuilder(props: Fields) {
  const { value: f, onChange: change, shelves } = props;
  const systems = usePlatforms();
  const facets = useCatalogFilterFacets();
  const platforms = (systems.data ?? []).map((p) => ({
    value: p.key,
    label: p.name,
  }));
  const genres = (facets.data?.genres ?? []).map((g) => ({
    value: g.value,
    label: g.value,
  }));
  const limits = (
    <>
      <div>
        <Title
          order={3}
          className={classes.sectionHeading}
        >
          Audience limits
        </Title>
        <Text
          size="sm"
          c="dimmed"
        >
          {f.titleSelectionMode === 'Rules'
            ? 'Existing individual additions bypass genre limits.'
            : 'Applies to every source, including individual additions.'}
        </Text>
      </div>
      <MultiSelect
        label="Allowed systems"
        searchable
        clearable
        placeholder="All systems"
        data={platforms}
        value={f.allowedSystemKeys}
        onChange={(ids) =>
          change({
            allowedSystemKeys: ids,
          })
        }
      />
      <MultiSelect
        label="Allowed genres"
        searchable
        clearable
        placeholder="All genres"
        data={genres}
        value={f.allowedGenres}
        onChange={(values) =>
          change({
            allowedGenres: values,
          })
        }
      />
      {!!f.allowedGenres.length && (
        <Select
          label="When a genre is unknown"
          data={unknownMetadataPolicyOptions}
          allowDeselect={false}
          value={f.unknownGenrePolicy}
          onChange={(v) => {
            if (v)
              change({
                unknownGenrePolicy: v as UnknownMetadataPolicyValue,
              });
          }}
        />
      )}
    </>
  );
  if (props.variant === 'limits') return limits;
  const tracked = (
    <Switch
      label="All tracked games"
      checked={f.includeAllTrackedGames}
      description="Add every tracked game to the draft, including games you track later. Audience limits still apply."
      onChange={(e) =>
        change({
          includeAllTrackedGames: e.currentTarget.checked,
        })
      }
    />
  );

  const compact = props.variant === 'sources';
  return (
    <Stack gap="md">
      {!compact && (
        <Group
          gap="xs"
          aria-live="polite"
        >
          <Badge variant="light">
            {f.includeUntrackedTitles ? 'Untracked included' : 'Tracked only'}
          </Badge>
          <Badge variant="light">
            {f.maxMinimumAge === 'none' ? 'No age limit' : `Age ${f.maxMinimumAge} and under`}
          </Badge>
          {!f.showMissingGames && <Badge variant="light">Owned only</Badge>}
        </Group>
      )}
      <div>
        <Title
          order={compact ? 2 : 3}
          className={classes.sectionHeading}
        >
          {compact ? 'Game sources' : 'Include games from'}
        </Title>
        <Text
          size="sm"
          c="dimmed"
          mt={4}
        >
          Combine collections and bundles. Overlapping games count once.
        </Text>
      </div>
      {compact ? (
        <BundlePicker
          bundles={f.bundles}
          onChange={(bundles) =>
            change({
              bundles,
            })
          }
          onUnpack={(bundle) =>
            change({
              bundles: f.bundles.filter((item) => item.id !== bundle.id),
              sourceCollectionIds: [
                ...new Set([
                  ...f.sourceCollectionIds,
                  ...bundle.collectionIds,
                ]),
              ],
            })
          }
        />
      ) : (
        <Text size="sm">
          {f.bundles.length > 0 &&
            `Linked bundles · ${f.bundles.map((bundle) => bundle.name).join(', ')}. `}
          {props.currentId && !props.dirty ? (
            <Anchor
              component={Link}
              to={`/libraries/${props.currentId}?tab=sources`}
              size="sm"
            >
              Manage bundles in Composition
            </Anchor>
          ) : (
            'Save this draft to manage bundles in Composition.'
          )}
        </Text>
      )}
      <CollectionSources
        bundles={f.bundles}
        value={f.sourceCollectionIds}
        libraryId={compact ? props.currentId : undefined}
        libraryName={props.libraryName}
        dirty={props.dirty}
        inheriting={f.inheritCollections}
        eligible={props.eligible}
        shelves={shelves}
        unavailable={[
          ...f.requiredCollectionIds,
          ...f.excludedCollectionIds,
        ]}
        onChange={(sourceCollectionIds) =>
          change({
            sourceCollectionIds,
          })
        }
      />
      {tracked}
      {(f.includeMatchingGames ||
        !!f.requiredCollectionIds.length ||
        !!f.excludedCollectionIds.length) && (
        <Alert
          color="orange"
          title="Existing game filters still apply"
        >
          {f.includeMatchingGames && (
            <Text size="sm">
              Automatically includes {f.matchingSystemKeys.join(', ') || 'all systems'} ·{' '}
              {f.matchingGenres.join(', ') || 'all genres'} before audience limits.
            </Text>
          )}
          {(!!f.requiredCollectionIds.length || !!f.excludedCollectionIds.length) && (
            <Text size="sm">
              {f.requiredCollectionIds.length} required collections ·{' '}
              {f.excludedCollectionIds.length} excluded collections
            </Text>
          )}
          <Text size="sm">Use Dynamic collections for new filters.</Text>
        </Alert>
      )}
      {!compact && (
        <>
          <TitleOverridePicker
            label="Include specific games"
            value={f.includeTitleIds}
            excludeIds={f.excludeTitleIds}
            localFirst
            onChange={(includeTitleIds) =>
              change({
                includeTitleIds,
              })
            }
          />
          <TitleOverridePicker
            label="Exclude specific games"
            value={f.excludeTitleIds}
            excludeIds={f.includeTitleIds}
            localFirst
            onChange={(excludeTitleIds) =>
              change({
                excludeTitleIds,
              })
            }
          />
          {!hasInclusions(f) && (
            <Text
              size="sm"
              role="status"
            >
              No games selected. Limits alone cannot add games.
            </Text>
          )}
          {limits}
        </>
      )}
    </Stack>
  );
}
