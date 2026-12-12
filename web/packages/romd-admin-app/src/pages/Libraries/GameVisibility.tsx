import { Alert, Button, SimpleGrid, Skeleton, Stack, Text } from '@mantine/core';
import type { RatingBoard } from '@romd/admin-api-client';
import { Link, useLocation } from 'react-router';
import { titleSectionPath } from '../../components/Title/titleSections';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import type { useLibraryTitleVisibility } from '../../hooks/api/useLibraryManagement';
import { boardLabel } from '../TitleDetail/contentRatings';
import classes from './Libraries.module.css';
import { exclusionReasons } from './libraryEvaluation';

export function GameVisibility({
  visibility,
  collection = false,
}: {
  visibility: ReturnType<typeof useLibraryTitleVisibility>;
  collection?: boolean;
}) {
  const { pathname, search } = useLocation();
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
  const section = ratingIssue ? 'ratings' : releaseIssue || collection ? 'releases' : undefined;
  return (
    <Stack gap="xs">
      <Text fw={650}>{game.titleName}</Text>
      <SimpleGrid
        cols={{
          base: 1,
          sm: 2,
        }}
        spacing="sm"
      >
        <Stack
          className={classes.overviewStat}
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
            {!game.hasPublication
              ? 'Library not published'
              : game.isPublished
                ? 'Visible to this audience'
                : 'Hidden from this audience'}
          </Text>
          {game.needsPublish && game.hasPublication && (
            <Text size="sm">Publish changes to update what this audience can see.</Text>
          )}
        </Stack>
        <Stack
          className={classes.overviewStat}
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
            {game.isEligible
              ? game.isOwned
                ? 'Eligible and owned'
                : 'Eligible without owned files'
              : 'Excluded'}
          </Text>
          {collection && game.isEligible && !game.isOwned && (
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
      </SimpleGrid>
      {section && (
        <Button
          component={Link}
          {...workspaceActionProps}
          to={titleSectionPath(game.titleId, section)}
          state={
            collection
              ? {
                  collectionReturnTo: returnTo,
                }
              : {
                  libraryReturnTo: returnTo,
                }
          }
          variant="light"
          size="compact-sm"
          style={{
            alignSelf: 'flex-start',
          }}
        >
          {section === 'ratings' ? 'Open ratings' : 'Open releases'}
        </Button>
      )}
    </Stack>
  );
}
