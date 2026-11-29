import { forwardRef, useContext } from 'react';
import { Link, type LinkProps, useLocation, useNavigate } from 'react-router';
import {
  TitleCardContext,
  TitleCardTransitionContext,
  visibleTitleCover,
} from './TitleCardTransition';
import {
  captureReturnScroll,
  DestinationNavigationName,
  type TitleCardLinkRole,
  titleOrigin,
  titleRailKey,
} from './titleNavigation';

interface TitleLinkProps extends LinkProps {
  cardLinkRole?: TitleCardLinkRole;
}

/** Canonical title/play URLs with per-entry return context. Modified clicks remain normal links. */
export const TitleLink = forwardRef<HTMLAnchorElement, TitleLinkProps>(function TitleLink(
  { onClick, state, cardLinkRole = 'title', ...props },
  ref,
) {
  const location = useLocation();
  const navigate = useNavigate();
  const name = useContext(DestinationNavigationName);
  const card = useContext(TitleCardContext);
  const cardTransition = useContext(TitleCardTransitionContext);
  const titleCard = card && props.to === `/titles/${card.id}` ? card : null;
  const origin = titleOrigin(location, name);
  const navigationState = {
    ...state,
    titleReturn: origin,
  };
  return (
    <Link
      {...props}
      ref={ref}
      state={navigationState}
      data-title-card-link={titleCard?.id}
      data-title-card-link-role={titleCard ? cardLinkRole : undefined}
      onClick={(event) => {
        onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          (props.target && props.target !== '_self') ||
          props.reloadDocument
        )
          return;
        event.preventDefault();
        const isReturnPage =
          origin.href === `${location.pathname}${location.search}${location.hash}`;
        const titleReturn = isReturnPage
          ? {
              ...origin,
              scroll: captureReturnScroll(),
            }
          : origin;
        if (titleCard && isReturnPage) {
          titleReturn.titleCard = {
            titleId: titleCard.id,
            entryKey: location.key,
            linkRole: cardLinkRole,
            railKey: titleRailKey(event.currentTarget),
          };
          if (cardTransition?.motionAllowed) {
            const cover = visibleTitleCover(titleCard.id, titleReturn.titleCard.railKey);
            cardTransition.select({
              title: titleCard,
              sourcePath: location.pathname,
              card: titleReturn.titleCard,
              coverWidth: cover?.getBoundingClientRect().width,
            });
          }
        }
        void navigate(props.to, {
          state: {
            ...navigationState,
            titleReturn,
          },
          replace: props.replace,
          preventScrollReset: props.preventScrollReset,
          viewTransition:
            props.viewTransition || Boolean(titleCard && cardTransition?.motionAllowed),
        });
      }}
    />
  );
});
