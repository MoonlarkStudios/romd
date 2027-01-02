import { Badge, Group, Skeleton, Title, Tooltip } from '@mantine/core';
import { type ReactNode, useId } from 'react';
import classes from './Libraries.module.css';

export function LibraryHeader({
  back,
  name,
  status,
  actions,
  extras,
  children,
}: {
  back: ReactNode;
  name?: string;
  status?: string | null;
  actions: ReactNode;
  extras?: ReactNode;
  children: ReactNode;
}) {
  const descriptionId = useId();
  const draft = status === 'Draft';
  const explanation = draft
    ? 'Review the games in this draft, then publish it to make them available to its audience.'
    : status === 'Unpublished changes'
      ? 'Your audience keeps the published library until these changes are published.'
      : undefined;

  return (
    <header className={classes.libraryHeader}>
      <Group
        justify="space-between"
        gap="xs"
      >
        {back}
        {extras}
      </Group>
      <div className={classes.libraryTitle}>
        <Group
          gap="sm"
          miw={0}
        >
          {name ? (
            <Title
              order={1}
              className={classes.heading}
            >
              {name}
            </Title>
          ) : (
            <Skeleton
              w={180}
              h={32}
            />
          )}
          {name && (
            <Tooltip
              label={explanation}
              disabled={!explanation}
              multiline
              maw={280}
              withArrow
            >
              <Badge
                variant="light"
                color={
                  status === 'Needs attention'
                    ? 'red'
                    : status === 'Unpublished changes'
                      ? 'orange'
                      : 'teal'
                }
                role="status"
                aria-label="Publication status"
                aria-describedby={explanation ? descriptionId : undefined}
              >
                {draft ? 'Unpublished draft' : (status ?? 'Live')}
              </Badge>
            </Tooltip>
          )}
        </Group>
        {explanation && (
          <span
            hidden
            id={descriptionId}
          >
            {explanation}
          </span>
        )}
        <Group gap="xs">{actions}</Group>
      </div>
      {children}
    </header>
  );
}
