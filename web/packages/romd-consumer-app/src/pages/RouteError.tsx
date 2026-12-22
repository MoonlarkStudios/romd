import { StatusState } from '../components/status/StatusState';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/** Replaces a page that failed to render or download, such as one from before the last deploy. */
export function RouteError() {
  useDocumentTitle('Something went wrong');
  return (
    <StatusState
      kind="error"
      message="This page could not be shown. ROMD may have been updated since you opened it."
      // React keeps a failed page download for the life of the document.
      onRetry={() => window.location.reload()}
    />
  );
}
