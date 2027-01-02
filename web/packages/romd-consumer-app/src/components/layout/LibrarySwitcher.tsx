import { Menu } from '@mantine/core';
import { IconCheck, IconChevronLeft } from '@tabler/icons-react';
import { useLayoutEffect, useRef } from 'react';
import { useLibrarySelection } from '../../contexts/LibrarySession';
import classes from './AccountMenu.module.css';

export function LibrarySwitcher({ onBack }: { onBack: () => void }) {
  const libraries = useLibrarySelection();
  const currentRow = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const nextIndex = useRef<number | null>(null);
  useLayoutEffect(() => {
    currentRow.current?.focus();
  }, []);

  useLayoutEffect(() => {
    // Keep keyboard and controller focus on the first newly loaded choice.
    const index = nextIndex.current;
    if (index !== null && libraries && index < libraries.choices.length) {
      list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[index]?.focus();
      nextIndex.current = null;
    }
  }, [
    libraries,
  ]);

  if (!libraries) return null;
  const { current, choices, select, more, loadingMore } = libraries;
  return (
    <>
      <Menu.Item
        aria-label="Back to account"
        leftSection={<IconChevronLeft size={20} />}
        closeMenuOnClick={false}
        onClick={onBack}
      >
        <span className="romd-card-title">Switch library</span>
      </Menu.Item>
      <Menu.Divider />
      <div
        ref={list}
        className={classes.choices}
        role="presentation"
      >
        {choices.map((choice) => {
          const selected = choice.id === current.id;
          return (
            <Menu.Item
              key={choice.id}
              ref={selected ? currentRow : undefined}
              className={classes.choice}
              aria-current={selected || undefined}
              data-controller-default={selected || undefined}
              rightSection={
                selected && (
                  <IconCheck
                    size={18}
                    aria-hidden
                  />
                )
              }
              onClick={() => select(choice.id)}
            >
              {choice.name}
            </Menu.Item>
          );
        })}
        {more && (
          <Menu.Item
            closeMenuOnClick={false}
            disabled={loadingMore}
            onClick={() => {
              nextIndex.current = choices.length;
              more();
            }}
          >
            More libraries
          </Menu.Item>
        )}
      </div>
    </>
  );
}
