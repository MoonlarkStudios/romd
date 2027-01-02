import { MultiSelect, Select, Text, Title } from '@mantine/core';
import { useCatalogFilterFacets } from '../../hooks/api/useLibraryManagement';
import { usePlatforms } from '../../hooks/api/usePlatforms';
import classes from './Libraries.module.css';
import type { LibraryFormState } from './libraryForm';
import { type UnknownMetadataPolicyValue, unknownMetadataPolicyOptions } from './libraryOptions';

export function AudienceLimits({
  value: f,
  onChange: change,
}: {
  value: LibraryFormState;
  onChange: (patch: Partial<LibraryFormState>) => void;
}) {
  const systems = usePlatforms();
  const facets = useCatalogFilterFacets();
  return (
    <>
      <div>
        <Title
          order={2}
          className={classes.sectionHeading}
        >
          Audience limits
        </Title>
        <Text
          size="sm"
          c="dimmed"
        >
          Applied to every collection in this library. Individually allowed games bypass these
          limits.
        </Text>
      </div>
      <MultiSelect
        label="Allowed systems"
        searchable
        clearable
        placeholder="All systems"
        data={(systems.data ?? []).map((p) => ({
          value: p.key,
          label: p.name,
        }))}
        value={f.allowedSystemKeys}
        onChange={(allowedSystemKeys) =>
          change({
            allowedSystemKeys,
          })
        }
      />
      <MultiSelect
        label="Allowed genres"
        searchable
        clearable
        placeholder="All genres"
        data={(facets.data?.genres ?? []).map((g) => g.value)}
        value={f.allowedGenres}
        onChange={(allowedGenres) =>
          change({
            allowedGenres,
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
}
