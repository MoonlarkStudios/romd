import {
  Alert,
  Box,
  Button,
  Group,
  NativeSelect,
  Select,
  Skeleton,
  Stack,
  Text,
} from '@mantine/core';
import {
  CollectionDirectory,
  ConsumerPresentation,
  CuratedHome,
  DeviceFrame,
  featuredCollections,
  homeRails,
  previewDevices,
  type ShelfCollection,
  spotlightGames,
} from '@romd/consumer-ui';
import '@romd/consumer-ui/styles.css';
import { type ReactNode, useState } from 'react';
import { type PreviewGroup, useLibraryPreviewRails } from '../../hooks/api/useLibraryPreview';
import { PreviewDeviceSwitcher, usePreviewDevice } from '../Title/preview/PreviewDeviceSwitcher';
import { workspaceActionProps } from '../Workspace/workspaceActions';
import classes from './AudiencePreview.module.css';
import type { PreviewNavigation } from './previewNavigation';

export function PreviewLoading({ label }: { label: string }) {
  return (
    <Stack gap="sm">
      <Text
        role="status"
        size="sm"
        c="dimmed"
      >
        {label}
      </Text>
      <Skeleton h={180} />
    </Stack>
  );
}

export function PreviewScreen({ tools, children }: { tools?: ReactNode; children: ReactNode }) {
  const device = usePreviewDevice();
  return (
    <Stack
      gap="sm"
      ref={device.ref}
      miw={0}
    >
      <Group
        gap="sm"
        justify="space-between"
        align="flex-end"
      >
        <Group
          gap="sm"
          align="flex-end"
          maw="100%"
        >
          {tools}
        </Group>
        <PreviewDeviceSwitcher
          value={device.device}
          onChange={device.choose}
        />
      </Group>
      <Box
        component="section"
        tabIndex={0}
        className={classes.viewport}
        aria-label="Consumer presentation"
        style={{
          maxWidth: previewDevices[device.device].width,
        }}
      >
        <DeviceFrame device={device.device}>
          <ConsumerPresentation>{children}</ConsumerPresentation>
        </DeviceFrame>
      </Box>
    </Stack>
  );
}

interface ShelfOptions {
  visible: readonly ShelfCollection[];
  nav: PreviewNavigation;
}

function OpenShelf({ visible, nav }: ShelfOptions) {
  return (
    <Select
      label="Open collection"
      id="open-preview-collection"
      ref={nav.shelfPicker}
      placeholder="Choose a shelf"
      searchable
      maw="100%"
      value={null}
      onChange={(id) => {
        if (id) nav.openShelf(id);
      }}
      data={visible.map((shelf) => ({
        value: shelf.id,
        label: shelf.name,
      }))}
    />
  );
}

export function Directory({ visible, nav }: ShelfOptions) {
  if (!visible.length) return <Text role="status">No visible collections.</Text>;
  return (
    <PreviewScreen
      tools={
        <OpenShelf
          visible={visible}
          nav={nav}
        />
      }
    >
      <div className="romd-shelf-preview romd-directory-container">
        <CollectionDirectory collections={visible} />
      </div>
    </PreviewScreen>
  );
}

export function AudienceHome({
  group,
  visible,
  nav,
}: ShelfOptions & {
  group: PreviewGroup;
}) {
  const featured = featuredCollections(visible);
  const rails = useLibraryPreviewRails(
    group,
    featured.map((item) => item.id),
  );
  const [spotlight, setSpotlight] = useState<string>();
  const failed = rails.filter((rail) => rail.isError);
  if (failed.length) {
    return (
      <Alert color="red">
        Could not load featured collections.
        <Button
          {...workspaceActionProps}
          variant="subtle"
          onClick={() => failed.forEach((rail) => void rail.refetch())}
        >
          Retry
        </Button>
      </Alert>
    );
  }
  if (rails.some((rail) => rail.isPending))
    return <PreviewLoading label="Loading featured collections…" />;
  if (!featured.length) {
    return (
      <Text role="status">
        No featured collections have visible games. Check Collections or Games for the rest of this
        audience.
      </Text>
    );
  }

  const shelves = featured.map((collection, index) => ({
    collection,
    games: rails[index].data?.items ?? [],
  }));
  const picks = spotlightGames(shelves);
  const index = Math.max(
    0,
    picks.findIndex((title) => title.id === spotlight),
  );
  return (
    <PreviewScreen
      tools={
        <>
          {picks.length > 1 && (
            <NativeSelect
              label="Spotlight"
              value={picks[index].id}
              onChange={(event) => setSpotlight(event.currentTarget.value)}
              data={picks.map((title) => ({
                value: title.id,
                label: title.name,
              }))}
              maw="100%"
            />
          )}
          <OpenShelf
            visible={homeRails(featured)}
            nav={nav}
          />
        </>
      }
    >
      <CuratedHome
        shelves={shelves}
        spotlightIndex={index}
      />
    </PreviewScreen>
  );
}
