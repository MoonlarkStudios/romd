# Admin workspace styles

Libraries is the visual reference for the audience and curation workspaces.
Collections and Libraries share the rules in
`web/packages/romd-admin-app/src/components/Workspace/Workspace.module.css`.
Page-specific CSS composes these classes instead of copying their values.

## Shared hierarchy

- `page`: stable 1440px maximum width across tabs, with responsive page padding.
- `hero`, `heading`: compact page headers with a fixed 26px title, zero letter
  spacing, and primary action alongside. Do not add decorative eyebrows or
  introductory marketing copy. Show actual descriptions only when supplied.
  The shared heading reserves a 36px minimum row (scaled with Mantine) and
  vertically centers its text to match standard `sm` actions. Use `hero` even
  for title-only headers; keep the shared heading style rather than introducing
  a page-specific line height. Headers may grow for wrapped titles or actions. The shared `hero` owns a
  16px gap below the heading and subtracts an enclosing Mantine Stack gap to
  avoid doubled spacing. Do not add page-specific header margins. Tabs use
  compact 8px vertical padding across workspaces.
- `CurationHelp`: on-demand vocabulary and relationship definitions beside
  Collection and Library titles. Keep this guidance out of the permanent header.
- `sectionHeading`: use with the appropriate semantic heading level; hierarchy
  should not depend on Mantine's default font size.
- `panel`: shared surface, border, radius, and responsive inset.
- `tabs`, `tabsList`, `tab`: common spacing and weight, with horizontal scrolling
  when needed. Pass list/tab classes through Mantine's `classNames` prop.

## Actions

Use `workspaceActionProps` from `components/Workspace/workspaceActions.ts` for
themed workspace actions. It supplies the shared color and small radius. Use
filled for the primary save/create action, light for secondary actions, and
subtle for low-emphasis links. Actions use the theme's `sm` default unless a
compact layout requires otherwise.
Destructive actions remain red. Utility icon actions remain subtle gray.

Back navigation uses a subtle gray button, zero padding, and `IconArrowLeft`
at size 15. Relationship removal uses `IconUnlink` at size 17 with an accessible
`Detach …` label, from either side of the relationship.

Catalog and Live use `components/Workspace/SelectionActions` for Clear and
**Add to…**. Show the selection count beside these actions. Keep a short result
list above the bar so the selected row stays visible on a phone.

## Drag, drop and reorder

Use the numbered grip in `components/Reorder` where the user controls a saved
order. The grip is the drag target for mouse, pen and touch. Leave the rest of
the row available for scrolling, links and fields. A line previews the insertion
point. Releasing outside the list or pressing Escape cancels the move. The
arrow keys move one row, and Home and End move within the displayed page.
Clicking or tapping the grip opens **Move to position** for a full-list position.

Give `useReorder` stable IDs in display order and a scope that changes with
the page or filter. Put the row props on direct children of the list. Mark
sticky controls above or below it with `data-order-toolbar` or
`data-order-footer` so they stay outside the drop area. Keep the caller in
charge of saving and feedback. Collection games save immediately, shelves
change the library draft and disc edits wait for **Save correction**.
Disable dragging when a filter hides part of the order. Only show an absolute
rank when it is known.

Use `useListTransfer` for moving between two lists in the same editor. Pair
a draggable source with an explicit action such as **+ Shelf** for keyboard
and touch. Keep pickers for unordered sets. Use `components/FileDrop/FileDrop`
for external files, with a browse button and the destination's validation.
Use single-file mode for a DAT catalog and reject a multi-file drop as a whole.

## Adding or refining a workspace

Start from these shared rules. Keep content-specific layouts (catalog/results
columns, covers, audience counts) local. If a shared visual decision changes,
update the shared source and review both Libraries and Collections at desktop
and mobile widths, in light and dark mode. Do not introduce local title scales,
button radii, or tab spacing for the same hierarchy.

The global Mantine theme still owns the font family and basic control defaults.
These workspace conventions are scoped to the redesigned audience and curation
pages; they do not change unrelated Admin views globally.

## Catalog search

Keep title search and system scope visible. Secondary filters expand inline
beneath them; apply immediately to the catalog list/grid with removable chips.
Do not put filtered results or release review in a drawer. Release review must
use the same completeness and preference policy as the tracked collection and
intersect with the other predicates before pagination.

Persist search, filters, sort, and tracked/all scope in URL parameters with
history replacement. Opening title details uses normal navigation so Back
restores the search, scroll position, and preview. Catalog stores the preview ID
in `title`. Bulk selection stays local and is cleared when filters change.
Legacy `view=missing` and `view=upgrades` URLs normalize to the tracked view plus
`releaseReview`. The catalog count endpoint runs independently of the results request, using the same filters. Cache its exact total while appending cursor pages; show counting and retry states without blocking results.
The total reflects count-query time, not a transactional snapshot across subsequent requests.

## Feedback and navigation

- Keep progress and routine job completions in **Activity**. Use one linked
  alert for new exceptions in a burst. If the user already has the relevant
  receipt open, show the outcome there. Another job in the same batch can
  still require attention.
- Keep validation, conflicts and retry actions beside the affected form or
  row. Preserve the draft or selection so the operator can recover. When the
  updated view confirms an action, skip the extra success toast.
- Use the same role-filtered destinations in navigation and search. A metric
  should open the matching filtered workspace. Distinguish an exact count
  from a page with more results (for example, **5+**). Report a failed
  query as unavailable and offer retry.
- Preserve receipt filters and the originating row through review. When
  advancing to another workspace, move focus to the new content unless the
  destination has already focused a more specific control.

## Mantine compatibility

The Admin app and its shared test renderer use the foundation's
`adminCssVariablesResolver`. The consumer portal uses
`portalCssVariablesResolver`, and the scoped consumer presentation uses
`darkCssVariablesResolver`. Each resolver extends Mantine’s compatibility resolver to preserve variants.
Admin loads the foundation variables and typography at startup so workspace
routes share the same motion and text roles. Keep test providers aligned with
their app’s resolver.

## Inspectors and sections

- Use `InspectorLayout`, `InspectorPanel` and `useInspectorSelection` for a
  directory that previews one item at a time. Measure the workspace after the
  navigation and gutters. Closed inspectors leave the full width to the list.
  Motion uses foundation tokens and follows the user's reduced-motion setting.
  With 500 or more loaded Catalog rows, the column widths change once and
  only the preview animates.
- Keep the title or system name a real link. Expose the preview as a separate
  button, mark its row with `aria-current`, and reserve `data-selected` for
  checked rows. Close with Escape or the close button and return focus to the
  preview trigger. Up and Down move through the visible results. Use container
  queries to hide secondary columns as the results narrow.
- Use `SectionTabs` for addressable sections. Catalog views use the same
  navigation on `view`, and Title sections use path segments. An inspector in
  Catalog or Systems opens full details on a narrow workspace. Title section
  inspectors stack below the list, with focus moved into the opened inspector.
- Compose title identity and progress with `TitleIdentity`, `RequirementList`
  and `LinkedCountList`. Show Enrichment status as a collapsible summary above
  the active Title section.
  Use `SourceMarker` and `EditorFooter` for provenance and drafts. Register
  dirty editors with the Admin draft guard.
- Catalog's Needs review badge shows the global outstanding review count. The
  queue has its own search and state filter. Enter on a previewed row starts
  review, and Up or Down moves to another title. The row stays in place after
  resolving its last issue until the curator moves on. Use Jobs for run history,
  cancellation and retry.
