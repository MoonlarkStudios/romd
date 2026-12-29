# Scale harness

This is a manual PostgreSQL workload harness. Reports and raw SQL plans stay in
its ignored `results/` directory. It does not run in the default test or workflow
gates.

## Complete catalog memory

`--scenario catalog-memory` reuses the current preview fixture at `30k` or
`100k` actual titles. It measures the complete materialization candidate graph
and its projection together, then all-catalog export reads, grouping and real
original-format binding. It records absolute post-collection managed heap with
the result roots kept alive, whole-operation allocations, sampled process
working-set peak, SQL commands and plans, with one plan per statement of a
multi-statement command such as the media fact graph. Independent title/member
identity and state checks run outside measurement timing. Forced collections
are also outside latency/allocation timing; warm caches and surviving runtime
state remain part of the process memory figures.

Use `--results-dir` to retain reports in private storage outside the checkout.
See [catalog capacity qualification](../../docs/development/catalog-capacity.md)
for the measured envelope, exact exclusions, safe setup and interpretation.
The representative workload is opt-in; default infrastructure tests use only a
60-title synthetic regression fixture. `all` retains its existing scenario set.

## Library publication

`--scenario materialization` measures the production library publication store
with a prepared candidate snapshot, from reading the library revision through
flush and commit. It records the first publish, a refresh changing the payload
state of 1% of ordinary titles and releases, and unchanged refreshes with 0, 50,
and 500 selected disc sets. Each accepted set has two distinct releases of one
title. The sets share one active DAT on a second platform, so the existing
per-set claims query sees 1,000 claims at the full scale. Other titles have one
release each. The 100k fixture therefore has 100,000 titles and 100,500 releases.

```bash
mise exec -- dotnet run -c Release --project benchmarks/Romd.ScaleHarness -- \
  --scale 100k --scenario materialization --connection-string "$publicationConnection" \
  --data-dir "$publicationData" --results-dir "$publicationResults"
```

Use a quiet, task-owned PostgreSQL 18 server. The harness recreates
`romd_scale_<scale>_publication` on every invocation and needs database
creation, vacuum, and checkpoint permissions. Use `--scale 30k` for the
smaller fixture and repeat each scale in a fresh process. This opt-in route
avoids the older admin dataset used by `--scenario all`.

Each case records publication wall time, fence wait, and fence hold from the
acquire returning to the commit returning. The hold excludes acquisition wait.
It counts top-level EF SQL statements under the fence, excluding the acquire
and commit, and reports row deltas from `pg_stat_user_tables` after flushing
the writer's counters. The WAL figure is the server-wide insertion LSN delta
after a pre-case vacuum and checkpoint, including WAL still buffered on the
server. Keep other writes and checkpoints out of the measured interval. A
representative `EXPLAIN (ANALYZE, BUFFERS)` for the
production disc-claim query is collected after the largest case. The fixture
checks persisted population, payload state and ordered set membership.

Projection building, media ingest, job/outbox settlement and overlapping
consumer or ingest writes are outside this isolated baseline. The published
projection contains synthetic payload states and no ROM bytes.

## Catalog rebuild

`--scenario catalog-rebuild` runs the production
`CatalogProjectionService.RebuildPlatformAsync` on one disc platform three
times, one iteration each: the first build, a rebuild with nothing changed, and
the rebuild a one-title merge triggers. Each case records:

- rows inserted, updated and deleted in `CatalogReleases`, its five child tables
  and `CatalogCdLayoutBindings`, as `pg_stat_user_tables` deltas;
- WAL bytes (`pg_current_wal_lsn` delta), checkpoints started inside the case,
  commands and SQL statements;
- how long the rebuild waited for the catalog topology fence and how long it held
  it, from the acquire returning to the commit returning, split into phases that
  sum to the hold;
- stored CD representations with no `CatalogCdLayoutBindings` row, before and
  after the rebuild, and the same count through
  `CurrentCatalogCdLayoutBindings`;
- a looping shared fence acquire with the 10-second request wait limit: attempts,
  refusals and the longest wait.

```bash
mise exec -- dotnet run -c Release --project benchmarks/Romd.ScaleHarness -- \
  --scale 30k --scenario catalog-rebuild --connection-string "$rebuildConnection"
```

Use `--scale 100k` for the larger platform. `rebuildConnection` is a task-owned,
disposable PostgreSQL 18 server, as for the preview below, and its role must be
allowed to `VACUUM` the database and to `CHECKPOINT`. The scenario drops and
regenerates `romd_scale_<scale>_rebuild` on every run, because a first build can
only be measured against a platform with no projection.

Start that server with checkpoints out of the way, for example
`postgres -c max_wal_size=16GB -c checkpoint_timeout=1h`. A first build at 100k
writes about half a gigabyte of WAL, which crosses the stock 1 GB
`max_wal_size` trigger partway through, and every page touched after a
checkpoint is logged in full again. Each case reports the checkpoints that
started inside it; a WAL figure is only comparable when that count is zero.

The fixture is its own shape, not the admin or preview one. The scale is the
number of releases on the one platform: every title is one release, asserted by
one DAT game from one source, with a CUE and two BIN requirements. One release
in a hundred has a published CD graph (a CHD with one track and a generated
CUE) and a CUE plus one BIN. The scenario publishes their bindings through
`CatalogCdLayoutStore` after the first build and again before each later case,
outside the measurement. No ROM is owned, so the payload refresh does its
empty-case work. The merge case moves the last title's source entry and release
onto the title before it and deletes it, then measures the rebuild. It replays
those writes by hand instead of running the handler, so keep
`CatalogRebuildScenario.MergeLastTitleAsync` in step with
`src/Romd.Admin.Application/Titles/Commands/MergeTitles/MergeTitles.cs`.

