import { reviewReturnPath, titleReturnPath } from '../../components/Title/reviewHandoff';

export const libraryTabs = [
  [
    'browse',
    'Browse games',
  ],
  [
    'sources',
    'Sources',
  ],
  [
    'limits',
    'Audience limits',
  ],
  [
    'collections',
    'Shelves',
  ],
  [
    'access',
    'People',
  ],
  [
    'preview',
    'Preview',
  ],
  [
    'overview',
    'Overview',
  ],
];

// Carry only directory filters and the inspection origin across library tabs.
export function libraryDirectory(params: URLSearchParams) {
  const search = params.get('q') ?? '';
  const rawStatus = params.get('status');
  const status = rawStatus === 'unpublished' || rawStatus === 'invalid' ? rawStatus : '';
  const inspect = params.get('inspect');
  const review = reviewReturnPath(params.get('reviewReturn'));
  const title = titleReturnPath(params.get('titleReturn'));
  const directory = new URLSearchParams();
  if (search) directory.set('q', search);
  if (status) directory.set('status', status);
  if (inspect) {
    directory.set('inspect', inspect);
    if (review) directory.set('reviewReturn', review);
    else if (title) directory.set('titleReturn', title);
  }
  const workspace = new URLSearchParams(
    inspect
      ? {
          tab: 'preview',
        }
      : {},
  );
  for (const [key, value] of directory) workspace.set(key, value);
  return {
    search,
    status,
    inspect,
    origin: inspect && (review || title),
    originLabel: review ? 'Back to review' : 'Back to title',
    directoryPath: directory.size ? `/libraries?${directory}` : '/libraries',
    workspaceSearch: workspace.size ? `?${workspace}` : '',
  };
}

// Keep inspection and directory origins while replacing the previous drill-down.
export function previewPath(params: URLSearchParams, selection: Record<string, string>) {
  const next = new URLSearchParams(params);
  for (const key of [
    'mode',
    'section',
    'filter',
    'search',
    'shelf',
    'reason',
    'placements',
  ])
    next.delete(key);
  next.set('tab', 'preview');
  for (const [key, value] of Object.entries(selection)) next.set(key, value);
  return `?${next}`;
}
