import {
  Alert,
  Button,
  Group,
  NativeSelect,
  ScrollArea,
  Select,
  Skeleton,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import {
  CollectionDirectory,
  ConsumerPresentation,
  CuratedHome,
  DeviceFrame,
  deviceScale,
  featuredCollections,
  homeRails,
  type PreviewDevice,
  previewDevices,
  type ShelfCollection,
  spotlightGames,
} from '@romd/consumer-ui';
import '@romd/consumer-ui/styles.css';
import { IconHome, IconStack2 } from '@tabler/icons-react';
import { type CSSProperties, type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { type PreviewGroup, useLibraryPreviewRails } from '../../hooks/api/useLibraryPreview';
import workspace from '../Workspace/Workspace.module.css';
import { workspaceActionProps } from '../Workspace/workspaceActions';
import classes from './AudiencePreview.module.css';
import type { PreviewNavigation } from './previewNavigation';

export function PreviewLoading({ label }: { label: string }) {
  return (
    <Stack
      gap="sm"
      className={classes.loading}
    >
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

export function PreviewScreen({
  device,
  tools,
  children,
}: {
  device: PreviewDevice;
  tools?: ReactNode;
  children: ReactNode;
}) {
  const { ref, width, height } = useElementSize<HTMLDivElement>();
  const preset = previewDevices[device];
  // The device canvas scales to fit the available width. Match full-height heroes
  // to the visible portion of that canvas so the title isn't below the fold.
  const scale = deviceScale(width, preset.width);
  const canvas: CSSProperties & {
    '--romd-viewport-height': string;
  } = {
    '--romd-viewport-height': `${height ? Math.min(preset.height, Math.round(height / scale)) : preset.height}px`,
  };
  return (
    <>
      <ScrollArea
        viewportRef={ref}
        type="always"
        scrollbars="y"
        overscrollBehavior="contain"
        classNames={{
          root: classes.screen,
          viewport: classes.viewport,
          content: classes.screenContent,
          scrollbar: classes.track,
          thumb: classes.thumb,
        }}
        viewportProps={{
          role: 'region',
          tabIndex: 0,
          'aria-label': 'Consumer presentation',
        }}
      >
        <DeviceFrame device={device}>
          <div style={canvas}>
            <ConsumerPresentation>{children}</ConsumerPresentation>
          </div>
        </DeviceFrame>
      </ScrollArea>
      {tools && (
        <Group
          className={classes.tools}
          justify="space-between"
          gap="sm"
        >
          {tools}
        </Group>
      )}
    </>
  );
}

interface ShelfOptions {
  device: PreviewDevice;
  visible: readonly ShelfCollection[];
  nav: PreviewNavigation;
}

function OpenShelf({ visible, nav }: Pick<ShelfOptions, 'visible' | 'nav'>) {
  return (
    <Select
      aria-label="Open collection"
      id="open-preview-collection"
      ref={nav.shelfPicker}
      placeholder="Open collection…"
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

function EmptyScreen({
  home,
  visible,
  nav,
}: Pick<ShelfOptions, 'visible' | 'nav'> & {
  home?: boolean;
}) {
  const Icon = home ? IconHome : IconStack2;
  const collections = home && visible.length > 0;
  return (
    <div className={classes.emptyScreen}>
      <Stack
        align="center"
        gap="sm"
        maw="26rem"
      >
        <Icon
          aria-hidden
          size={32}
          stroke={1.5}
        />
        <Title
          className={workspace.sectionHeading}
          order={3}
        >
          {home ? 'No featured shelves yet' : 'No visible collections'}
        </Title>
        <Text
          size="sm"
          c="dimmed"
        >
          {home
            ? 'Home shows up to five featured shelves with games this audience can see.'
            : 'Collections appear here when they have games this audience can see.'}
        </Text>
        <Button
          {...workspaceActionProps}
          component={Link}
          variant="light"
          to={nav.sectionHref(collections ? 'collections' : 'games')}
          state={nav.state}
          preventScrollReset
        >
          {collections ? 'View collections' : 'View games'}
        </Button>
      </Stack>
    </div>
  );
}

export function Directory({ visible, nav, device }: ShelfOptions) {
  if (!visible.length)
    return (
      <EmptyScreen
        visible={visible}
        nav={nav}
      />
    );
  return (
    <PreviewScreen
      device={device}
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
  device,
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
  if (!featured.length)
    return (
      <EmptyScreen
        home
        visible={visible}
        nav={nav}
      />
    );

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
      device={device}
      tools={
        <>
          {picks.length === 1 && (
            <Text
              c="dimmed"
              size="sm"
            >
              Spotlight · {picks[0].collection.name}
            </Text>
          )}
          {picks.length > 1 && (
            <Group
              gap="xs"
              wrap="nowrap"
            >
              <Text
                component="label"
                size="sm"
                c="dimmed"
                htmlFor="preview-spotlight"
              >
                Spotlight
              </Text>
              <NativeSelect
                id="preview-spotlight"
                value={picks[index].id}
                onChange={(event) => setSpotlight(event.currentTarget.value)}
                data={picks.map((title) => ({
                  value: title.id,
                  label: `${title.collection.name} — ${title.name}`,
                }))}
                miw={0}
                maw="100%"
              />
            </Group>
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
