import { notifications } from '@mantine/notifications';
import type { UseMutationResult } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

export const addToSuccessId = 'add-to-success';

// Lock on the click itself. React Query notifies observers asynchronously, so a
// second click can otherwise submit the same review before isPending arrives.
export function useSelectionSave<Data, Error, Input, Context>(
  save: UseMutationResult<Data, Error, Input, Context>,
) {
  const [phase, setPhase] = useState<'sent' | 'spinner' | 'slow'>();
  // A previous success can cover the new review's close button on phones.
  useEffect(() => {
    notifications.hide(addToSuccessId);
  }, []);
  const sending = phase !== undefined;
  const pending = sending || save.isPending;

  useEffect(() => {
    if (!sending) return;
    const spinner = window.setTimeout(() => setPhase((current) => current && 'spinner'), 350);
    const slow = window.setTimeout(() => setPhase((current) => current && 'slow'), 1000);
    return () => {
      window.clearTimeout(spinner);
      window.clearTimeout(slow);
    };
  }, [
    sending,
  ]);

  return {
    pending,
    slow: phase === 'slow',
    buttonProps: {
      'aria-busy': pending,
      loading: phase === 'spinner' || phase === 'slow',
    },
    submit(input: Input) {
      if (pending) return;
      setPhase('sent');
      save.mutate(input, {
        onSettled: () => setPhase(undefined),
      });
    },
  };
}

export function gamesLabel(count: number) {
  return count.toLocaleString() + (count === 1 ? ' game' : ' games');
}
