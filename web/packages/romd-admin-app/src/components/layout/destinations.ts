import {
  IconBook,
  IconDatabase,
  IconDeviceGamepad2,
  IconDisc,
  IconFile,
  IconHeartbeat,
  IconHistory,
  IconHome,
  IconLibrary,
  IconListCheck,
  IconPlugConnected,
  IconSettings,
  IconStackBack,
  IconUsers,
  IconWorld,
} from '@tabler/icons-react';
import type { Permissions } from '../../hooks/usePermissions';

type Access = 'canManageUsers' | 'canManageTitles';
type Destination = {
  path: string;
  label: string;
  description: string;
  icon: typeof IconHome;
  requires?: Access;
};

const sections: {
  title?: string;
  items: Destination[];
}[] = [
  {
    items: [
      {
        path: '/',
        label: 'Dashboard',
        description: 'Review collection progress and activity',
        icon: IconHome,
      },
    ],
  },
  {
    title: 'Sources & Files',
    items: [
      {
        path: '/systems',
        label: 'Systems',
        requires: 'canManageTitles',
        description: 'Manage systems, DAT sources and subscriptions',
        icon: IconDeviceGamepad2,
      },
      {
        path: '/roms',
        label: 'ROMs',
        description: 'Resolve file and catalog issues',
        icon: IconFile,
      },
      {
        path: '/disc-layouts',
        label: 'Disc descriptors',
        description: 'Review imported disc layouts',
        icon: IconDisc,
        requires: 'canManageUsers',
      },
    ],
  },
  {
    title: 'Curation',
    items: [
      {
        path: '/catalog',
        label: 'Catalog',
        description: 'Search games, track releases and review metadata',
        icon: IconBook,
      },
      {
        path: '/collections',
        label: 'Collections',
        description: 'Organize games into shelves',
        icon: IconStackBack,
      },
      {
        path: '/libraries',
        label: 'Libraries',
        description: 'Configure access and publish games',
        icon: IconLibrary,
        requires: 'canManageUsers',
      },
    ],
  },
  {
    title: 'Operations',
    items: [
      {
        path: '/jobs',
        label: 'Jobs',
        description: 'Inspect, retry or archive background jobs',
        icon: IconListCheck,
      },
      {
        path: '/storage',
        label: 'Storage',
        description: 'Review storage and compression',
        icon: IconDatabase,
      },
      {
        path: '/diagnostics',
        label: 'Diagnostics',
        description: 'Check server health and worker availability',
        icon: IconHeartbeat,
        requires: 'canManageUsers',
      },
    ],
  },
  {
    title: 'Administration',
    items: [
      {
        path: '/users',
        label: 'Users',
        description: 'Manage people, roles and library assignments',
        icon: IconUsers,
        requires: 'canManageUsers',
      },
      {
        path: '/integrations',
        label: 'Integrations',
        description: 'Configure metadata and artwork providers',
        icon: IconPlugConnected,
        requires: 'canManageUsers',
      },
      {
        path: '/reference-data',
        label: 'Reference data',
        description: 'Manage regions and languages',
        icon: IconWorld,
        requires: 'canManageTitles',
      },
      {
        path: '/settings',
        label: 'Settings',
        description: 'Configure installation automation',
        icon: IconSettings,
        requires: 'canManageUsers',
      },
      {
        path: '/audit',
        label: 'Audit log',
        description: 'Review administrative changes',
        icon: IconHistory,
        requires: 'canManageUsers',
      },
    ],
  },
];

export function workspaceSections(permissions: Pick<Permissions, Access>) {
  return sections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => !item.requires || permissions[item.requires]),
    }))
    .filter((section) => section.items.length > 0);
}
