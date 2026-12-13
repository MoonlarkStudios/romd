# Admin dashboard statistics under import load

The admin portal shares storage, coverage and ROM calculations across
requests. Each health request counts the caller's visible job failures
separately. These figures can change independently as imports commit.

## What the numbers mean

| Measure | What counts |
| --- | --- |
| Library status | Each stored ROM counts once. An **unidentified** ROM has no DAT match. An **unrouted** ROM has a DAT match but no effective link to a catalog title. Their sum is the ROM navigation badge. A DAT without a system is a separate catalog issue. |
| Coverage | The percentage of tracked titles with at least one matching file across effective DAT sources. Each title has all, some or none of its effective DAT ROM rows matched. Titles with no effective rows stay in the denominator. |
| Collection progress | The percentage of tracked titles with at least one complete catalog release. A complete release has at least one required file and every required file matches a stored ROM by SHA-1. Files marked `nodump` are excluded. |
| Missing titles and upgrades | A missing title has no complete release. An upgrade is a title with a complete release whose preferred release is incomplete. Upgrades already count toward completion. The dashboard and Catalog use the same release evaluation. |

For a tracked title with two releases, owning one full release can satisfy
collection progress while leaving file coverage partial. Owning only one file
of a two-file release can count toward coverage while the title remains missing
in collection progress.

The enrichment workbench counts current conditions on tracked titles. A title
can appear in several queues. The metadata breakdown shows the last enrichment
attempt. Titles with no attempt are absent from those outcome counts.

### Job visibility

Both `/api/server/health` and the health section of `/api/dashboard/status-bar`
return an exact `failedJobCount` for the caller. It counts every job matching
`/api/jobs?outcome=failed&archive=active`. Only the `Failed` phase qualifies.
Archived jobs, partial successes and deferred work are excluded.

`JobVisibility.ScopeFor` restricts users and contributors to their own jobs.
Managers can see jobs across owners. Only admins see media reconciliation
jobs. Internal provider identity fingerprint refreshes are excluded for all
roles. A missing user identity yields an empty scope.

The dashboard uses filtered pages of job history for its queue links. A
trailing `+` means the page has more results. Open the link to inspect the
same filter in Jobs. The page size does not limit the health count.

### Server status

The footer shows missing observations, loading states and failed refreshes
explicitly. **Server** status comes from `/health/ready`, including a degraded
HTTP 200 response and an unready HTTP 503 response. It refreshes every 30
seconds while the tab is active, uses a ten-second request deadline and carries
no cookies or bearer token. Malformed responses and failed refreshes cannot
produce a ready indicator. Retained results are marked stale. Admins can open
Diagnostics from the indicator.

## Background

During an initial catalog/ROM import, PostgreSQL consumed roughly 7.7 CPU cores
on an eight-core host, while the import worker consumed roughly half a core.
There were no configured libraries. Active expensive queries belonged to the
admin database role, not the worker role. The import continued progressing.

## Amplification path

ROM ingestion emits storage, coverage, and health invalidations in its owning
transaction. The realtime outbox previously broadcast every event separately.
The admin layout mounts statistics queries on every authenticated page, and
its socket handler immediately invalidated active queries for every event.
Statistics HTTP requests did not consume the query cancellation signal.
Together these allow repeated, overlapping aggregate reads during import.
Library rematerialization is a separate path: with no library rows, the
per-platform flagging query has no affected libraries to update.

Small ingestion transactions remain useful recovery boundaries. An archive-wide
transaction would not address the cost of these reads and would defer progress
visibility and increase rollback scope. Notification batching should be
independent of persistence transaction size.

## Query and data model findings

Coverage groups effective DAT ROM rows once per tracked title, then joins those
counts back to the tracked set. A single SQL statement calculates the matching
and tracked totals from one snapshot, even while tracking changes. Disabled
and discontinued sources are excluded. The latest DAT refresh timestamp comes
from a separate maximum over active DAT import times.

A second independent calculation reads total, identified and cataloged ROM
counts in one SQL statement. Distinct ROM identities prevent several DAT
references to one file from inflating the counts. A match through an inactive
source still identifies the file. Cataloging requires an effective source link.
Subtracting the nested counts from the same snapshot keeps the unidentified
and unrouted totals consistent during import. The health query skips storage
sizes and platform breakdowns.

The observed database already had indexes on source-entry/title links,
tracked title identity, DAT game source identity, DAT ROM game/ROM identity,
and held ROM file identity. No extra index, schema migration, or persisted
summary table was justified by this investigation.

## Measurements and limits

A hand-reconstructed equivalent of the original coverage SQL had planner cost
144,695; a grouped equivalent had cost 2,056. These are planner estimates, not
an observed 70-fold latency improvement. A bounded read-only EXPLAIN ANALYZE of
the grouped equivalent took 2.27 seconds under concurrent production load,
with about 103,000 DAT ROMs and 2,400 tracked titles. This was not an isolated
benchmark of the generated EF query or a deployed performance acceptance test.

The small CatalogSources table had ten rows and no ANALYZE history. The planner
estimated 477 effective source entries where execution found 50,487. That is
an additional statistics-maintenance concern, not evidence for another index.
No live ANALYZE, schema, configuration, or import-state changes were made during
the investigation. Consider targeted ANALYZE after initial catalog loading;
measure plans again before adding automatic maintenance to ingestion.

## Refresh controls

The dispatcher coalesces identical statistics signals within a claimed outbox
batch only after a successful send. Every durable event is still acknowledged
individually; failed deliveries and later batches remain eligible to notify.
ROM ingest stages its three statistics signals coalesced in one statement: per
type, it reuses an unclaimed, claimable signal and holds that row locked until
its own commit, so the relay cannot claim it early, and inserts a new row
otherwise.
The browser groups statistics invalidations into fixed five-second windows,
retains pending invalidations while a request is running, and propagates query
cancellation to HTTP. A continuous import therefore does not continually cancel
and restart the same calculation, and the final dirty state is retained.

Within one admin process, `DashboardStatsCache` shares one in-flight
calculation each for storage, coverage and ROM counts. Successful results
are cached for two seconds. Each calculation owns a separate DI scope,
a 60-second cooperative timeout and host-shutdown cancellation. A disconnect
cancels only that caller's wait for the shared result. Statistics signals
invalidate the corresponding entry before broadcast. A result computed across
an invalidation cannot become the cached final value, and later callers wait
for a fresh calculation.

After retrieving the shared ROM counts, the host runs the failed-job count in
the caller's request scope. The assembled health response must stay out of
the shared cache because job visibility depends on identity and role.

## Acceptance after deployment

Repeat a representative import with several admin tabs open. Check database
CPU, concurrent admin statistics queries, query duration, import throughput,
and the final displayed counts after imports stop. Verify that a continuous
stream of updates does not starve refreshes and that a final update arriving
during an in-flight read is eventually reflected. Retest empty tracked sets,
shared ROM identities, partial titles, and inactive sources.

Compare the failure count with unarchived failed jobs for a contributor,
manager and admin. Repeat within the cache window and include archived,
partial and admin-only jobs.
