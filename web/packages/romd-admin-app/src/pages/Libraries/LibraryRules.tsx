import {
  Accordion,
  Alert,
  Button,
  Group,
  Modal,
  MultiSelect,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import type { Library, RatingBoard } from '@romd/admin-api-client';
import { IconArrowBackUp, IconArrowLeft, IconChevronRight } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useDraft, useDraftGuard } from '../../components/Administration/DraftGuard';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useDats } from '../../hooks/api/useDats';
import { ApiClientError, useUpdateLibrary } from '../../hooks/api/useLibraryManagement';
import editor from './BundlePicker.module.css';
import { CollectionSources } from './CollectionSources';
import classes from './Libraries.module.css';
import { AudienceLimits } from './LibraryBuilder';
import { LibraryDiscSets } from './LibraryDiscSets';
import { DraftResults, draftDelta, useDraftPreview } from './LibraryGames';
import {
  type LibraryFormState,
  reconcileLibraryEdit,
  toConfiguration,
  toFormState,
} from './libraryForm';
import {
  type MaxMinimumAgeValue,
  maxMinimumAgeOptions,
  type UnknownMetadataPolicyValue,
  unknownMetadataPolicyOptions,
} from './libraryOptions';

type Props = {
  library: Library;
  onDirtyChange: (dirty: boolean) => void;
};

function useEditorGuard(dirty: boolean, saving: boolean, onDirtyChange: Props['onDirtyChange']) {
  useDraft(dirty, 'Your edits have not been saved. Stay here to finish, or discard them.', saving);
  useEffect(() => {
    onDirtyChange(dirty || saving);
  }, [
    dirty,
    saving,
    onDirtyChange,
  ]);
  useEffect(
    () => () => onDirtyChange(false),
    [
      onDirtyChange,
    ],
  );
}

