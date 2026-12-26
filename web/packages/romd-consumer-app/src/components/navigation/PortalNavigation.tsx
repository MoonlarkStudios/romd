import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { type PortalPadInput, usePortalGamepad } from '../player/useMenuGamepad';
import { type InputMode, NavigationHints } from './NavigationHints';
import { alternateAction, control, describeFocus, type FocusHint } from './navigationActions';
import {
  firstControl,
  focusControl,
  focusFirstShelf,
  isTarget,
  moveFocus,
  tabBackTarget,
  topLayer,
} from './spatialNavigation';
import { usePortalHistory } from './usePortalHistory';

interface PortalNavigationProps {
  sections: {
    path: string;
  }[];
  sectionIndex: number;
  closeDrawer: () => void;
  openKeyboard: (input: HTMLInputElement) => void;
}

const directions: Record<string, PortalPadInput> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};
const shortcuts: Record<string, PortalPadInput> = {
  '/': 'search',
  '?': 'start',
  '[': 'earlier',
  ']': 'later',
};

// Reuse Mantine's own listbox, menu and modal semantics. Synthetic events
// dispatched here must never re-enter the portal's keyboard shortcuts.
const forwarded = new WeakSet<KeyboardEvent>();
function sendKey(element: HTMLElement, key: string) {
  const event = new KeyboardEvent('keydown', {
    key,
    code: key,
    bubbles: true,
    cancelable: true,
  });
  forwarded.add(event);
  element.dispatchEvent(event);
}

function cycleOption(field: HTMLSelectElement) {
  const choices = Array.from(field.options).filter((option) => !option.disabled);
  const next = choices[(choices.indexOf(field.selectedOptions[0]) + 1) % choices.length];
  if (next) {
    field.value = next.value;
    field.dispatchEvent(
      new Event('change', {
        bubbles: true,
      }),
    );
  }
}

function sameHint(previous: FocusHint, next: FocusHint) {
  let key: keyof FocusHint;
  for (key in next) if (previous[key] !== next[key]) return false;
  return true;
}

