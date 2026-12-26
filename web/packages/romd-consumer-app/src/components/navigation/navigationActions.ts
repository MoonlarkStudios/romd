type Control =
  | 'search'
  | 'filters'
  | 'apply-filters'
  | 'guide'
  | 'drawer'
  | 'cancel'
  | 'done'
  | 'erase'
  | 'play-later'
  | 'next-pick'
  | 'previous-pick';

export function control(action: Control, root: ParentNode = document) {
  return root.querySelector<HTMLElement>(`[data-controller-action="${action}"]`);
}

export function alternateAction(target: HTMLElement) {
  const keyboard = target.closest('[data-controller-keyboard]');
  if (keyboard)
    return {
      label: 'Erase',
      button: control('erase', keyboard),
    };
  const more = target
    .closest('[data-controller-shelf]')
    ?.querySelector<HTMLElement>('[data-controller-more]');
  if (more)
    return {
      label: more.dataset.controllerMore || 'See all',
      button: more,
    };

  const card = target.closest('li');
  const save = card && control('play-later', card);
  if (save && !save.matches('[aria-disabled="true"], :disabled')) {
    return {
      label: save.dataset.controllerLabel,
      button: save,
    };
  }
  const spotlight = target.closest('[data-controller-spotlight]');
  const next = spotlight && control('next-pick', spotlight);
  if (next)
    return {
      label: 'Next pick',
      button: next,
    };
}

export function describeFocus(item: HTMLElement, overlay: boolean) {
  const label =
    item.dataset.controllerLabel ??
    item.getAttribute('aria-label') ??
    (item instanceof HTMLInputElement
      ? (item.labels?.[0]?.textContent ?? item.placeholder)
      : null) ??
    item.textContent?.trim();
  const keys = item.closest('[data-controller-keyboard]');
  const field = item.matches('input,select,textarea,[contenteditable="true"]');
  const select =
    item.dataset.controllerSelect ??
    (item instanceof HTMLSelectElement
      ? 'Change'
      : item.matches('input[type="search"],input[type="text"]:not([role="combobox"])')
        ? 'Type'
        : 'Select');
  return {
    label: keys ? 'Keyboard' : label,
    system: item.dataset.controllerSystem,
    position: item.dataset.controllerPosition,
    filters: !!item.closest('[data-directory-results]'),
    alternate: alternateAction(item)?.label,
    select,
    appearance: !!item
      .closest('[role="dialog"]')
      ?.querySelector('[data-appearance-tabs] [role="tab"]:enabled'),
    overlay,
    field,
    typing: !!keys,
    submit: keys ? control('done', keys)?.textContent : undefined,
  };
}

export type FocusHint = ReturnType<typeof describeFocus>;