function LibraryDetails({ library, onDirtyChange }: Props) {
  const [form, setForm] = useState(() => ({
    name: library.name,
    isDefault: library.isDefault,
  }));
  const update = useUpdateLibrary();
  const dirty = form.name !== library.name || form.isDefault !== library.isDefault;
  useEditorGuard(dirty, update.isPending, onDirtyChange);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm({
      ...form,
      [key]: value,
    });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!dirty || !form.name.trim() || update.isPending) return;
        update.mutate({
          libraryId: library.id,
          request: {
            name: form.name.trim(),
            isDefault: form.isDefault,
          },
        });
      }}
    >
      <Stack>
        <TextInput
          label="Library name"
          required
          maxLength={200}
          value={form.name}
          onChange={(e) => set('name', e.currentTarget.value)}
        />
        <Switch
          label="Default library"
          description="Use this audience when assigning the default library to people. Existing assignments do not change."
          checked={form.isDefault}
          onChange={(e) => set('isDefault', e.currentTarget.checked)}
        />

        {update.isError && <Alert color="red">{update.error.message}</Alert>}
        <Group justify="flex-end">
          <Button
            variant="subtle"
            disabled={!dirty || update.isPending}
            onClick={() =>
              setForm({
                name: library.name,
                isDefault: library.isDefault,
              })
            }
          >
            Reset
          </Button>
          <Button
            {...workspaceActionProps}
            type="submit"
            loading={update.isPending}
            disabled={!dirty || !form.name.trim()}
          >
            Save changes
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function Limits({
  library,
  form,
  onChange,
}: {
  library: Library;
  form: LibraryFormState;
  onChange: (form: LibraryFormState) => void;
}) {
  const dats = useDats();
  const set = <K extends keyof LibraryFormState>(key: K, value: LibraryFormState[K]) =>
    onChange({
      ...form,
      [key]: value,
    });
  return (
    <Stack
      gap="lg"
      className={classes.panel}
    >
      <AudienceLimits
        value={form}
        onChange={(patch) =>
          onChange({
            ...form,
            ...patch,
          })
        }
      />
      <Switch
        label="Include untracked titles"
        description="Allow untracked games supplied by collections. All tracked games still follows tracking."
        checked={form.includeUntrackedTitles}
        onChange={(e) => set('includeUntrackedTitles', e.currentTarget.checked)}
      />
      <div>
        <Title
          order={2}
          className={classes.sectionHeading}
        >
          Content ratings
        </Title>
        <Text
          c="dimmed"
          mt="xs"
        >
          Choose which ratings this audience can access through collections.
        </Text>
      </div>
      <Select
        label="Maximum content-rating age"
        description="The age assigned by rating boards, including ESRB. By default, the strictest available board rating is used."
        data={
          maxMinimumAgeOptions.some((o) => o.value === form.maxMinimumAge)
            ? maxMinimumAgeOptions
            : [
                ...maxMinimumAgeOptions,
                {
                  value: form.maxMinimumAge,
                  label: `${form.maxMinimumAge}+`,
                },
              ]
        }
        value={form.maxMinimumAge}
        allowDeselect={false}
        onChange={(v) => {
          if (v) set('maxMinimumAge', v as MaxMinimumAgeValue);
        }}
      />
      <Text
        size="sm"
        c="dimmed"
      >
        ESRB age equivalents are Everyone (0), Everyone 10+ (10), Teen (13), Mature (17), Adults
        Only (18). A ceiling includes lower rated ages too. Other boards can affect the result.
      </Text>
      <Select
        label="When a game has no rating"
        description="Games held for review stay hidden until their rating or your policy changes."
        data={unknownMetadataPolicyOptions}
        value={form.unknownRatingPolicy}
        allowDeselect={false}
        onChange={(v) => {
          if (v) set('unknownRatingPolicy', v as UnknownMetadataPolicyValue);
        }}
      />
      <Accordion
        variant="separated"
        radius="md"
      >
        <Accordion.Item value="ratings">
          <Accordion.Control>Rating sources and exceptions</Accordion.Control>
          <Accordion.Panel>
            <Stack>
              <Select
                label="How ratings are combined"
                data={[
                  {
                    value: 'Strictest',
                    label: 'Use the strictest rating',
                  },
                  {
                    value: 'Preferred',
                    label: 'Use the first available preferred board',
                  },
                ]}
                value={form.contentRatingBasisSelection}
                allowDeselect={false}
                onChange={(v) =>
                  set('contentRatingBasisSelection', v === 'Preferred' ? 'Preferred' : 'Strictest')
                }
              />
              {form.contentRatingBasisSelection === 'Preferred' && (
                <MultiSelect
                  label="Rating board preference"
                  description="Ordered by selection. Remove and select a board again to move it to the end."
                  data={[
                    {
                      value: 'Esrb',
                      label: 'ESRB · North America',
                    },
                    {
                      value: 'Pegi',
                      label: 'PEGI · Europe',
                    },
                    {
                      value: 'Cero',
                      label: 'CERO · Japan',
                    },
                    {
                      value: 'Usk',
                      label: 'USK · Germany',
                    },
                    {
                      value: 'Grac',
                      label: 'GRAC · South Korea',
                    },
                    {
                      value: 'ClassInd',
                      label: 'ClassInd · Brazil',
                    },
                    {
                      value: 'Acb',
                      label: 'ACB · Australia',
                    },
                  ]}
                  value={form.contentRatingBoardPreference}
                  onChange={(v) => set('contentRatingBoardPreference', v as RatingBoard[])}
                />
              )}
              <Text
                size="sm"
                c="dimmed"
              >
                {form.contentRatingBasisSelection === 'Strictest'
                  ? 'Uses the highest age across available rating boards. Board preference does not affect this mode.'
                  : 'Uses the first available rating in your board order. Games without a usable rating follow your unrated-game policy.'}
              </Text>
              <Switch
                label="Allow refused classifications"
                checked={form.allowRefusedClassification}
                onChange={(e) => set('allowRefusedClassification', e.currentTarget.checked)}
              />
            </Stack>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
      <Switch
        label="Include missing games"
        description="Allow games you do not own to appear where the client supports missing games. Collection shelves show owned games."
        checked={form.showMissingGames}
        onChange={(e) => set('showMissingGames', e.currentTarget.checked)}
      />
      <Accordion
        variant="separated"
        radius="md"
      >
        <Accordion.Item value="sources">
          <Accordion.Control>Release exclusions and disc sets</Accordion.Control>
          <Accordion.Panel>
            <MultiSelect
              label="Excluded DAT files"
              description="Releases available only from these sources are excluded."
              searchable
              data={(dats.data ?? []).map((d) => ({
                value: d.id,
                label: d.name,
              }))}
              value={form.excludedDatIds}
              onChange={(value) => set('excludedDatIds', value)}
            />
            <LibraryDiscSets
              libraryId={library.id}
              value={form.selectedDiscSetIds}
              onChange={(ids) => set('selectedDiscSetIds', ids)}
            />
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </Stack>
  );
}

