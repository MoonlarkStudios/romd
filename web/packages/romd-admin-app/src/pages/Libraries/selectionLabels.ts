import { exclusionReasons } from './libraryEvaluation';
export const labels: Record<string, string> = {
  ...exclusionReasons,
  OnShelf: 'Will appear on shelf',
  LeavingShelf: 'Will leave shelf',
  UnchangedShelf: 'Already on shelf',
  OutsideDraft: 'Hidden from this shelf',
  NewlyIncluded: 'New in draft',
  AlreadyIncluded: 'Already in draft',
  ContentRating: 'Above rating limit',
  UnknownRatingNeedsReview: 'Unrated · needs review',
  UnknownRatingHidden: 'Unrated · hidden',
  Untracked: 'Not tracked',
  MissingRom: 'No eligible local files',
  NoLinkedRelease: 'No linked release',
  NotInIncludeList: 'Outside handpicked games',
};
