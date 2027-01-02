import { client, type ListLibraryPreviewTitlesData } from '@romd/admin-api-client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { useLocation, useNavigate } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  type EssentialsStage,
  essentialsPage,
  essentialsStats,
} from '../../test/fixtures/essentials';
import { server } from '../../test/msw/server';
import { render } from '../../test/utils/render';
import { AudiencePreview } from './AudiencePreview';

const pageUrl = '*/api/libraries/essentials/preview';
const statsUrl = `${pageUrl}/stats`;
type Query = NonNullable<ListLibraryPreviewTitlesData['query']>;

beforeEach(() =>
  client.setConfig({
    baseUrl: window.location.origin,
  }),
);
afterEach(() => {
  sessionStorage.clear();
  client.setConfig({
    baseUrl: '',
  });
});

function History() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <button
        type="button"
        onClick={() => navigate(-1)}
      >
        Back
      </button>
      <output aria-label="Current URL">{location.search}</output>
    </>
  );
}

function open(stage: EssentialsStage, search = '') {
  const pages: Query[] = [];
  const onInspect = vi.fn();
  const onEditShelves = vi.fn();
  const onReview = vi.fn();
  server.use(
    http.get(statsUrl, ({ request }) => {
      const stats = essentialsStats(stage);
      if (new URL(request.url).searchParams.get('view') === 'Live') {
        stats.draft = null;
        stats.observationId = 'live';
        for (const shelf of stats.collections) shelf.draftCount = null;
      }
      return HttpResponse.json(stats);
    }),
    http.get(pageUrl, ({ request }) => {
      const params = new URL(request.url).searchParams;
      const query: Query = {
        ...Object.fromEntries(params),
        limit: Number(params.get('limit')),
      };
      pages.push(query);
      return HttpResponse.json(essentialsPage(query, stage));
    }),
  );
  render(
    <>
      <History />
      <AudiencePreview
        libraryId="essentials"
        defaultMode={stage === 'published' ? 'Live' : 'Draft'}
        onInspect={onInspect}
        onEditShelves={onEditShelves}
        onReview={onReview}
      />
    </>,
    {
      routerOptions: {
        initialEntries: [
          `/libraries/essentials?tab=preview${search}`,
        ],
      },
    },
  );
  return {
    pages,
    onEditShelves,
    onInspect,
    onReview,
  };
}

function names(selector: string) {
  return Array.from(
    document.querySelectorAll(`figure [inert] ${selector}`),
    (element) => element.textContent,
  );
}

it('previews the saved Essentials Home before publication with the same spotlight and rail order as the consumer', async () => {
  const { pages } = open('draft');
  await screen.findByLabelText('Spotlight');
  expect(screen.getByText('Not published')).toBeVisible();
  expect(screen.getByLabelText('Live')).toBeDisabled();
  expect(pages.map((page) => page.collectionId)).toEqual([
    'A',
    'B',
    'D',
    'F',
    'H',
  ]);
  expect(
    pages.every(
      (page) =>
        page.limit === 24 && page.observationId === 'essentials-draft' && page.view === 'Draft',
    ),
  ).toBe(true);
  expect(names('[data-controller-shelf] h2')).toEqual([
    'Family Night',
    'D',
    'F',
    'H',
    'First Picks',
  ]);
  const spotlight = screen.getByLabelText<HTMLSelectElement>('Spotlight');
  expect(spotlight.options[0].textContent).toMatch(/^First Picks — /);
  expect(screen.queryByText('Edit shelves')).toBeNull();
  expect(Array.from(spotlight.options, (option) => option.value)).toEqual([
    'T01',
    'T17',
    'T24',
  ]);
  fireEvent.change(spotlight, {
    target: {
      value: 'T17',
    },
  });
  const hero = document.querySelector('figure img[src$="/T17/Hero/v1"]');
  expect(hero).toBeInTheDocument();
  expect(document.querySelector('figure img[src$="/T17/Logo/v1"]')).toBeInTheDocument();
  if (hero) fireEvent.error(hero);
  expect(document.querySelector('figure img[src$="/T17/Backdrop/v1"]')).toBeInTheDocument();
  expect(document.querySelector('figure a, figure button')).toBeNull();
  expect(pages).toHaveLength(5);
});

