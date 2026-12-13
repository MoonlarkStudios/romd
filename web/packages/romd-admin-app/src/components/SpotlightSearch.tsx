import { Spotlight, spotlight } from '@mantine/spotlight';
import {
  IconChecklist,
  IconDatabase,
  IconDeviceGamepad2,
  IconSearch,
  IconUpload,
  IconUsers,
} from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { usePlatforms } from '../hooks/api/usePlatforms';
import { usePermissions } from '../hooks/usePermissions';
import { workspaceSections } from './layout/destinations';

interface SpotlightAction {
  id: string;
  label: string;
  description: string;
  leftSection: React.ReactNode;
  onClick: () => void;
}

export function SpotlightSearch() {
  const navigate = useNavigate();
  const { canUploadRoms, canManageTitles, canManageUsers } = usePermissions();
  const { data: platforms } = usePlatforms();
  const [query, setQuery] = useState('');

  const navigationActions: SpotlightAction[] = useMemo(() => {
    const all = workspaceSections({
      canManageUsers,
      canManageTitles,
    }).flatMap((section) => section.items);
    all.push(
      {
        path: '/roms?tab=all',
        label: 'All files',
        description: 'Search imported ROM filenames',
        icon: IconDatabase,
      },
      {
        path: '/account',
        label: 'My account',
        description: 'Password and active sessions',
        icon: IconUsers,
      },
    );
    if (canUploadRoms)
      all.push({
        path: '/roms/import',
        label: 'Import ROMs',
        description: 'Upload ROMs, archives and DAT catalogs',
        icon: IconUpload,
      });
    if (canManageTitles)
      all.push({
        path: '/catalog?view=review',
        label: 'Needs review',
        description: 'Review catalog matches and artwork',
        icon: IconChecklist,
      });
    return all.map(({ path, label, description, icon: Icon }) => ({
      id: path,
      label,
      description,
      leftSection: <Icon size={18} />,
      onClick: () => navigate(path),
    }));
  }, [
    navigate,
    canUploadRoms,
    canManageTitles,
    canManageUsers,
  ]);

  const actions = useMemo(() => {
    const items: SpotlightAction[] = [];

    // Filter actions based on query
    const filtered = navigationActions.filter(
      (action) =>
        action.label.toLowerCase().includes(query.toLowerCase()) ||
        action.description.toLowerCase().includes(query.toLowerCase()),
    );

    items.push(...filtered);

    // Jump straight to a system hub — replaces the retired explorer tree's quick-nav
    if (query.trim() && canUploadRoms) {
      const lowerQuery = query.toLowerCase();
      const systemActions = (platforms ?? [])
        .filter(
          (platform) =>
            platform.name.toLowerCase().includes(lowerQuery) ||
            (platform.compactLabel ?? platform.name).toLowerCase().includes(lowerQuery),
        )
        .slice(0, 5)
        .map((platform) => ({
          id: `system:${platform.key}`,
          label: platform.name,
          description: `Open the ${platform.compactLabel || platform.name} system hub`,
          leftSection: <IconDeviceGamepad2 size={18} />,
          onClick: () => navigate(`/systems/${platform.key}`),
        }));
      items.push(...systemActions);
    }

    // Add search action if query is not empty
    if (query.trim()) {
      items.push({
        id: `search:${query}`,
        label: `Search for "${query}"`,
        description: 'Search titles in catalog',
        leftSection: <IconSearch size={18} />,
        onClick: () => navigate(`/catalog?q=${encodeURIComponent(query)}`),
      });
    }

    return items;
  }, [
    query,
    navigationActions,
    navigate,
    platforms,
    canUploadRoms,
  ]);

  return (
    <Spotlight
      actions={actions}
      query={query}
      onQueryChange={setQuery}
      shortcut={[
        'mod + K',
        'mod + P',
      ]}
      nothingFound="No results found"
      highlightQuery
      searchProps={{
        leftSection: (
          <IconSearch
            size={18}
            style={{
              color: 'var(--mantine-color-dimmed)',
            }}
          />
        ),
        placeholder: 'Search or jump to...',
      }}
      styles={{
        content: {
          backgroundColor: 'var(--mantine-color-default)',
          border: '1px solid var(--mantine-color-default-border)',
        },
        search: {
          backgroundColor: 'var(--romd-admin-field)',
          borderBottom: '1px solid var(--mantine-color-default-border)',
        },
        action: {
          borderRadius: 'var(--mantine-radius-sm)',
          '&[data-selected]': {
            backgroundColor: 'var(--mantine-primary-color-light)',
            color: 'var(--mantine-primary-color-light-color)',
          },
        },
      }}
    />
  );
}

export { spotlight };
