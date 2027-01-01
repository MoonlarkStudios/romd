import { Box, Menu, Text, UnstyledButton } from '@mantine/core';
import { IconBooks, IconCheck, IconChevronDown } from '@tabler/icons-react';
import { useLibrarySelection } from '../../contexts/LibrarySession';
import classes from './LibrarySwitcher.module.css';

export function LibrarySwitcher({
  drawer = false,
  onChoose,
}: {
  drawer?: boolean;
  onChoose?: () => void;
}) {
  const selection = useLibrarySelection();
  if (!selection || selection.choices.length < 2) return null;
  const { current, choices, select, refresh, more, loadingMore } = selection;
  return (
    <Box
      visibleFrom={drawer ? undefined : 'lg'}
      className={drawer ? classes.drawer : classes.header}
    >
      <Menu
        position="bottom-start"
        offset={8}
        shadow="md"
        radius="md"
        withArrow={false}
        withInitialFocusPlaceholder={false}
        onOpen={refresh}
        width="min(20rem, calc(100vw - 2rem))"
        withinPortal
      >
        <Menu.Target>
          <UnstyledButton
            className={classes.trigger}
            aria-label={`Switch library, current library ${current.name}`}
            title={current.name}
          >
            <IconBooks
              size={18}
              aria-hidden
            />
            <Text
              component="span"
              fw={600}
              size="sm"
              truncate
            >
              {current.name}
            </Text>
            <IconChevronDown
              size={15}
              aria-hidden
            />
          </UnstyledButton>
        </Menu.Target>
        <Menu.Dropdown className={classes.dropdown}>
          <Menu.Label>Switch library</Menu.Label>
          {choices.map((choice) => (
            <Menu.Item
              key={choice.id}
              className={classes.item}
              data-autofocus={choice.id === current.id || undefined}
              aria-current={choice.id === current.id ? 'true' : undefined}
              rightSection={
                choice.id === current.id ? (
                  <IconCheck
                    size={18}
                    aria-hidden
                  />
                ) : null
              }
              onClick={() => {
                onChoose?.();
                select(choice.id);
              }}
            >
              {choice.name}
            </Menu.Item>
          ))}
          {more && (
            <Menu.Item
              closeMenuOnClick={false}
              disabled={loadingMore}
              onClick={more}
            >
              More libraries
            </Menu.Item>
          )}
        </Menu.Dropdown>
      </Menu>
    </Box>
  );
}
