import { Alert, Group, Stack, Text } from '@mantine/core';
import type { LibraryExceptionReview } from '@romd/admin-api-client';
import { labels } from './selectionLabels';

function reasonText(item: LibraryExceptionReview) {
  if (!item.reasons.length)
    return item.minimumAge == null ? 'Rating changed' : `Now rated ${item.minimumAge}+`;
  return item.reasons
    .map((reason) => {
      if (reason === 'ContentRating' && item.minimumAge != null && item.maximumAge != null)
        return `Rated ${item.minimumAge}+. The age limit is ${item.maximumAge}+.`;
      return labels[reason] ?? reason;
    })
    .join(' · ');
}

export function refusedGames(exceptions?: LibraryExceptionReview[]) {
  return exceptions?.filter((item) => item.reasons.includes('RefusedClassification')) ?? [];
}

export function ExceptionReview({
  exceptions,
  publication = false,
}: {
  exceptions?: LibraryExceptionReview[];
  publication?: boolean;
}) {
  const blocked = refusedGames(exceptions);
  const displayed =
    exceptions?.filter((item) => !blocked.includes(item) && (publication || item.reasons.length)) ??
    [];
  if (!displayed.length && !blocked.length) return null;
  const groups = new Map<string, LibraryExceptionReview[]>();
  for (const item of displayed) {
    const key = reasonText(item);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return (
    <>
      {!!blocked.length && (
        <Alert
          color="red"
          title="Cannot allow games with a refused classification"
        >
          {blocked.map((i) => i.name).join(', ')}
        </Alert>
      )}
      {!!displayed.length && (
        <Alert
          color="orange"
          title={
            publication
              ? 'Review these exceptions'
              : displayed.length === 1
                ? 'Bypasses audience limits'
                : `${displayed.length} games bypass audience limits`
          }
        >
          <Stack
            gap="xs"
            mah={220}
            style={{
              overflowY: 'auto',
            }}
          >
            {Array.from(groups, ([reason, items]) => (
              <div key={reason}>
                <Text
                  size="sm"
                  fw={600}
                >
                  {reason}
                </Text>
                <Group gap="xs">
                  <Text size="sm">{items.map((item) => item.name).join(', ')}</Text>
                </Group>
              </div>
            ))}
          </Stack>
        </Alert>
      )}
    </>
  );
}
