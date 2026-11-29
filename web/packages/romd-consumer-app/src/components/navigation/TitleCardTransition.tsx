import { useReducedMotion } from '@mantine/hooks';
import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from 'react';
import { useLocation, useViewTransitionState } from 'react-router';
import { type TitleCardReturn, titleRailKey } from './titleNavigation';

interface TitleCardSelection {
  title: ConsumerTitleCard;
  sourcePath: string;
  card: TitleCardReturn;
  coverWidth?: number;
}

export const TitleCardContext = createContext<ConsumerTitleCard | null>(null);
export const TitleCardTransitionContext = createContext<{
  selection: TitleCardSelection | null;
  select: (selection: TitleCardSelection) => void;
  motionAllowed: boolean;
  animating: boolean;
} | null>(null);

/** The data router coordinates snapshots for the originating page and title. */
export function TitleCardTransitionScope({ children }: { children: ReactNode }) {
  const [selection, select] = useState<TitleCardSelection | null>(null);
  const reducedMotion = useReducedMotion(undefined, {
    getInitialValueInEffect: false,
  });
  const motionAllowed = !reducedMotion && typeof document.startViewTransition === 'function';
  const source = useViewTransitionState(selection?.sourcePath ?? '/');
  const title = useViewTransitionState(`/titles/${selection?.title.id ?? ''}`);
  const animating = motionAllowed && Boolean(selection) && source && title;

  return (
    <TitleCardTransitionContext
      value={{
        selection,
        select,
        motionAllowed,
        animating,
      }}
    >
      {children}
    </TitleCardTransitionContext>
  );
}

export function visibleTitleCover(titleId: string, railKey?: string) {
  const headerBottom =
    document.querySelector('.romd-consumer-shell header')?.getBoundingClientRect().bottom ?? 0;
  return Array.from(document.querySelectorAll<HTMLElement>('[data-title-cover]')).find((cover) => {
    if (cover.dataset.titleCover !== titleId || titleRailKey(cover) !== railKey) return false;
    const image = cover.querySelector('img');
    if (!image?.naturalWidth) return false;
    const bounds = cover.getBoundingClientRect();
    const railBounds = cover.closest('[data-navigation-rail]')?.getBoundingClientRect();
    const style = getComputedStyle(image);
    return (
      style.visibility === 'visible' &&
      Number(style.opacity) > 0 &&
      bounds.width > 0 &&
      bounds.height > 0 &&
      bounds.bottom > headerBottom &&
      bounds.top < window.innerHeight &&
      bounds.right > Math.max(0, railBounds?.left ?? 0) &&
      bounds.left < Math.min(window.innerWidth, railBounds?.right ?? window.innerWidth)
    );
  });
}

export function useTitleCardArtwork() {
  const card = useContext(TitleCardContext);
  const transition = useContext(TitleCardTransitionContext);
  // Reuse the source width on return, including for cards remounting in a scrolled shelf.
  const transitionWidth =
    card && transition?.animating && transition.selection?.title.id === card.id
      ? transition.selection.coverWidth
      : undefined;
  return {
    titleCoverId: card?.id,
    transitionWidth,
    priority: Boolean(transitionWidth),
  };
}

export function useTitleCoverCapture() {
  const { pathname } = useLocation();
  const { selection, animating } = useContext(TitleCardTransitionContext) ?? {};
  useLayoutEffect(() => {
    if (!animating || !selection?.coverWidth) return;
    const atSource = pathname === selection.sourcePath;
    if (!atSource && pathname !== `/titles/${selection.title.id}`) return;
    const cover = visibleTitleCover(
      selection.title.id,
      atSource ? selection.card.railKey : undefined,
    );
    if (!cover) return;
    cover.style.viewTransitionName = 'romd-title-cover';
    return () => {
      cover.style.viewTransitionName = '';
    };
  }, [
    pathname,
    animating,
    selection,
  ]);
}
