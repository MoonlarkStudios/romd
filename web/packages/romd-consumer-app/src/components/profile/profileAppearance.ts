import type {
  ProfileAppearanceCatalog,
  ProfileAppearanceLook,
  ProfileAppearanceSelection,
  ProfileOptionKind,
} from '@romd/consumer-api-client';
import { romdColors } from '@romd/foundation';

const legacyStoragePrefix = 'romd.consumer.profile-appearance.v1:';

export function appearanceColor(look: ProfileAppearanceLook) {
  return look.accent.color ?? romdColors.accent;
}

export function appearanceSelection(look: ProfileAppearanceLook): ProfileAppearanceSelection {
  return {
    avatarId: look.avatar.id,
    accentId: look.accent.id,
    backdropId: look.backdrop.id,
  };
}

export function resolveAppearance(
  catalog: ProfileAppearanceCatalog,
  selection: ProfileAppearanceSelection,
): ProfileAppearanceLook | undefined {
  const avatar = catalog.options.find(
    ({ id, kind }) => id === selection.avatarId && kind === 'Avatar',
  );
  const accent = catalog.options.find(
    ({ id, kind }) => id === selection.accentId && kind === 'Accent',
  );
  const backdrop = catalog.options.find(
    ({ id, kind }) => id === selection.backdropId && kind === 'Backdrop',
  );
  return avatar && accent && backdrop
    ? {
        avatar,
        accent,
        backdrop,
      }
    : undefined;
}

export function legacyAppearance(
  accountId: string,
  catalog: ProfileAppearanceCatalog,
): ProfileAppearanceLook | undefined {
  try {
    const value = window.localStorage.getItem(legacyStoragePrefix + accountId);
    if (!value) return;
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return;
    const { avatar, accent, backdrop } = parsed as Record<string, unknown>;
    const find = (key: unknown, kind: ProfileOptionKind) =>
      typeof key === 'string'
        ? catalog.options.find((option) => option.builtInKey === key && option.kind === kind)
        : undefined;
    const oldAvatar = find(avatar, 'Avatar');
    const oldAccent = find(accent, 'Accent');
    const oldBackdrop = find(backdrop, 'Backdrop');
    if (oldAvatar && oldAccent && oldBackdrop)
      return {
        avatar: oldAvatar,
        accent: oldAccent,
        backdrop: oldBackdrop,
      };
  } catch {
    // The browser setting is optional once the ROMD account is authoritative.
  }
}
