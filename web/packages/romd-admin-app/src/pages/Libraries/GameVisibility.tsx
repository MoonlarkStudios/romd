import { Alert, Button, Group, Skeleton, Stack, Text } from '@mantine/core';
import type { Library, LibraryPreviewTitle, RatingBoard } from '@romd/admin-api-client';
import { IconCircleCheck, IconCircleMinus, IconEye, IconEyeOff } from '@tabler/icons-react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { titleSectionPath } from '../../components/Title/titleSections';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import type { useLibraryTitleVisibility } from '../../hooks/api/useLibraryManagement';
import { boardLabel } from '../TitleDetail/contentRatings';
import { ExceptionReview } from './ExceptionReview';
import classes from './Libraries.module.css';
import { exclusionReasons } from './libraryEvaluation';

export function previewGameFacts({ id, isTracked, isPlayable }: LibraryPreviewTitle) {
  return {
    id,
    isTracked,
    isPlayable,
  };
}

export function GameVisibility({
  visibility,
  collectionLibrary,
}: {
  visibility: ReturnType<typeof useLibraryTitleVisibility>;
  collectionLibrary?: Pick<Library, 'id' | 'name'>;
}) {
  const { pathname, search, state } = useLocation();
  const [params] = useSearchParams();
  if (visibility.isPending)
    return (
      <Skeleton
        h={70}
        aria-label="Checking game visibility"
      />
    );
  if (visibility.isError)
    return (
      <Alert color="red">
        {visibility.error.message}{' '}
        <Button
          variant="subtle"
          size="compact-sm"
          onClick={() => void visibility.refetch()}
        >
          Retry
        </Button>
      </Alert>
    );
  const game = visibility.data;
  const returnTo = `${pathname}${search}`;
  const ratingIssue = [
    'ContentRating',
    'RefusedClassification',
    'UnknownRatingHidden',
    'UnknownRatingNeedsReview',
  ].some((reason) => game.reason === reason);
  const releaseIssue =
    [
      'MissingRom',
      'NoLinkedRelease',
      'ExcludedDat',
    ].some((reason) => game.reason === reason) ||
    (game.isEligible && !game.isOwned);
  const facts = state?.previewGame?.id === game.titleId ? state.previewGame : undefined;
  const section = ratingIssue
    ? 'ratings'
    : game.reason === 'Untracked' || (game.isEligible && facts?.isTracked === false)
      ? 'metadata'
      : releaseIssue || (game.isEligible && facts?.isPlayable === false)
        ? 'releases'
        : undefined;
  const selection = new URLSearchParams(params);
  selection.set('tab', 'exceptions');
  selection.set('choiceGame', game.titleId);
  const readyToPublish = game.needsPublish && game.isEligible && game.isOwned && !game.isPublished;
  const VisibilityIcon = game.isPublished ? IconEye : IconEyeOff;
  const eligibleAndOwned = game.isEligible && game.isOwned;
  const RuleIcon = eligibleAndOwned ? IconCircleCheck : IconCircleMinus;
  const returnState = collectionLibrary
    ? {
        collectionReturnTo: returnTo,
      }
    : {
        libraryReturnTo: returnTo,
      };
  return (
    <Stack gap="xs">
      {!collectionLibrary && <Text fw={650}>{game.titleName}</Text>}
      <div className={classes.comparison}>
        <Stack
          className={classes.comparisonItem}
          gap={4}
        >
          <Text
            size="xs"
            c="dimmed"
          >
            Published library
          </Text>
          <Text
            size="sm"
            fw={600}
          >
            <VisibilityIcon
              size={16}
              aria-hidden
              className={classes.comparisonIcon}
              data-positive={game.isPublished || undefined}
            />
            {!game.hasPublication
              ? 'Library not published'
              : game.isPublished
                ? 'Visible to this audience'
                : 'Hidden from this audience'}
          </Text>
          {!collectionLibrary && game.needsPublish && game.hasPublication && (
            <Text size="sm">Publish changes to update what this audience can see.</Text>
          )}
        </Stack>
        <Stack
          className={classes.comparisonItem}
          gap={4}
        >
          <Text
            size="xs"
            c="dimmed"
          >
            Current saved rules
          </Text>
          <Text
            size="sm"
            fw={600}
          >
            <RuleIcon
              size={16}
              aria-hidden
              className={classes.comparisonIcon}
              data-positive={eligibleAndOwned || undefined}
            />
            {game.isEligible
              ? game.isOwned
                ? 'Eligible and owned'
                : 'Eligible without owned files'
              : 'Excluded'}
          </Text>
          {collectionLibrary && game.isEligible && !game.isOwned && (
            <Text size="sm">Only games with owned releases appear on a collection shelf.</Text>
          )}
          {game.reason && (
            <Text size="sm">
              {exclusionReasons[game.reason] ?? 'Does not meet the saved rules.'}
            </Text>
          )}
          {game.ratingBoard && game.ratingCategory && (
            <Text
              size="xs"
              c="dimmed"
            >
              {boardLabel(game.ratingBoard as RatingBoard)} {game.ratingCategory}
              {game.ratingAge != null && ` · Ages ${game.ratingAge}+`}
            </Text>
          )}
        </Stack>
      </div>
      {game.exception && <Text size="sm">Allowed by a library exception</Text>}
      {game.exception && (
        <ExceptionReview
          exceptions={[
            game.exception,
          ]}
        />
      )}
      {collectionLibrary && readyToPublish && (
        <Text size="sm">Publishing {collectionLibrary.name} will include this game.</Text>
      )}
      {collectionLibrary && game.needsPublish && game.isPublished && !game.isEligible && (
        <Text
          c="orange"
          size="sm"
        >
          Publishing the saved rules will hide this game from {collectionLibrary.name}.
        </Text>
      )}
      <Group gap="xs">
        {collectionLibrary && readyToPublish && (
          <Button
            component={Link}
            {...workspaceActionProps}
            to={`/libraries/${collectionLibrary.id}?review=publication`}
            state={returnState}
          >
            Review publication
          </Button>
        )}
        {section && (
          <Button
            component={Link}
            {...workspaceActionProps}
            to={titleSectionPath(game.titleId, section)}
            state={returnState}
            variant="light"
            size="sm"
          >
            {section === 'ratings'
              ? 'Open ratings'
              : section === 'metadata'
                ? 'Review tracking'
                : 'Open releases'}
          </Button>
        )}
        {!collectionLibrary && (
          <Button
            component={Link}
            to={`?${selection}`}
            state={state}
            variant="subtle"
            {...workspaceActionProps}
          >
            Manage exception
          </Button>
        )}
        {collectionLibrary && (
          <Button
            component={Link}
            to={`/libraries/${collectionLibrary.id}?tab=games`}
            state={returnState}
            variant={section || readyToPublish ? 'subtle' : 'light'}
            {...workspaceActionProps}
          >
            Review library policy
          </Button>
        )}
      </Group>
    </Stack>
  );
}
