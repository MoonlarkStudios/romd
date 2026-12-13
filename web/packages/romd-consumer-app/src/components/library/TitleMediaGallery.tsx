import { ActionIcon, Button, Group, Modal, Stack, Text, Title } from '@mantine/core';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';
import { useId, useState } from 'react';
import type { GalleryImage } from '../../utils/titleGallery';
import classes from './TitleMediaGallery.module.css';

export function TitleMediaGallery({
  name,
  images,
  preview = false,
}: {
  name: string;
  images: GalleryImage[];
  preview?: boolean;
}) {
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const headingIdPrefix = useId();
  const index = images.findIndex((image) => image.url === selectedUrl);
  const selected = images[index];
  const canStep = images.length > 1;
  if (!images.length) return null;

  function step(direction: number) {
    setSelectedUrl(images[(index + direction + images.length) % images.length].url);
  }

  return (
    <Stack gap="xl">
      {(
        [
          'Screenshots',
          'Artwork',
        ] as const
      ).map((group) => {
        const items = images.filter((image) => image.group === group);
        if (!items.length) return null;
        const screenshots = group === 'Screenshots';
        const headingId = `${headingIdPrefix}-${group.toLowerCase()}`;
        return (
          <section
            key={group}
            aria-labelledby={headingId}
          >
            <Group
              justify="space-between"
              mb="md"
              gap="xs"
            >
              <Title
                order={2}
                id={headingId}
                className="romd-section-heading"
              >
                {group}
              </Title>
              {preview && items.length > 5 && (
                <Button
                  variant="subtle"
                  color="mint"
                  size="md"
                  aria-label={`View all ${items.length} ${group.toLowerCase()}`}
                  onClick={() => setSelectedUrl(items[0].url)}
                  rightSection={
                    <IconChevronRight
                      size={16}
                      aria-hidden
                    />
                  }
                >
                  View all {items.length}
                </Button>
              )}
            </Group>
            <div
              className={
                preview ? classes.strip : screenshots ? classes.screenshots : classes.artwork
              }
            >
              {(preview ? items.slice(0, 5) : items).map((image, position) => (
                <button
                  key={image.url}
                  type="button"
                  className={classes.thumbnail}
                  aria-label={`View ${image.label.toLowerCase()}${items.length > 1 ? ` (${position + 1} of ${items.length})` : ''}`}
                  onClick={() => setSelectedUrl(image.url)}
                >
                  <img
                    alt=""
                    src={image.thumbnail}
                    loading="lazy"
                  />
                  {!screenshots && <span>{image.label}</span>}
                </button>
              ))}
            </div>
          </section>
        );
      })}
      <Modal
        opened={Boolean(selected)}
        data-controller-gallery
        onClose={() => setSelectedUrl(null)}
        fullScreen
        padding={0}
        radius={0}
        classNames={{
          content: classes.viewer,
          header: classes.viewerHeader,
          body: classes.viewerBody,
        }}
        title={selected?.label}
        closeButtonProps={{
          'aria-label': 'Close viewer',
        }}
        onKeyDown={(event) => {
          if (!canStep || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
          event.preventDefault();
          event.stopPropagation();
          step(event.key === 'ArrowLeft' ? -1 : 1);
        }}
      >
        {selected && (
          <>
            <img
              key={selected.url}
              className={classes.fullImage}
              src={selected.url}
              alt={`${name} — ${selected.label}`}
            />
            {canStep && (
              <Group
                justify="center"
                gap="md"
                className={classes.viewerControls}
              >
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size={44}
                  aria-label="Previous image"
                  onClick={() => step(-1)}
                >
                  <IconChevronLeft size={20} />
                </ActionIcon>
                <Text
                  size="sm"
                  c="dimmed"
                  aria-live="polite"
                  aria-atomic="true"
                >
                  {index + 1} of {images.length}
                </Text>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size={44}
                  aria-label="Next image"
                  onClick={() => step(1)}
                >
                  <IconChevronRight size={20} />
                </ActionIcon>
              </Group>
            )}
          </>
        )}
      </Modal>
    </Stack>
  );
}
