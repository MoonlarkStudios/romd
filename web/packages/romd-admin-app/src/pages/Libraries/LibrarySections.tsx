import { Tabs } from '@mantine/core';
import { rememberCatalogPosition } from '../Catalog/catalogNavigation';
import classes from './Libraries.module.css';

const destinations = [
  [
    'browse',
    'Games',
  ],
  [
    'sources',
    'Composition',
  ],
  [
    'access',
    'People',
  ],
  [
    'overview',
    'Settings',
  ],
];

const composition = [
  [
    'sources',
    'Sources',
  ],
  [
    'limits',
    'Audience limits',
  ],
  [
    'collections',
    'Shelves',
  ],
];

export function LibrarySections({
  active,
  returnTo,
  onChange,
}: {
  active: string;
  returnTo?: string;
  onChange: (tab: string) => void;
}) {
  const editing =
    active === 'games' || active === 'selection' || composition.some(([key]) => key === active);
  // Preview is a separate action. An unmatched tab value would take every destination out of the keyboard order.
  const selected = editing ? 'sources' : active === 'preview' ? null : active;
  const choose = (tab: string | null) => {
    if (tab && tab !== active) onChange(tab);
  };
  const classNames = {
    list: classes.tabsList,
    tab: classes.tab,
  };
  return (
    <>
      <Tabs
        className={editing ? undefined : classes.tabs}
        classNames={classNames}
        value={selected}
        onChange={choose}
      >
        <Tabs.List aria-label="Library">
          {destinations.map(([key, label]) => (
            <Tabs.Tab
              key={key}
              value={key}
              id={`library-section-${key}`}
              onClick={(event) => {
                if (returnTo && active !== key) rememberCatalogPosition(returnTo, event);
              }}
            >
              {label}
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs>
      {editing && (
        <Tabs
          className={classes.tabs}
          classNames={classNames}
          value={active === 'games' || active === 'selection' ? 'sources' : active}
          onChange={choose}
        >
          <Tabs.List aria-label="Composition">
            {composition.map(([key, label]) => (
              <Tabs.Tab
                key={key}
                value={key}
                px="sm"
              >
                {label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs>
      )}
    </>
  );
}
