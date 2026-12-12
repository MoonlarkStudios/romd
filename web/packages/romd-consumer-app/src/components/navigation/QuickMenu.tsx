import { ActionIcon, Modal } from '@mantine/core';
import { romdLayout } from '@romd/foundation';
import {
  IconBookmark,
  IconDeviceGamepad2,
  IconHistory,
  IconSettings,
  IconStack2,
} from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { DpadGlyph, FaceButtonGlyph, ShoulderGlyph } from '../player/PadGlyphs';
import classes from './NavigationHints.module.css';

const links = [
  {
    path: '/collections',
    label: 'All collections',
    Icon: IconStack2,
  },
  {
    path: '/play-later',
    label: 'Play Later',
    Icon: IconBookmark,
  },
  {
    path: '/activity',
    label: 'Play history',
    Icon: IconHistory,
  },
  {
    path: '/player-controls',
    label: 'Player controls',
    Icon: IconSettings,
  },
];

const shortcuts = [
  {
    label: 'Move',
    key: 'Arrows',
    icon: (
      <>
        <DpadGlyph lit="horizontal" />
        <DpadGlyph lit="vertical" />
      </>
    ),
  },
  {
    label: 'Select',
    key: 'Enter',
    icon: <FaceButtonGlyph lit="bottom" />,
  },
  {
    label: 'Go back',
    key: 'Esc',
    icon: <FaceButtonGlyph lit="right" />,
  },
  {
    label: 'Search',
    key: '/',
    icon: <FaceButtonGlyph lit="top" />,
  },
  {
    label: 'Secondary action',
    key: 'X',
    icon: <FaceButtonGlyph lit="left" />,
  },
  {
    label: 'Switch sections',
    key: '[  ]',
    icon: (
      <>
        <ShoulderGlyph side="left" />
        <ShoulderGlyph side="right" />
      </>
    ),
  },
  {
    label: 'Quick menu',
    key: '?',
    icon: <span className="romd-metadata">Start</span>,
  },
];

export function QuickMenu() {
  const [opened, setOpened] = useState(false);
  return (
    <>
      <ActionIcon
        variant="subtle"
        color="gray"
        size={romdLayout.headerControlSize}
        aria-label="Quick menu"
        aria-keyshortcuts="?"
        title="Quick menu and shortcuts (?)"
        data-controller-action="guide"
        onClick={() => setOpened(true)}
      >
        <IconDeviceGamepad2 size={21} />
      </ActionIcon>
      <Modal
        opened={opened}
        onClose={() => setOpened(false)}
        centered
        radius="lg"
        size="32rem"
        title={<span className="romd-section-heading">Quick menu</span>}
        closeButtonProps={{
          'aria-label': 'Close quick menu',
        }}
      >
        <div
          className={classes.links}
          data-controller-guide
        >
          {links.map(({ path, label, Icon }, index) => (
            <Link
              key={path}
              className="romd-body"
              data-autofocus={index === 0 || undefined}
              to={path}
              onClick={() => setOpened(false)}
            >
              <Icon
                size={22}
                aria-hidden
              />
              {label}
            </Link>
          ))}
        </div>
        <h2 className="romd-eyebrow">Navigation</h2>
        <dl className={classes.shortcuts}>
          {shortcuts.map(({ label, key, icon }) => (
            <div key={label}>
              <dt className="romd-body">{label}</dt>
              <dd>{icon}</dd>
              <dd className="romd-metadata">{key}</dd>
            </div>
          ))}
        </dl>
      </Modal>
    </>
  );
}