type EditorProps = Props & {
  section: 'sources' | 'limits';
  onReload: () => void;
  onTab: (tab: string) => void;
};

export function LibraryRules(
  props:
    | EditorProps
    | (Props & {
        section: 'settings';
      }),
) {
  return props.section === 'settings' ? <LibraryDetails {...props} /> : <DraftEditor {...props} />;
}

function DraftEditor({ library, onDirtyChange, section, onReload, onTab }: EditorProps) {
  const [baseline, setBaseline] = useState(library);
  const [form, setForm] = useState(() => toFormState(library));
  const [undo, setUndo] = useState<LibraryFormState>();
  const [previousCount, setPreviousCount] = useState<number>();
  const [showResults, setShowResults] = useState(false);
  const update = useUpdateLibrary();
  const dirty = JSON.stringify(form) !== JSON.stringify(toFormState(baseline));
  const stale =
    !update.isPending &&
    (library.revision !== baseline.revision ||
      (update.error instanceof ApiClientError && update.error.status === 412));
  useEditorGuard(dirty, update.isPending, onDirtyChange);
  const { hasDraft } = useDraftGuard();
  // A return from Exceptions can paint the cached setup first.
  // Refresh a pristine editor without interrupting a picker or a failed write.
  useEffect(() => {
    if (
      hasDraft ||
      dirty ||
      update.isPending ||
      update.isError ||
      library.revision === baseline.revision
    )
      return;
    setBaseline(library);
    setForm(toFormState(library));
    setUndo(undefined);
    setPreviousCount(undefined);
  }, [
    hasDraft,
    dirty,
    update.isPending,
    update.isError,
    library,
    baseline.revision,
  ]);
  const configuration = toConfiguration(form);
  const preview = useDraftPreview(baseline, configuration, !stale && !update.isPending);
  const data = preview.data;
  const draftCount = data?.visibleOwnedCount ?? data?.matchingCount;
  const difference =
    previousCount !== undefined && draftCount !== undefined
      ? draftCount - previousCount
      : undefined;
  const candidate =
    stale && dirty && library.revision !== baseline.revision
      ? reconcileLibraryEdit(toFormState(baseline), form, toFormState(library))
      : undefined;
  const comparison = useDraftPreview(library, toConfiguration(candidate ?? form), !!candidate);
  const save = async (next: LibraryFormState, undoing = false, against = baseline) => {
    if (update.isPending || !against.revision) return;
    setForm(next);
    if (stale && against === baseline) return;
    if (against !== baseline) setBaseline(against);
    try {
      const result = await update.mutateAsync({
        libraryId: library.id,
        revision: against.revision,
        request: {
          name: against.name,
          isDefault: against.isDefault,
          configuration: toConfiguration(next),
        },
      });
      setPreviousCount(draftCount);
      setUndo(undoing ? undefined : toFormState(against));
      setForm(toFormState(result));
      setBaseline(result);
    } catch {
      // Keep the local edits and their original revision. A retry must never overwrite another draft.
    }
  };
  const change = (next: LibraryFormState) => void save(next);
  return (
    <Stack
      className={section === 'limits' ? editor.editor : undefined}
      gap="lg"
    >
      {stale ? (
        <Alert
          color="orange"
          title="This draft changed"
        >
          {dirty
            ? 'Your edits are still here. Reloading will discard them.'
            : 'Reload to see the latest collections and limits.'}
          {candidate && (
            <Group mt="xs">
              <Text size="sm">
                {comparison.data
                  ? draftDelta(comparison.data)
                  : comparison.isError
                    ? comparison.error.message
                    : 'Checking your edit against the latest draft…'}
              </Text>
              <Button
                disabled={!comparison.data}
                variant="light"
                onClick={() => void save(candidate, false, library)}
              >
                Apply my edit to the latest draft
              </Button>
            </Group>
          )}
          <Button
            variant="subtle"
            onClick={onReload}
          >
            Reload saved setup
          </Button>
        </Alert>
      ) : (
        update.isError && (
          <Alert
            color="red"
            title="Draft not saved"
          >
            {update.error.message}
            <Group gap="xs">
              <Button
                variant="subtle"
                onClick={() => void save(form)}
              >
                Retry save
              </Button>
              <Button
                variant="subtle"
                onClick={() => {
                  setForm(toFormState(baseline));
                  update.reset();
                }}
              >
                Discard edit
              </Button>
            </Group>
          </Alert>
        )
      )}
      <fieldset
        style={{
          border: 0,
          minWidth: 0,
          padding: 0,
          margin: 0,
        }}
        disabled={update.isPending || stale}
      >
        {section === 'sources' ? (
          <CollectionSources
            library={baseline}
            form={form}
            eligible={data?.eligibleByCollection}
            disabled={update.isPending || stale}
            onChange={change}
            onTab={onTab}
          />
        ) : (
          <Stack>
            <Button
              variant="subtle"
              w="fit-content"
              size="compact-sm"
              leftSection={<IconArrowLeft size={15} />}
              onClick={() => onTab('sources')}
            >
              Back to Edit library
            </Button>
            <Limits
              library={baseline}
              form={form}
              onChange={change}
            />
          </Stack>
        )}
      </fieldset>
      <Group
        data-order-footer=""
        className={editor.summary}
        justify="space-between"
        gap="xs"
      >
        {stale ? (
          <Text
            size="sm"
            c="dimmed"
          >
            Review draft changes
          </Text>
        ) : preview.isError ? (
          <Alert color="orange">
            {preview.error.message}
            <Button
              size="compact-sm"
              variant="subtle"
              onClick={() => void preview.refetch()}
            >
              Retry
            </Button>
          </Alert>
        ) : (
          <Button
            variant="light"
            disabled={!data}
            onClick={() => setShowResults(true)}
            rightSection={<IconChevronRight size={15} />}
          >
            {draftCount != null
              ? `${draftCount.toLocaleString()} owned ${draftCount === 1 ? 'game' : 'games'} in draft`
              : 'Checking games…'}
          </Button>
        )}
        <Group gap="xs">
          <Text
            size="sm"
            c="dimmed"
            role="status"
          >
            {update.isPending
              ? 'Saving draft…'
              : dirty
                ? 'Not saved'
                : stale
                  ? 'Draft changed'
                  : undo
                    ? 'Saved to draft'
                    : 'Publish to update Live'}
          </Text>
          {undo && !dirty && !stale && difference !== undefined && difference !== 0 && (
            <Text size="sm">
              {Math.abs(difference).toLocaleString()} {difference > 0 ? 'more' : 'fewer'}{' '}
              {Math.abs(difference) === 1 ? 'game' : 'games'}
            </Text>
          )}
          {undo && !dirty && !stale && (
            <Button
              variant="subtle"
              size="compact-sm"
              leftSection={<IconArrowBackUp size={15} />}
              onClick={() => void save(undo, true)}
            >
              Undo
            </Button>
          )}
        </Group>
      </Group>
      <Modal
        opened={showResults}
        onClose={() => setShowResults(false)}
        title="Games in draft"
        size="lg"
        radius="lg"
      >
        {showResults && (
          <DraftResults
            library={baseline}
            configuration={configuration}
          />
        )}
      </Modal>
    </Stack>
  );
}