it('offers real destinations when no shelf qualifies for Home without fetching or inventing games', async () => {
  const { pages, onEditShelves } = open('draft');
  server.use(
    http.get(statsUrl, () => {
      const stats = essentialsStats('draft');
      for (const shelf of stats.collections) shelf.isFeatured = false;
      return HttpResponse.json(stats);
    }),
  );
  expect(
    await screen.findByRole('heading', {
      name: 'No featured shelves yet',
    }),
  ).toBeVisible();
  expect(screen.queryByRole('figure')).toBeNull();
  const edit = screen.getByRole('button', {
    name: 'Edit shelves',
  });
  expect(screen.getByText('Star a shelf to feature it on Home.')).toBeVisible();
  expect(
    screen.getByRole('region', {
      name: 'Library preview',
    }),
  ).not.toContainElement(edit);
  fireEvent.click(edit);
  expect(onEditShelves).toHaveBeenCalledOnce();
  fireEvent.click(
    screen.getByRole('link', {
      name: 'View collections',
    }),
  );
  expect(names('.romd-collection-name')).toContain('Family Night');
  expect(pages).toHaveLength(0);
});

it('distinguishes empty starred shelves from a missing star and only offers edits in Draft', async () => {
  open('swap');
  server.use(
    http.get(statsUrl, () => {
      const stats = essentialsStats('swap');
      for (const shelf of stats.collections) {
        shelf.draftCount = 0;
        shelf.liveCount = 0;
      }
      return HttpResponse.json(stats);
    }),
  );
  expect(
    await screen.findByText('Starred shelves have no games this audience can see.'),
  ).toBeVisible();
  expect(screen.getByText('Edit shelves')).toBeVisible();
  await userEvent.click(screen.getByLabelText('Live'));
  await waitFor(() => expect(screen.queryByText('Edit shelves')).toBeNull());
  expect(await screen.findByText('No featured shelves yet')).toBeVisible();
});

it('keeps audience navigation in one scrollable preview and compares changes outside it', async () => {
  const { pages } = open('published');
  const frame = await screen.findByRole('region', {
    name: 'Library preview',
  });
  const audience = within(frame).getByRole('navigation', {
    name: 'Audience content',
  });
  expect(
    within(audience).getByRole('link', {
      name: 'Home',
    }),
  ).toHaveAttribute('aria-current', 'page');
  expect(within(frame).queryByRole('radiogroup')).toBeNull();
  const viewport = await within(frame).findByRole('region', {
    name: 'Consumer presentation',
  });
  expect(viewport).toHaveAttribute('tabindex', '0');
  expect(viewport).toHaveAttribute('data-scrollbars', 'y');
  expect(viewport).not.toContainElement(audience);
  const requests = pages.length;
  fireEvent.click(screen.getByLabelText('Mobile'));
  expect(within(viewport).getByRole('figure')).toHaveAccessibleName(
    'Mobile preview, 390 pixels wide',
  );
  expect(pages).toHaveLength(requests);
  fireEvent.click(within(audience).getByText('Collections'));
  expect(within(frame).getByRole('figure')).toHaveAccessibleName('Mobile preview, 390 pixels wide');
  fireEvent.click(within(audience).getByText('Games'));
  await within(frame).findByText('Show more games');
  expect(screen.getByLabelText('Mobile')).toBeChecked();
  expect(within(frame).getByRole('figure')).toHaveAccessibleName('Mobile preview, 390 pixels wide');
  fireEvent.click(screen.getByLabelText('Changes'));
  expect(await screen.findByText('No games added.')).toBeVisible();
  expect(
    screen.queryByRole('region', {
      name: 'Library preview',
    }),
  ).toBeNull();
  expect(
    screen.queryByRole('radiogroup', {
      name: 'Preview device',
    }),
  ).toBeNull();
});

