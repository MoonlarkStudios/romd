import { Skeleton } from '@mantine/core';

export type TextSkeletonRole =
  | 'romd-hero'
  | 'romd-page-heading'
  | 'romd-section-heading'
  | 'romd-card-title'
  | 'romd-body'
  | 'romd-metadata'
  | 'romd-eyebrow';

/** One line of a type role, as tall as the text it stands in for, so the text replaces it without moving. */
export function TextSkeleton({ typeRole, width }: { typeRole: TextSkeletonRole; width: string }) {
  return (
    <div
      className={`romd-text-skeleton ${typeRole}`}
      aria-hidden
    >
      <Skeleton
        width={width}
        maw="100%"
        height="0.75em"
        radius="sm"
      />
    </div>
  );
}