Reading the numbers:

- The fence times and phases are client-side timestamps from EF interceptors on
  the rebuild's own context; nothing is added to production code. `source-read`
  and `disc-proposals` are the two ports the service calls. `desired-compute` is
  the time between the source read returning and the next command. The other
  phases name a command by its leading verb and first table, and include the
  client time before it, so `child-insert` holds EF change tracking and batch
  building in a baseline checkout. The natural-key rebuild reports array-backed
  writes as `child-diff`. Commands after the disc proposals are the flush and
  the payload refresh.
- Table counters are read after `pg_stat_force_next_flush()` on the writing
  connection, so they are complete.
- WAL is server-wide. Before each case, outside the measurement, the scenario
  runs `VACUUM (ANALYZE)` on the whole database and then `CHECKPOINT`. With
  nothing left for autovacuum to do, it cannot write WAL inside the case, and
  every case pays the same first-touch full-page images. It vacuums once more
  after the last case, so the database a run leaves behind does not have
  autovacuum writing into the next run's figures. Any other database on the
  server with autovacuum work due still would.
- A statement is counted at each terminator outside a quoted literal or
  identifier, a dollar-quoted body or a comment, so a hand-written
  multi-statement command counts the same on one line or many.
- The probe is the acquire a Play Later or play-session write makes
  (`CatalogTopologyFence.AcquireSharedAsync`), not a complete Play Later write.
- One iteration per case on a synthetic platform is a before/after comparison on
  one machine, not a production latency figure.

`CatalogRebuildScenario.UnboundCdRepresentationsSql` is the count of stored CD
representations with no binding. It reads three tables and can be run as-is
against a real database. A rebuild leaves every CD representation on its
platform in that count today; whether anything else can leave one unbound has
not been checked. `CdRepresentationsWithoutCurrentBindingSql` is the same count
through the current view, which hides a binding that no longer matches its file
or release. It is higher by the representations whose only bindings are stale.

## Library configuration preview

Use `--scenario library-preview --scale 30k` to measure the first 48 matches
through the real `LibraryDraftEvaluator` and `MaterializationDataProvider`.
Three cases compare batches of 256, 1,024 and 2,048 titles when both policies
allow missing games. A fourth case requires ownership in the draft and uses
the [production batch limits](../../docs/architecture/library-publication.md#configuration-previews).
Only the harness and tests can override the default batch size.

The saved preview cases use the Admin query handlers. Two unpublished
libraries share eight shelves with 512 common titles and 512 distinct titles
each. The broad rules yield 6,000 visible games at 30k. The tracked-only
handpicked library has 67 visible games, all on every shelf. The preview
fixture version changed to v2, so the first run replaces a v1 fixture.

Run against a task-owned, disposable PostgreSQL 18 server on its own loopback
port. The harness creates or replaces `romd_scale_30k_preview` on the configured
server; never point it at a shared development server. For example, after
starting an isolated server and setting `previewConnection` to its connection
string:

```bash
mise exec -- dotnet run -c Release --project benchmarks/Romd.ScaleHarness -- \
  --scale 30k --scenario library-preview \
  --connection-string "$previewConnection" --prepare-only
mise exec -- dotnet run -c Release --no-build --project benchmarks/Romd.ScaleHarness -- \
  --scale 30k --scenario library-preview \
  --connection-string "$previewConnection" --preview-iterations 5
```

The preview fixture has **30,000 actual title rows**. It includes 27,000 canonical
releases, two duplicate source assertions per release, two ROM requirements per
source, 10% candidate-free titles, 40% rated titles and two thirds tracked. The
first source owns complete releases for 30% of titles; the draft excludes that
source, exercising ownership/completeness collapse from duplicate assertions.
Thirty-two shared original identities have complete media graphs published
through `MediaFactPublisher`; no native codecs or actual ROM inventory are used.
The manifest records actual child-table counts, which differ from the older
admin fixture's scale ratios.

Before timing each case, the harness warms the queries and independently checks
global counts, the exact title IDs requested for game lookups and the handling
of duplicate sources.

- When both policies allow missing games, it checks all five views, search,
  late `afterId`, cursor continuation and page ordering. Only eligible titles
  on the requested page should trigger game lookups.
- When the draft requires ownership, it checks the ordered IDs, ownership and
  playability of the first matching page. Game lookups should skip exactly the
  titles blocked by both policies before release evaluation.

The saved cases measure Draft stats and the first global and shelf pages
separately for each library. Live stats provide a baseline that includes the
shelf fingerprint and skips draft candidate evaluation. The harness checks
health and shelf counts, then follows every cursor outside the timed samples
to compare exact title IDs, order and coverage with the fixture. It records
warm-up SQL statement counts alongside the usual first-iteration command
count, query plans, timings and allocations.

Measured iterations include the preview call and lightweight batch counters.

The 256 case is the same bounded evaluator with a smaller scope; this comparison
tunes batch size and does not measure the former unbounded implementation. Five
warmed samples describe this fixture, not a production latency percentile.

Compare command counts, latency and whole-operation allocation totals. The
working-set sample includes EF/JIT caches, SQL capture and earlier cases, so it
is not an isolated live-candidate heap measurement. Candidate scopes and page
retention are bounded, but exact global counts still require catalog-sized CPU
and I/O. A title's release/source fanout remains indivisible. Run serially on a
quiet host; the synthetic distribution and warm buffers do not establish a
production latency SLA.

The preview fixture is deliberately separate from `all` and the original
`100k`/`1m` admin fixture profiles. Their database and manifest names are retained.
