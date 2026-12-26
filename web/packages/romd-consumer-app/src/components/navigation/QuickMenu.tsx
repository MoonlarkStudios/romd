import { ActionIcon, Modal, VisuallyHidden } from '@mantine/core';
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
    keys: [
      'Arrows',
    ],
    icon: (
      <>
        <DpadGlyph lit="both" />
        <VisuallyHidden>D-pad</VisuallyHidden>
      </>
    ),
    pad: 'or left stick',
  },
  {
    label: 'Select',
    keys: [
      'Enter',
    ],
    icon: <FaceButtonGlyph lit="bottom" />,
    pad: 'Bottom',
  },
  {
    label: 'Go back',
    keys: [
      'Esc',
    ],
    icon: <FaceButtonGlyph lit="right" />,
    pad: 'Right',
  },
  {
    label: 'Search',
    keys: [
      '/',
    ],
    icon: <FaceButtonGlyph lit="top" />,
    pad: 'Top',
  },
  {
    label: 'Browse filters',
    keys: [
      'F',
    ],
    icon: <kbd>LT</kbd>,
    pad: 'Left trigger',
  },
  {
    label: 'Collection / Play Later',
    keys: [
      'X',
    ],
    icon: <FaceButtonGlyph lit="left" />,
    pad: 'Left',
  },
  {
    label: 'Switch sections',
    keys: [
      '[',
      ']',
    ],
    icon: (
      <>
        <VisuallyHidden>Left and right shoulders</VisuallyHidden>
        <ShoulderGlyph side="left" />
        <ShoulderGlyph side="right" />
      </>
    ),
  },
  {
    label: 'Quick menu',
    keys: [
      '?',
    ],
    icon: <kbd>Start</kbd>,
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
        size="var(--romd-guide-width, 38rem)"
        yOffset="var(--mantine-spacing-md)"
        classNames={{
          root: classes.guide,
          body: classes.guideBody,
        }}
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
              className="romd-card-title"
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
        <table
          className={classes.shortcuts}
          aria-label="Navigation shortcuts"
          tabIndex={-1}
          data-controller-scroll
        >
          <thead>
            <tr className="romd-eyebrow">
              <th scope="col">Action</th>
              <th scope="col">Controller</th>
              <th scope="col">Keyboard</th>
            </tr>
          </thead>
          <tbody>
            {shortcuts.map(({ label, keys, icon, pad }) => (
              <tr
                key={label}
                className="romd-body"
              >
                <th scope="row">{label}</th>
                <td>
                  <span className={classes.pad}>
                    {icon} {pad && <span>{pad}</span>}
                  </span>
                </td>
                <td>
                  {keys.map((key) => (
                    <kbd key={key}>{key}</kbd>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Modal>
    </>
  );
}
