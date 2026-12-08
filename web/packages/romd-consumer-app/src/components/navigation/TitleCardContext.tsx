import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { createContext, type ReactNode, useState } from 'react';

/** The card a title link sits in: its return context and the preview for its title page. */
export const TitleCardContext = createContext<ConsumerTitleCard | null>(null);

export const TitlePreviewContext = createContext<{
  title: ConsumerTitleCard | null;
  show: (title: ConsumerTitleCard) => void;
} | null>(null);

/** Keeps the last opened card so its title page can draw the header before the full title loads. */
export function TitlePreviewScope({ children }: { children: ReactNode }) {
  const [title, show] = useState<ConsumerTitleCard | null>(null);
  return (
    <TitlePreviewContext
      value={{
        title,
        show,
      }}
    >
      {children}
    </TitlePreviewContext>
  );
}
