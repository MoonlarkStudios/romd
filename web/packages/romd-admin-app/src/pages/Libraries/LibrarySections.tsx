import { Tabs } from '@mantine/core';
import { IconEye } from '@tabler/icons-react';
import { rememberCatalogPosition } from '../Catalog/catalogNavigation';
import classes from './Libraries.module.css';

const destinations = [
  [
    'browse',
    'Games',
  ],
  [
    'sources',
    'Edit library',
  ],
  [
    'access',
    'People',
  ],
  [
    'overview',
    'Settings',
  ],
  [
    'preview',
    'Preview',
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
  const editing = [
    'games',
    'sources',
    'selection',
    'limits',
    'collections',
    'exceptions',
  ].includes(active);
  const selected = editing ? 'sources' : active;
  const choose = (tab: string | null) => {
    if (tab && tab !== active) onChange(tab);
  };
  const classNames = {
    list: classes.tabsList,
    tab: classes.tab,
  };
  return (
    <Tabs
      className={classes.tabs}
      classNames={classNames}
      value={selected}
      onChange={choose}
    >
      <Tabs.List aria-label="Library">
        {destinations.map(([key, label]) => (
          <Tabs.Tab
            key={key}
            value={key}
            className={key === 'preview' ? classes.previewTab : undefined}
            leftSection={key === 'preview' ? <IconEye size={16} /> : undefined}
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
  );
}