export function PortalNavigation({
  sections,
  sectionIndex,
  closeDrawer,
  openKeyboard,
}: PortalNavigationProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const history = usePortalHistory();
  const [mode, setMode] = useState<InputMode>();
  const [hint, setHint] = useState<FocusHint>();
  const previousFocus = useRef<
    | {
        item: HTMLElement;
        path: string;
      }
    | undefined
  >(undefined);
  const [overlay, setOverlay] = useState(false);
  const pendingSearch = useRef(false);
  const editor = location.pathname === '/player-controls';
  const home = location.pathname === '/';
  const active = !editor || overlay;

  useLayoutEffect(() => {
    if (!mode) return;
    document.documentElement.dataset.navigationInput = mode;
    // The first directional input can land before the hint bar reserves its space.
    // Home already reserves it, and an instant scroll would cancel the transition.
    const focused = document.activeElement;
    if (
      focused instanceof HTMLElement &&
      focused.closest('main') &&
      isTarget(focused) &&
      !focused.closest('[data-controller-spotlight], [data-home-shelves] [data-controller-shelf]')
    )
      focused.scrollIntoView({
        block: 'nearest',
        inline: 'nearest',
        behavior: 'instant',
      });
    return () => {
      delete document.documentElement.dataset.navigationInput;
    };
  }, [
    mode,
  ]);

  const describe = (item: HTMLElement, layer?: HTMLElement) => {
    if (!layer) {
      previousFocus.current = {
        item,
        path: location.pathname,
      };
      history.remember(item);
    }
    const next = describeFocus(
      item,
      !!layer || item.matches('[role="combobox"][aria-expanded="true"]'),
    );
    setHint((previous) => (previous && sameHint(previous, next) ? previous : next));
  };

  const landing = (layer?: HTMLElement) => {
    if (layer) return firstControl(layer);
    const main = document.querySelector<HTMLElement>('main');
    if (!main) return;
    const previous = previousFocus.current;
    if (previous?.path === location.pathname && isTarget(previous.item)) return previous.item;
    const restored = history.restore(main);
    if (restored && isTarget(restored)) return restored;
    if (main.querySelector('[data-controller-loading]')) return;
    if (
      main.querySelector('.romd-loading-placeholder, [data-controller-default]:disabled') &&
      !main.querySelector('[data-controller-default]:not(:disabled)')
    )
      return;
    const header = document.querySelector<HTMLElement>('[data-controller-header]');
    return firstControl(main) ?? (header ? firstControl(header) : undefined);
  };

  const sync = useEffectEvent(() => {
    const layer = topLayer();
    setOverlay(!!layer);
    if (!mode || (editor && !layer)) return;
    const current = document.activeElement;
    if (pendingSearch.current && layer) {
      const field = layer.querySelector<HTMLInputElement>('[data-controller-search] input');
      if (field) {
        pendingSearch.current = false;
        openKeyboard(field);
      }
    }
    // React can reuse the focused DOM node across two routes. A new page
    // must still choose its own landing control or restore its saved card.
    const changedPage = previousFocus.current && previousFocus.current.path !== location.pathname;
    if (
      (!changedPage ||
        layer ||
        current?.matches('[data-title-card-link], [data-console-card], [data-collection-card]')) &&
      current instanceof HTMLElement &&
      isTarget(current) &&
      (layer ? layer.contains(current) : !!current.closest('main, [data-controller-header]'))
    ) {
      describe(current, layer);
      return;
    }
    const next = landing(layer);
    if (next) {
      focusControl(next);
      describe(next, layer);
    } else setHint(undefined);
  });

  // The shell remains mounted across lazy pages. Restore focus when the next
  // real control arrives, including portals, with no timer racing user input.
  useEffect(() => {
    if (!mode && !editor) return;
    let frame = 0;
    const queue = () => {
      if (!frame)
        frame = window.requestAnimationFrame(() => {
          frame = 0;
          sync();
        });
    };
    const observer = new MutationObserver(queue);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'aria-expanded',
        'aria-pressed',
        'aria-disabled',
        'disabled',
        'hidden',
        'inert',
        'data-controller-drawer',
        'data-controller-position',
        'data-controller-label',
        'data-controller-select',
      ],
    });
    document.addEventListener('focusin', queue);
    queue();
    return () => {
      observer.disconnect();
      document.removeEventListener('focusin', queue);
      window.cancelAnimationFrame(frame);
    };
  }, [
    mode,
    editor,
  ]);

  const release = useCallback(() => {
    pendingSearch.current = false;
    previousFocus.current = undefined;
    setMode(undefined);
    setHint(undefined);
  }, []);

  function search(controller: boolean) {
    pendingSearch.current = controller;
    control('search')?.click();
  }

  function perform(input: PortalPadInput, source: InputMode) {
    const pad = source === 'controller';
    const layer = topLayer();
    if (editor && !layer) return;
    if (input === 'filters' && (layer || !control('filters'))) return;
    if (pad) window.dispatchEvent(new Event('romd-controller-input'));
    setMode(source);
    const focused = document.activeElement;
    const item =
      focused instanceof HTMLElement && isTarget(focused) && (!layer || layer.contains(focused))
        ? focused
        : undefined;

    if (item) describe(item, layer);
    if (item?.matches('[role="combobox"][aria-expanded="true"]')) {
      if (input === 'up' || input === 'down')
        return sendKey(item, input === 'down' ? 'ArrowDown' : 'ArrowUp');
      if (input === 'select') return sendKey(item, 'Enter');
      if (input === 'back') return sendKey(item, 'Escape');
      if (input !== 'left' && input !== 'right') return;
    }

    const keys = layer?.querySelector<HTMLElement>('[data-controller-keyboard]');
    if (input === 'back') {
      if (keys) return control('cancel', keys)?.click();
      if (layer?.hasAttribute('data-controller-drawer')) {
        closeDrawer();
        return focusControl(control('drawer') ?? undefined);
      }
      if (layer) return sendKey(item ?? layer, 'Escape');
      const parent = item && tabBackTarget(item);
      if (parent) return focusControl(parent);
      if (!home) return history.back();
      const first = document.querySelector<HTMLElement>('main');
      const start = first && firstControl(first);
      if (start && start !== item) {
        if (!start.closest('[data-controller-spotlight]')) window.scrollTo(0, 0);
        focusControl(start);
      } else release();
      return;
    }
    if (layer && (input === 'earlier' || input === 'later')) {
      const tabs = Array.from(
        layer.querySelectorAll<HTMLElement>('[data-appearance-tabs] [role="tab"]:not(:disabled)'),
      );
      const index = tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
      if (index >= 0) {
        const target = tabs[(index + (input === 'earlier' ? -1 : 1) + tabs.length) % tabs.length];
        focusControl(target);
        target.click();
      }
      return;
    }
    if (!layer) {
      if (input === 'earlier' || input === 'later') {
        const index =
          (Math.max(0, sectionIndex) + (input === 'earlier' ? -1 : 1) + sections.length) %
          sections.length;
        void navigate(sections[index].path);
        return;
      }
      if (input === 'search') return search(pad);
      if (input === 'filters') return control('filters')?.click();
      if (input === 'start') {
        control('guide')?.click();
        return;
      }
    }
    if (keys && input === 'start') return control('done', keys)?.click();
    if (layer && input === 'start' && control('apply-filters', layer))
      return control('apply-filters', layer)?.click();
    if (input === 'start' && layer?.querySelector('[data-controller-guide]'))
      return sendKey(item ?? layer, 'Escape');
    if (!item) {
      const target = landing(layer);
      if (
        !layer &&
        input === 'left' &&
        target?.closest('.romd-browse-results, [data-directory-results]')
      )
        return moveFocus(target, 'left');
      if (
        input === 'down' &&
        target?.closest('[data-controller-spotlight]') &&
        focusFirstShelf(target)
      )
        return;
      focusControl(target);
      return;
    }
    if (input === 'alternate') {
      alternateAction(item)?.button?.click();
      return;
    }
    if (
      input === 'select' &&
      item.matches('[data-appearance-tabs] [role="tab"][aria-selected="true"]')
    )
      return moveFocus(item, 'down', layer);
    if (input === 'select') {
      if (item.matches('[data-controller-tabs] [role="tab"][aria-selected="true"]'))
        return moveFocus(item, 'down');
      if (item instanceof HTMLSelectElement) return cycleOption(item);
      if (
        item instanceof HTMLInputElement &&
        [
          'text',
          'search',
        ].includes(item.type) &&
        !item.readOnly &&
        !keys &&
        !item.matches('[role="combobox"]')
      ) {
        openKeyboard(item);
        return;
      }
      item.click();
      return;
    }
    if (input === 'left' || input === 'right' || input === 'up' || input === 'down') {
      if (layer?.closest('[data-controller-gallery]') && (input === 'left' || input === 'right'))
        return sendKey(item, input === 'left' ? 'ArrowLeft' : 'ArrowRight');
      moveFocus(item, input, layer);
    }
  }

  usePortalGamepad(
    active,
    (input) => perform(input, 'controller'),
    () => {
      if (mode === 'controller') release();
    },
  );

  const keydown = useEffectEvent((event: KeyboardEvent) => {
    if (forwarded.has(event) || event.defaultPrevented || event.isComposing || !active) return;
    if (event.key === 'Tab') return release();
    if (
      event.key === 'Enter' &&
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey
    ) {
      const layer = topLayer();
      const apply = layer && control('apply-filters', layer);
      if (apply && !event.repeat) {
        event.preventDefault();
        apply.click();
      }
      return;
    }
    if (event.metaKey || event.altKey || event.ctrlKey || (event.shiftKey && event.key !== '?'))
      return;
    const target = event.target;
    // Preserve editing, browser shortcuts and widget-specific keyboard behaviour.
    if (
      target instanceof HTMLElement &&
      target.closest('input, textarea, select, [contenteditable="true"], [role="menu"]')
    ) {
      const verticalSearch =
        target.matches(
          'main input[type="search"], [data-controller-search] input, [data-controller-facet]',
        ) &&
        (event.key === 'ArrowDown' || event.key === 'ArrowUp');
      if (!verticalSearch) return release();
    }
    if (
      target instanceof HTMLElement &&
      target.closest('[role="dialog"]') &&
      !directions[event.key]
    )
      return;
    const direction = directions[event.key];
    let input = direction ?? shortcuts[event.key];
    if (event.key.toLowerCase() === 'f' && !topLayer() && control('filters')) input = 'filters';
    if (mode && event.key.toLowerCase() === 'x') input = 'alternate';
    if (event.key === 'Escape') {
      const drawer = target instanceof HTMLElement && target.closest('[data-controller-drawer]');
      // Typing in global search releases directional mode. Its results still
      // support Back immediately, before the user has pressed another arrow.
      // Empty and failed searches land on Filters, outside the results grid.
      const searchResults = location.pathname === '/library' && location.state?.catalogSearch;
      if (drawer || ((mode || searchResults) && !topLayer())) input = 'back';
    }
    if (!input || (event.repeat && !direction)) return;
    event.preventDefault();
    perform(input, 'arrows');
  });
  useEffect(() => {
    const handle = (event: KeyboardEvent) => keydown(event);
    const pointer = (event: PointerEvent) => {
      if (mode && (event.type !== 'pointermove' || event.movementX || event.movementY)) release();
    };
    window.addEventListener('keydown', handle);
    window.addEventListener('pointermove', pointer);
    window.addEventListener('pointerdown', pointer);
    window.addEventListener('wheel', release);
    return () => {
      window.removeEventListener('keydown', handle);
      window.removeEventListener('pointermove', pointer);
      window.removeEventListener('pointerdown', pointer);
      window.removeEventListener('wheel', release);
    };
  }, [
    release,
    mode,
  ]);

  if (!mode || !hint || !active) return null;
  return (
    <NavigationHints
      mode={mode}
      hint={hint}
      home={home}
    />
  );
}
