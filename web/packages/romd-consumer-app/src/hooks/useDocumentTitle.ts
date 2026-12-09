import { useEffect } from 'react';

const applicationName = 'ROMD';

/** Names the browser tab after the page; a page still loading its subject shows the application name alone. */
export function useDocumentTitle(pageTitle: string | undefined) {
  useEffect(() => {
    document.title = pageTitle ? `${pageTitle} · ${applicationName}` : applicationName;
  }, [
    pageTitle,
  ]);
}
