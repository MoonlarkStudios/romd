# Artwork and enrichment architecture

User workflows live in [artwork completion](../features/unified-artwork-completion.md),
[curation](../features/artwork-curation.md) and the
[saved artwork library](../features/artwork-curation.md#collect-images). This reference owns
identity, acquisition, publication, retention and client-cache contracts.
Provider credentials and defaults are in [configuration](../self-hosting/configuration.md).

## Durable runs

The server previews missing role counts and snapshots matching title IDs and
names when accepting an operation. All-tracked and filtered runs are not limited
to loaded browser pages. API selections accept up to 10,000 explicit IDs.

A dedicated `artwork-completion` job has a durable item ledger and typed results
for every title and role. Publication and its role result commit together under
the existing worker ownership fence. Each completed title checkpoints progress.
Redelivery skips completed items; interrupted titles retain published outcomes.
Overlapping runs cannot replace existing choices or consume another run's
results. Titles removed after acceptance remain in historical results; titles
untracked before processing are skipped for tracked scopes.

Recent runs come from `GET /api/jobs?jobType=artwork-completion`. The canonical
job is cheap; durable result pages use `/api/jobs/{jobId}/artwork-items`, and
expensive role aggregates use `/api/jobs/{jobId}/artwork-summary`.
Open the job in Jobs to see its saved results. Legacy
`/enrichment?activity=<id>`, `/enrichment/<id>`, and
`/catalog?artworkJob=<id>` links redirect to the job. Results support keyset pagination,
match/image review, cancellation, and retries. Retrying unresolved titles also
includes work not reached before cancellation. Retry scopes preserve tracking
requirements. Confirming a provider match accepts a durable follow-up in the
same transaction; pending work coalesces, but an active older run does not consume
the follow-up. Historical results link to the resumed run.

Existing eligible images, legacy covers, pins, pending manual choices, hidden
candidates, and roles explicitly left empty remain preserved. Image review opens
the composition-first title artwork workspace. Provider match review exposes
persisted candidates, local evidence, supporting signals, and conflicts.

## Identity decisions

`ProviderIdentityPolicy` is a dependency-free, versioned policy used by the shared
application `ProviderIdentityService`. Metadata enrichment and artwork consume
the same accepted provider associations. Provider adapters retrieve evidence;
they do not decide trust. Old numeric IGDB confidence alone no longer authorizes
metadata or artwork. Existing unconfirmed links are audited and never silently
replaced with another game. Manual confirmations and explicit unlink suppression
remain authoritative.

Inputs are the local title name/system plus names and years from source-neutral
catalog release evidence. Provider-enriched dates are deliberately excluded.
IGDB supplies alternative names and platform-specific release years. For release
identities, exact names require a corroborating system or independent year;
provider aliases require both. Known platform/year contradictions veto acceptance.
Cross-platform artwork identities use edition-preserving names; matching dates
can break ties, while a different port's date does not veto the name. These rules
require complete discovery evidence for ordinary automatic matching. Equal
candidates, edition conflicts and uncorroborated aliases remain reviewable. Release
metadata retains the stricter platform/year rules. Scores rank evidence and are
not probabilities.
Normalization preserves diacritics, sequel numbers, plus signs, hack markers,
remake/remaster and edition text; known region/dump annotations may be removed.
Normalization also recognizes subtitle separators, an indexed “The” at the end
of a title or before its subtitle, and
spaced “&”/“and” equivalence. Discovery uses up to six distinct, deterministic
primary/alias queries per provider. All successful query results are combined
before assessing ambiguity. Clipped query sets, capped responses, and partial
failures cannot authorize a match. Provider-limited responses require review
unless they meet the SteamGridDB corroboration rules below. Candidates with
contradictory evidence remain visible but cannot displace a valid winner.
Policy v5 invalidates earlier automatic trust until reevaluation; it does not
invalidate explicit confirmations or remove retained artwork.

The match picker presents bounded suggestions and their coverage. IGDB searches
explore at most 500 raw results; SteamGridDB autocomplete has no continuation or
completeness guarantee. Refine a limited search or switch to an exact game id or
page URL. Curators can confirm a suggestion or supply an exact game ID.
Editing the query or switching
provider or lookup mode discards the previous suggestions and selection.

SteamGridDB review uses release years for the title's platform from the currently
trusted IGDB game's stored evidence. A year match breaks a tie in the existing
candidate scores and appears in the candidate's supporting signals. Discovery
can automatically accept a verified ID bridge or a unique exact title and
corroborated release year from an exhaustive search. SteamGridDB autocomplete
has limited coverage. ROMD can still automatically accept a result that matches
the trusted IGDB game's primary title after normalization. The local catalog
title and every hash-matched retail DAT title in one resolved family must agree
with the primary IGDB title, an explicit alias, or the alternate spelling verified
when the retail IGDB match was accepted.
The SteamGridDB year must agree with a dated IGDB release
on the local platform or an exact name alias from the ROMD system catalog.
ROMD uses IGDB release rows for the target platform when comparing years.
A game-wide first release alone provides no console date.
When matching a console port, ROMD excludes years IGDB also assigns to Arcade,
including repeated years under a regional console alias. A different dated console
release, an independent catalog year in an exhaustive artwork search, or a verified
ID bridge can still support a match. An IGDB platform listing can identify a
hash-verified retail game even when its numerical year cannot identify the artwork.

SteamGridDB can also identify a single gallery by the exact day of a console
release. The retail DAT, the trusted IGDB game and the gallery must agree on
the full title. ROMD resolves both provider IDs and compares the gallery date
with an IGDB release that explicitly records the day on the local system or
a configured regional alias. An arcade release on that same day keeps the
gallery in review. An exhaustive IGDB lookup checks primary titles and aliases.
A later edition can be excluded by its dates. An undated game can be excluded
only when it shares the title solely as an alias and all its known platforms
and release records identify other systems. If the retail and IGDB primary
titles use two punctuation spellings of the same name, ROMD can issue a seventh
autocomplete query to finish checking every planned spelling and edition.

The catalog groups regional system names such as Super Famicom and SNES.
Virtual Console releases on Wii, Wii U, or New Nintendo 3DS retain their own
platforms and dates. Every planned query must finish within budget with
consistent results. When several SteamGridDB records share the verified
retail title, ROMD can make one bounded IGDB lookup for that title. The
trusted game's first release must have a date on the local system. Each
competing year must identify a unique, separate IGDB record with a dated
release on another system. A same-year namesake, an undated record, an
incomplete lookup, or a plausible alternate title keeps the match in review.
The decision retains the DAT fingerprint and IGDB association revision. This
policy rechecks cached review decisions and automatic artwork links recorded
under an older or missing artwork policy version on the next discovery run.
Operators can trigger discovery with **Enrich title** or **Enrich titles**.
Discovery preserves operator confirmations and explicit unlinks. Less certain
matches can still provide provisional artwork when they meet the review rules.
A name-and-year match also checks the candidates retained by the trusted IGDB
decision. If another IGDB game shares the artwork name or alias and has a
release in that year or an unknown first year, year evidence alone leaves the
artwork in review. This applies even when autocomplete returns a single suggestion. When the only
rival lacks a first-release year and the gallery year matches a trusted release
on the local system or a configured alias, ROMD checks the rival by numeric IGDB
ID. Every advertised platform must have a dated release, every date must be
later than the gallery year, and every platform must be outside the local system
and its aliases. Under those conditions, ROMD can rule out a cancelled project
or a mod whose parent is the trusted game. Missing dates, a conflicting lookup,
or an ordinary port keep the artwork in review. A verified store ID can still
identify the artwork directly.

A second gallery can use an alias of the original as the title of a later
remake. The matcher checks both full titles against exact IGDB results. The
original title must resolve solely to the trusted main game. The alias must
resolve to that same record and one explicitly linked remake. The remake year
must match the second gallery, and its dated platforms must exclude the local
system and its aliases. The original gallery still needs the complete retail
title and the original release year on the local system.

On an exhausted IGDB search with no candidates, a hash-verified retail DAT
title explicitly labeled as a two-game pack can trigger a bundle lookup.
ROMD requires one exact compound title, a dated bundle on the local platform,
and a complete reverse membership lookup containing exactly the two distinct
named games on that platform. The membership query stops at a third result.
The trusted ID belongs to the bundle.

SteamGridDB lookups reuse queries for DAT entries that share the primary title
after removing known trailing release annotations, such as region, revision and
distribution channel. ROMD
also folds recognized prerelease tags on DAT entries that reduce to the primary
title. Persistence projects lookup names with `Romd.Dat` and retains the full
names as identity evidence. Application uses that evidence to plan the bounded
search. Discovery includes the current trusted
IGDB game's primary title in that budget. When the primary search finds no
plausible release, discovery can use the remaining budget for the trusted game's
multi-word aliases. It searches the whole set of eligible aliases within that
budget. A unique exact alias match with a corroborated release year can supply
provisional artwork. The decision retains the IGDB association revision.
ROMD can grant automatic trust when only one plausible SteamGridDB candidate
matches an explicit IGDB alias and the original release year on the local
system. The trusted IGDB primary title must agree with the catalog and
hash-verified retail DAT. An exact IGDB lookup checks primary titles and
structured alternate names. Its complete results must uniquely identify the
same trusted record with unchanged evidence.
An undated SteamGridDB candidate stays in review when discovery only has search
evidence. A verified ID bridge can identify a game without a release year.

A trusted IGDB release can corroborate the year if its platform label exactly
matches a ROMD-owned name alias for the title's system, ignoring case. This
covers original release years under labels such as Super Famicom when the
parent and clone share a canonical title. Alias-backed decisions retain the
alias evidence and the IGDB association revision. Changes to either block
artwork use and refresh cached review. Ambiguous titles, conflicting editions
and searches that exhaust the lookup budget still follow the review rules.

Decisions retain candidates, reasons, policy version, input fingerprint, and any
trusted bridge dependency. Input/policy changes invalidate automatic trust;
bridge trust requires the source game and association revision to remain current.
Alias-based automatic acceptance also pins the system alias records and trusted
IGDB association. Changing either withdraws trust and hides retained artwork
until rediscovery establishes trust or an operator confirms the match.
Negative discovery caches last six hours; temporary provider failures retry after
one minute. Rate limits are not cached as negative identity decisions; retry hints
are returned per provider so a healthy alternative can still fill the role.
Trusted associations are checked again after metadata retrieval and
inside artwork publication. Metadata payloads retain the accepted provider game
ID without duplicating the identity service's association write.

## Acquisition and architecture

The application completion service validates operation intent.
`QueueArtworkCompletionCommandHandler` owns the transaction, resolves its catalog
scope through narrow persistence ports, stages the job, snapshot and dispatch,
then flushes and commits them together.
The worker executor handles per-title execution and failure isolation. The same
job dispatch, claim, lease, cancellation and checkpoint infrastructure used by
other job families owns execution; no second scheduler is introduced.

The production `LinkedProviderArtworkService` runs adapters through one role
loop. Most roles fetch progressively, stopping as soon as a usable asset is retained.
Backdrops compare the bounded three-page set before choosing a crop fallback.
Limits are three pages and eight attempted assets per provider/role, with sixteen
attempted assets per role across providers. A bad primary provider therefore
leaves a bounded opportunity for fallback. Transient unavailable responses retry
twice with exponential delay; rate limits instead use durable deferral below.
Empty image searches are cached in worker memory for ten minutes, keyed by title,
role, provider identity, association/selection revisions and settings revision.
Individual download/decode failures use a separate five-minute cache bounded to
2,048 entries per process. This temporary cache does not modify curator exclusions.
SteamGridDB skips unsafe or malformed individual rows, retains valid rows and raw
pagination, and still rejects malformed response envelopes. Its shared request
gate permits at most four simultaneous network operations per process, including
streamed bodies and redirects. Database operations and publication stay serialized
within each job; image decoding retains its existing process-wide bound.

`ArtworkAcquisitionPolicy` shares provider ordering with retained resolution:
configured entries first, then supported defaults (SteamGridDB then IGDB for
posters/banners, IGDB for backdrops, SteamGridDB for logos). Dimension and aspect
ratio checks are suitability gates. Within each page, official-style logos are
preferred; otherwise provider order is preserved rather than ranking by small
crop differences, resolution or asset ID. Decoded dimensions are rechecked;
automatic logos require transparency and visible content. These checks do not establish artistic quality. SteamGridDB
heroes are banners, never backdrops. See [backdrop curation](../features/artwork-curation.md#backdrop-automation-and-composition)
for automatic crop suitability and opt-in review.

A completed search with no suitable backdrop or logo satisfies that optional
requirement without creating an explicit empty selection. The presentation uses
its fallback, and a later enrichment run may search again. Unattempted searches,
provider errors, active work and identity decisions remain outstanding.

Existing image validation, host/redirect checks, credential isolation, CAS
storage, hash locks, and publication transactions remain in place. Publication
rechecks title, selection and provider association revisions under the title lock
and execution fence. A provider failure can fall through without obscuring a
successful role. Successful publication outcomes survive retry within a run.

## Provider cooldown recovery

If a missing role cannot be filled because a required provider is throttled, the
job remains unfinished. The worker checkpoints progress and atomically releases
its execution claim while rearming the existing dispatch at `NextAttemptAtUtc`.
Retry hints are bounded from one second to one hour, defaulting to one minute.
The database rejects execution claims before the persisted due time, including
stale scheduler deliveries after restart. Completed titles and earlier successful
role results remain retained; cancellation remains authoritative while waiting.
No new scheduler or terminal “Deferred” phase is introduced for artwork jobs.

Management routes require Manager authorization; provider credential settings
remain Admin-only. Consumer/console resolved-artwork contracts are unchanged.

api clients: admin - completion scopes/history/results and provider identity
review evidence; generated with `pnpm api:update`. Consumer generation unchanged.

## Catalog review queue

Catalog's **Needs review** view lists decisions on tracked titles independently
of any run. Use its state filter to see automatic work, processing titles or
blocked requirements. A title can need review while another requirement is
processing. A selected title stays visible until the curator moves on, even
after its last requirement leaves the queue. The system and search filters
scope the queue, its counts, and the default scope of a filtered launch.

Catalog and Title actions launch durable execution and open the accepted job.
The server resolves automatic scope from current eligibility. The launcher
offers the scopes available at its entry point. Jobs own execution history,
cancellation, retry, and dispatch. Old enrichment queue and title links open
the corresponding Catalog view.

`EnrichmentAssessmentPolicy` classifies requirement facts in the domain layer.
The persistence query evaluates current provider trust, effective metadata,
artwork selections/assets, operational availability, and active work. It filters
and counts in PostgreSQL, uses keyset pagination, then hydrates only the requested
page. Counts and pages evaluate the same policy in separate requests. Cursors
bind the queue state, search and system scope. EF generates the assessment SQL
and bound parameters. The persistence
reader retains retry, cancellation, and connection lifetime handling. The catalog exposes the same assessment separately from the historical
metadata-attempt status. Core metadata requirements are Description, Genre, and
ReleaseDate; optional credits and ratings do not create a permanent review queue.

Accepted metadata omissions are persisted per title and field. They are explicit
curator decisions, can be reversed, and use the title revision to reject stale
writes. Artwork continues to use its existing explicit empty selection. Provider
confirmation and unlink suppression remain authoritative. Metadata fetched for a
previous provider game is distinguished from current enrichment.

Provider discovery and database assessment share the current-input fingerprint
and recursive trust predicate. Requirement facts join fresh fingerprints for the
active matcher policy in batches and recompute live fingerprints for any stale
titles. Provisional IGDB metadata and artwork use the same evidence, including
the DAT match flag. The metadata join also checks the current match revision and
game before exposing fields and ratings. SteamGridDB uses the fresh fingerprint
for the candidate when available and validates IGDB trust and the dependency
revision live. Confirmed associations retain their precedence. The worker
refreshes stale fingerprints in bounded batches. Input changes mark the
affected rows stale in the same transaction as the change.

Automatic trust depends on active, non-BIOS local
catalog evidence, local name/system, explicit confirmations, matcher version, and
current bridge association revisions. Provider-enriched dates are excluded.
For DAT-backed sources, matching reads the active version of each active
source. Staging a replacement leaves the matching evidence in place. At
activation, a change to the effective game names or years invalidates
automatic decisions that used the previous fingerprint.

For a title with stored SHA-1 ROM matches, discovery considers the active
non-BIOS releases on the title's system linked to those same ROMs. If all the
matches resolve to one clone family in one active DAT version, the family root
and matched release names extend the bounded provider search. Provider identity
still uses the usual name, edition, platform, and year checks. Invalid clone
ancestry or competing families or DAT versions send candidates to curator
review. Explicit provider confirmation still takes precedence.

After a verified ID bridge is tried, SteamGridDB can inherit an accepted
match from the title linked to the family root. The clone and root title must
each have a verified ROM match in the same active DAT version, and conflicting
title or edition evidence requires review. The decision pins the parent
title, DAT release, provider game ID and association revision. Changing the
parent match or losing the active DAT evidence withdraws automatic trust
and hides artwork that depends on it.

The fingerprint records the active version, release, and ROM IDs for the
hash-backed matches. The version pins its parsed clone declarations. Staging
leaves the fingerprint unchanged, while activation and changes to the active
match set can revoke automatic trust. Titles without hash-backed evidence
continue to use the name and year fingerprint.

IGDB can earn automatic trust when the active DAT has no release year. A
complete, consistent search must find one conflict-free candidate with a dated
release on the title's system. Its primary name or an explicit IGDB alias must
match both the catalog title and every hash-matched DAT release's title after
stripping known release annotations. The matched releases must all be retail.
Clone ancestors and other lookup names can help find candidates. Full
enrichment can grant this trust and fetch the metadata. An artwork-only refresh
can revalidate an existing trusted link while preserving still-current
provisional metadata. The decision has the same active-DAT fingerprint and
review actions as other automatic matches.

A complete IGDB search can establish two additional forms of retail identity.
For an ASCII DAT spelling, the same IGDB record must list accented and plain
multi-word aliases that explain the entire spelling difference. Every remaining
edition token must agree. ROMD checks both full spellings against IGDB's exact
names and aliases and requires a dated release on the local platform.
For a retail main game with plausible rivals, each rival must be explicitly
classified as a mod whose parent ID points directly to that main game. The full
title, retail DAT evidence, platform release and exact-name lookup must agree.
Artwork still needs its own title, release year and competing-edition checks.

If normal IGDB discovery leaves a hash-verified retail title unresolved, ROMD
can check up to four exact full-title spellings. A dotted initialism must spell
the initials of every word in its expansion. The other supported form varies
the apostrophe and its preceding space in an elided “’n” between words. Every
lookup must finish consistently. An explicit full name or alias and a dated
local-system release must identify one game. A rival with unknown platform
evidence keeps the match in review. SteamGridDB evaluates artwork independently.

When the trusted IGDB primary title differs from the hash-verified retail DAT
title only in the elided “’n”, ROMD searches SteamGridDB across those spellings.
One artwork identity must match the full DAT title and the trusted IGDB game's
original year on the local system. ROMD also checks exact IGDB names and aliases
for each spelling. Every competing edition must have dated releases on other
systems, all later than the original. A second plausible artwork entry, an
incomplete exact lookup, or conflicting dates or platforms keeps the artwork in
review. This rule does not merge dotted initials.

When hash-matched retail releases corroborate the catalog title, IGDB can
reuse lookups for DAT names that reduce to that title after recognized release
annotations are stripped. Distinct titles and edition labels have their own
queries, and the full release names remain available for review. A change in
the IGDB retail matching policy makes cached IGDB reviews eligible for
reevaluation on the next full enrichment run.

Discovery reads facts and fingerprints in a consistent database snapshot. Import
publication checks trust directly in its existing mutation transaction. The new
fingerprint encoding invalidates legacy automatic decisions for reassessment;
explicit confirmations survive.

A current provisional SteamGridDB or IGDB match can supply missing artwork.
Both policies require an unambiguous active DAT hash match and an exact name
that preserves the edition. The SteamGridDB policy also requires a year from
a trusted IGDB release on the local system. The IGDB policy requires the
candidate itself to supply release evidence for that system. The artwork worker
checks the current provider game and decision revision before publishing
variants for a role. Role settings govern acquisition. Presentation and file
delivery recheck the evidence and serve provisional variants with
`Cache-Control: no-store`. Confirmation promotes retained artwork for the selected
game in the same transaction as the provider link.

Overlapping compatible completion requests share active title work through the
existing durable item ledger. Automatic scope excludes active legacy work as well;
explicit manual selections can still overlap legacy single/bulk enrichment jobs. Full enrichment can satisfy an artwork request;
artwork-only work cannot satisfy full enrichment. A provider decision changed
while work is already running receives a pending follow-up, so an old snapshot
cannot consume the new request. Dynamic tracked/filter/automatic scopes are
resnapshotted for each request rather than hiding newly eligible titles behind a
previous scope signature.

Each issue exposes a typed `state` independent of its available `actions`. The
API names are Satisfied, Automatic, NeedsReview, Blocked, and Processing; satisfied
requirements are omitted from the issue list. Queue presentation selects issues
by state, while action availability controls the offered operations. This is an
admin contract; it does not persist another assessment status.

The Catalog review panel compares provider candidates and handles quick
decisions. It opens the relevant Title section for detailed curation. Title keeps
the status and outstanding requirements visible across its sections. The draft
guard protects unsaved edits, and successful mutations refresh the assessment,
counts, and catalog. Selected assessments refresh every 30 seconds while idle
and every 3 seconds while processing. Pagination leaves cursor-chain refreshes
in progress alone, and pending page requests cannot overwrite a newer selection.

api clients: admin - canonical workspace, omission mutation, and catalog
assessment contracts; regenerated with `pnpm api:update`.


## Persistence and publication

Retained assets carry provider game and asset identifiers, attribution when
available, immutable original file identity, actual dimensions, and bounded
delivery variants. Reimporting the same provider asset and content revision is
idempotent; CAS deduplicates identical bytes independently of provenance.
File cleanup must account for both originals and variants. Artwork-only curation
also retains a title if its final catalog source disappears. When titles merge,
retained source assets move to the target (identical provider/content revisions
are deduplicated). A target pin or pending request wins; otherwise a source pin
transfers. Source pending requests do not transfer, preventing old jobs from
publishing onto another title. Artwork mutations lock their title before changing
assets or selections; multi-title operations take these locks in ascending ID order.
Job title and outcome IDs are historical snapshots without cascading foreign keys.
Deleting a title preserves job history and causes pending imports to finish as
superseded, without introducing a title-to-job lock dependency. Artwork-import job state and retained artwork are part of the current fresh
baseline; baseline downgrades are unsupported.

A per-title/per-role selection stores effective Automatic/Pinned state,
revision, and pending request identity separately. Apply advances the revision
when accepted, but keeps the previous effective artwork until the replacement
original and required variants are usable. Publication atomically verifies the
request revision and worker execution fence. Return to automatic also advances
the revision, invalidating older pending requests. Failed/stale jobs cannot
replace the current selection. Historical `IsPrimary` is not evidence of a pin.

Publication outcomes are monotonic across worker checkpoints. If the database
commits publication but its acknowledgement is lost, a stale retry checkpoint
must preserve the retained asset or superseded outcome. Before exhausting retries,
the worker reconciles against a fresh durable outcome under its execution fence;
an unavailable read remains retryable. Admin status follows the terminal phase,
so a successful retry is still successful even when its error history is retained.

Import acceptance and durable job dispatch share one transaction. An accepted
job persists trusted provider identity and does not depend on a short-lived
preview cache entry surviving a restart. Candidate references and opaque cursors
are scoped and validated; caller-supplied asset URLs are never import inputs.
Adapter downloads validate hosts and redirects and bound bytes, decoded pixels,
time, and supported static formats. Secrets and upstream error details remain
server-side. Consumer composition exposes delivery, never provider management.

SteamGridDB browsing advertises supported dimensions and styles for each role;
it does not advertise a language filter the provider cannot enforce. Candidate
references bind title, curator, provider identity, source location, attribution,
and a ten-minute expiry. Cursors also bind the search filters. Accepted jobs
retain the validated source location independently of the preview cache; the
downloader revalidates its HTTPS host, path and redirects. Provider credentials
are never sent to the artwork CDN. Disabling the provider prevents new browsing
and acceptance; already accepted jobs can finish their selected CDN download.

Preview fetches only bounded thumbnails and keeps processed images in a dedicated
64 MiB, 512-entry cache for five minutes. It creates no database or CAS records.
Retained originals are complete static JPEG, PNG or WebP, limited to 32 MiB,
40 million decoded pixels and 16,384 pixels per dimension. Delivery variants
preserve proportions and orientation, never upscale, and fit within 300×450 and
600×900 for posters or 960×310 and 1920×620 for heroes. Poster, hero and backdrop
variants are WebP at quality 85; logo variants are lossless PNG to keep hard edges
and transparency. Downscaling averages source pixels through mipmaps, so fine detail does
not alias in small variants.

An hourly worker sweep (`ArtworkConversionSweepJob`) rebuilds posters and heroes that
still have PNG variants from their retained originals. Each image commits alone under
its title lock and keeps its asset, original and selection; the new file hash gives it
a new delivery URL and the previous URL stops serving. Once no PNG variants remain, a
sweep is one query. The daily orphaned-file cleanup reclaims the replaced files.

Every file writer, artwork included, uses one path: the file ledger
(`IFileStorageService`). Ordinary request and worker paths stage and compress
content before taking database locks or opening the publication transaction.
The catalog bootstrap retains its reviewed
[locked CAS publication exception](backend-mutations.md#locked-cas-publication).
Inside the caller's transaction, ordinary writers publish that transaction's files
in one batch, taking database-scoped hash locks in one global order and staging
file rows. The owner conditionally flushes pending receipt identities before
reading them and adding references; the locks remain held until commit.
Artwork stages the original and its variants together and publishes them after
its selection checks. Writers of title media and artwork
lock the title before publishing, so they cannot deadlock on shared image bytes.
ROM and DAT ingest update titles after publishing, but their bytes never coincide
with title media, and PostgreSQL would detect and abort such a deadlock. Deletion commits
the row deletion first, then deletes the blob only if no row claims it, rechecking
under the lock. Orphan snapshots only nominate candidates for deletion. This
prevents cleanup from removing newly published content, and every file row keeps
its blob. If blob deletion fails after the row deletion commits, the blob remains
as an orphan for the orphan sweep. `FileLedgerBoundaryArchitectureTests` fails if
anything else takes file locks, writes the content store, or creates file rows.

## Provider configuration and client caching

Runtime provider configuration is available to administrators in **Integrations**;
automatic acquisition preferences are in **Settings**. The API key is
encrypted in persistence and is never returned to clients. Deployments can supply
`Providers__SteamGridDb__ApiKey` to both Admin and worker hosts instead; the presence
of that setting makes configuration deployment-managed, including an explicit
empty value, which disables access. Do not add a default empty environment value
to deployment templates: that would prevent runtime configuration. Consumer hosts
do not register provider settings, browsing, import or credential services.

Consumer web artwork caching retains at most 64 recently viewed images and 32 MiB
in total, with a 4 MiB per-image limit. Entries are scoped by account, server and
versioned delivery identity. Immutable artwork is cache-first; legacy media is
network-first with a cached fallback. Cached artwork can render without the
network when the title data is available. This does not add offline authentication,
metadata persistence or a cold-start offline web application.

Console artwork caching follows successful installations. It stores bounded
delivery bytes and a manifest under the application support artwork directory,
scoped by server and release, outside verified ROM directories. Installed titles
can read these files after restart without network access. Failed refreshes retain
the previous role; an explicit cleared role removes it. Uninstallation removes
the release's artwork. This requires no Drift schema change.


## Retention and contracts

`POST /api/titles/{titleId}/artwork-candidates/{candidateId}/import` accepts a
server-issued candidate reference for that candidate. A candidate's id is a stable
digest of its source URL; hiding uses the same id with
`PUT /api/titles/{titleId}/hidden-artwork-candidates/{candidateId}`. A hidden
candidate stays hidden: no route lists or offers it again. The reference is
title/user scoped, expires, and is bound to the provider match revision. The new media belongs to the title, so the import
requires the title's ETag in `If-Match` and answers 201 with the created media and
the title's new ETag; a repeat of the same original answers 200 and writes
nothing. Imports validate downloaded image bytes and retain the original,
attribution, and source page. A second match validation occurs inside the
application-owned transaction before committing the append.

Deleting a title media item (`DELETE /api/titles/{titleId}/media/{mediaId}`) also
removes it from the artwork: its source URL is excluded so enrichment and automatic
fills never acquire it again, and, when it was the title's last media row for that
file, assets of the file are rejected and roles showing it return to automatic.
While another media row of the title still shows the same file, those assets and
roles stay as they are.

Manually collected provider media uses `gallery:<providerId>` as its persisted
source identity. This keeps it separate from enrichment-owned media. Do not strip
that prefix in persistence, merge, or rematerialization code. UI labels display
the provider's readable name. Ordinary uploads retain source `user`.


## Media collection

Title media can sit on one of the title's canonical releases (`CatalogReleaseId`,
set to null when the release is deleted) or stay title-level, and records an
optional region and language (trimmed, at most 100 characters, no control
characters) and the provider asset ID. Packaging types (`BoxFront` through
`DiscLabel`) may be preferred: the database allows preference only on packaging
and keeps one preferred row per title, type and release; title-level uniqueness
is enforced by the aggregate under the title lock. A preference displaces the
previous one in the same write. Merges carry curated media with its facts but
drop preference.

`PATCH /api/titles/{titleId}/media/{mediaId}` with `{ "classification": … }`
replaces type, release, region, language and preference under the title's
`If-Match`. Only `user` and `gallery:*` media can change type, never between an
image type and `Manual`. Moving the primary item of a type promotes the earliest
remaining one. Uploads take `releaseId`, `region` and `language` query
parameters; the release must belong to the title.

A `Manual` is a structurally validated PDF (header, `startxref`, `%%EOF`, at most
128 MiB, no `/Encrypt`, `/JavaScript` or `/Launch`). The anonymous `/media/{id}`
lane never serves documents. The admin resource
`GET /api/titles/{titleId}/media/{mediaId}` returns the PDF as its alternate
representation for `Accept: application/pdf`, with range support, `nosniff`, a
sandboxing content security policy and private revalidation. The admin viewer
loads pdf.js on demand, sends the bearer token on its range requests, and keeps
scripting and XFA off; the build publishes pdf.js decoders, CMaps and standard
fonts under `/pdfjs/`, without its scripting engine.

Consumer lists and media delivery expose only the original eight media types, so
packaging and manuals add no consumer or console contract.

## Schema and validation

The current fresh application baseline installs artwork selections, assets,
identity decisions, completion ledgers, accepted omissions and durable cooldown
state. Follow the [database boundary](../self-hosting/configuration.md#database-and-installation-boundary)
and worker-first deployment procedure; historical migrations 20–40 are not an
upgrade chain for current releases.

Use the [validation routes](../../AGENTS.md#validation) for affected surfaces.
Controlled-provider tests cover identity, preview non-mutation, URL/reference
validation, revision/execution fences, atomic publication, retry and retained
file ownership. Review actual provider matches, image quality and client
composition separately. Offline claims require retained device bytes and
restart testing; a stored URL alone does not establish offline operation.