it('limits six featured collections on Home, then opens an ordered shelf from the full directory and restores focus on Back', async () => {
  const { pages } = open(
    'sixFeatured',
    '&q=family&status=unpublished&inspect=T08&review=publication&reviewReturn=%2Fcatalog%3Fview%3Dreview',
  );
  await screen.findByLabelText('Spotlight');
  expect(pages.map((page) => page.collectionId)).toEqual([
    'A',
    'B',
    'C',
    'D',
    'F',
  ]);
  const user = userEvent.setup();
  await user.click(screen.getByText('Collections'));
  expect(names('.romd-collection-name')).toEqual([
    'First Picks',
    'Family Night',
    'C',
    'D',
    'E',
    'F',
    'G',
    'H',
  ]);
  expect(pages).toHaveLength(5);
  const picker = screen.getByRole('combobox', {
    name: 'Open collection',
  });
  await user.click(picker);
  await user.keyboard('Family{ArrowDown}{Enter}');
  await screen.findByText('Play order');
  const search = screen.getByLabelText('Current URL');
  for (const part of [
    'q=family',
    'status=unpublished',
    'review=publication',
    'reviewReturn=%2Fcatalog%3Fview%3Dreview',
    'inspect=T08',
    'section=shelf',
    'shelf=B',
  ]) {
    expect(search).toHaveTextContent(part);
  }
  expect(names('ol .romd-card-title')).toEqual([
    'T17',
    'T08',
    'T09',
    'T10',
    'T11',
    'T12',
    'T13',
    'T14',
    'T15',
    'T16',
  ]);
  expect(
    document.querySelector('figure ol li:first-child img[src$="/T17/Poster/v1"]'),
  ).toBeInTheDocument();
  expect(document.querySelector('figure ol li:nth-child(5) img')).toBeNull();
  await user.click(screen.getByText('Back'));
  expect(
    screen.getByRole('combobox', {
      name: 'Open collection',
    }),
  ).toHaveFocus();
});

it('keeps Family Night selected across modes, explains the missing handpick and compares the T11 to T68 swap', async () => {
  const { pages, onInspect, onReview } = open('swap', '&section=shelf&shelf=B');
  await screen.findByText('Play order');
  expect(names('ol .romd-card-title')).toHaveLength(9);
  expect(names('ol .romd-card-title')).not.toContain('T11');
  fireEvent.click(screen.getByLabelText('Live'));
  await screen.findByText('Play order');
  expect(names('ol .romd-card-title')).toContain('T11');
  expect(pages.at(-1)).toMatchObject({
    collectionId: 'B',
    view: 'Live',
    observationId: 'live',
  });
  fireEvent.click(screen.getByLabelText('Draft'));
  fireEvent.click(await screen.findByText('Hidden on this shelf (1)'));
  fireEvent.click(await screen.findByLabelText('Why hidden? T11'));
  expect(onInspect).toHaveBeenCalledWith(
    expect.objectContaining({
      id: 'T11',
      reason: 'NotInIncludeList',
    }),
  );
  fireEvent.click(screen.getByText('Games'));
  fireEvent.click(screen.getByLabelText('Changes'));
  expect(await screen.findByText('T68')).toBeVisible();
  expect(await screen.findByLabelText('Why hidden? T11')).toBeVisible();
  expect(screen.getByText(/Not in the handpicked games/)).toBeVisible();
  expect(document.querySelector('figure')).toBeNull();
  fireEvent.click(screen.getByText('Review publication'));
  expect(onReview).toHaveBeenCalledOnce();
});

it('explains empty shelves in Admin, omits them in the draft directory and names the lost shelf in Changes', async () => {
  const { pages } = open('emptyShelf', '&section=shelf&shelf=H');
  expect(await screen.findByText('No visible games in this collection')).toBeVisible();
  expect(pages).toHaveLength(0);
  fireEvent.click(screen.getByText('Collections'));
  expect(names('.romd-collection-name')).toEqual([
    'First Picks',
    'Family Night',
    'C',
    'D',
    'E',
    'F',
    'G',
  ]);
  fireEvent.click(screen.getByLabelText('Changes'));
  expect(await screen.findByText('Becoming empty · H')).toBeVisible();
  await screen.findByText('T67');
  expect(pages.map((page) => page.view)).toEqual([
    'Removed',
  ]);
});

it('loads exact pages of published games without a saved-rules claim and shows no changes after publication', async () => {
  const { pages } = open('published', '&section=games');
  fireEvent.click(await screen.findByText('Show more games'));
  await screen.findByText('48 games loaded');
  fireEvent.click(screen.getByText('Show more games'));
  await screen.findByText('67 games');
  expect(names('li .romd-card-title')).toEqual(
    Array.from(
      {
        length: 67,
      },
      (_, i) => `T${String(i + 1).padStart(2, '0')}`,
    ),
  );
  expect(pages.map((page) => page.cursor)).toEqual([
    undefined,
    '24',
    '48',
  ]);
  expect(pages.every((page) => page.view === 'Live' && page.observationId === 'live')).toBe(true);
  fireEvent.click(screen.getByLabelText('Changes'));
  expect(await screen.findByText('No games added.')).toBeVisible();
  expect(screen.getByText('No games removed.')).toBeVisible();
  expect(pages).toHaveLength(3);
});

it('keeps the uncovered drill-down and search after one automatic restart and offers manual recovery on a second conflict', async () => {
  const { pages } = open('swap', '&section=games&filter=Uncovered&search=T68');
  let conflicts = 0;
  server.use(
    http.get(pageUrl, () => {
      if (++conflicts <= 2)
        return HttpResponse.json(
          {
            errorCode: 'Libraries.PreviewExpired',
          },
          {
            status: 409,
          },
        );
    }),
  );
  expect(await screen.findByText('The preview changed again')).toBeVisible();
  expect(conflicts).toBe(2);
  fireEvent.click(screen.getByText('Retry'));
  await waitFor(() => expect(screen.getByLabelText('Inspect T68')).toBeVisible());
  expect(pages).toEqual([
    expect.objectContaining({
      view: 'Uncovered',
      query: 'T68',
    }),
  ]);
  expect(
    screen.getByRole('link', {
      name: 'Build collections',
    }),
  ).toHaveAttribute('href', '/collections');
});

it('allows an independent Live read for Family Night while its draft is blocked', async () => {
  const { pages } = open('swap', '&section=shelf&shelf=B');
  server.use(
    http.get(statsUrl, ({ request }) => {
      if (new URL(request.url).searchParams.get('view') === 'Draft') {
        return HttpResponse.json(
          {
            detail: 'Catalog is updating.',
          },
          {
            status: 409,
          },
        );
      }
    }),
  );
  expect(await screen.findByText(/Catalog is updating/)).toBeVisible();
  expect(screen.queryByText(/No visible games/)).toBeNull();
  expect(pages).toHaveLength(0);
  fireEvent.click(screen.getByLabelText('Live'));
  await screen.findByText('Play order');
  expect(pages).toEqual([
    expect.objectContaining({
      view: 'Live',
      observationId: 'live',
      collectionId: 'B',
    }),
  ]);
  expect(names('ol .romd-card-title')).toHaveLength(10);
  expect(
    screen.getByRole('region', {
      name: 'Consumer presentation',
    }),
  ).toHaveAttribute('tabindex', '0');
});

it('shows all thirteen shared games, keeps a zero result explicit and applies a reason only to compatible filters', async () => {
  const { pages } = open('draft', '&section=games&filter=Hidden&reason=Untracked');
  expect(await screen.findByText('No games match this view.')).toBeVisible();
  expect(pages).toEqual([
    expect.objectContaining({
      view: 'Hidden',
      reason: 'Untracked',
    }),
  ]);
  fireEvent.change(screen.getByLabelText('Filter games'), {
    target: {
      value: 'Overlap',
    },
  });
  await screen.findByText('13 games');
  expect(pages.at(-1)?.reason).toBeUndefined();
  expect(screen.getAllByRole('listitem').map((row) => row.querySelector('button')?.id)).toEqual(
    [
      '08',
      '09',
      '10',
      '16',
      '17',
      '24',
      '25',
      '32',
      '33',
      '40',
      '41',
      '48',
      '49',
    ].map((id) => `inspect-T${id}`),
  );
});
