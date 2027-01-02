# .NET development standards

Use the task table and relevant sections when designing, implementing or reviewing
backend changes; expand to linked owners when their contracts are affected.
This guide defines the quality bar for changed behavior; existing code is an
example to inspect, not proof that every rule is satisfied. Keep unrelated
product refactors separate from guidance and tooling changes.

Contract and invariant rules below are requirements. Preferred patterns are
defaults that can be changed with a concrete reason in the pull request.
Optional techniques, including property-based testing and performance tuning,
need a demonstrated benefit. Scale design and verification to the risk.

## Start with the owning boundary

Read the relevant owners before changing their behavior:

| Change | Required reading |
| --- | --- |
| Mutations, transactions, events, jobs or cancellation | [Transaction and event decision](../decisions/admin-use-case-transaction-event-boundaries.md), then [backend mutation patterns](../architecture/backend-mutations.md) |
| HTTP contracts, authorization, IDs, errors, pagination or concurrency | [API contract policy](../decisions/api-contract-policy.md) and the [API client workflow](../../.agents/skills/romd-web-api-client/SKILL.md) |
| Host composition, admin/consumer ownership or worker registration | [Host ownership decision](../decisions/plane-ownership.md) and [split-host topology](../architecture/split-host-topology.md) |
| Schema or persistence policy | [PostgreSQL decision](../decisions/postgresql-single-provider.md) and [schema workflow](#postgresql-schema) |

These documents own their contracts. This guide supplies implementation and
review patterns without replacing those rules. A consumer contract change
includes the console's handwritten Dart client and console checks, even when
the generated TypeScript drift check passes.

## Dependencies and feature ownership

Compile-time dependency direction is explicit: application projects depend on
Domain; Persistence and Infrastructure implement application-owned ports and
depend inward. Domain has no dependency on application, host, persistence or
external frameworks. Host composition roots connect adapters to ports;
endpoint behavior uses application contracts rather than adapter types.

Organize use cases by capability within these boundaries. Keep related commands,
queries and policies discoverable under their owning feature. Shared code needs
shared semantics and ownership, not just similar syntax. Keep interfaces focused
on the capability their caller needs; an interface should protect a boundary,
encapsulate complexity or support meaningful substitution. Prefer composition
over inheritance unless the hierarchy expresses a stable relationship.

Expose only the types and members needed across an assembly or feature boundary.
Use `internal` implementations when composition permits it and `sealed` by
default. Add project or module boundaries when they enforce a needed dependency
rule, rather than to reach a prescribed number of layers.

### DAT documents

[`Romd.Dat`](../../src/Romd.Dat/Romd.Dat.csproj) owns DAT parsing, Logiqx XML
writing, and clone parent resolution. The writer streams UTF-8 to a caller-owned
destination. Callers should stage a file and publish it only after a successful
write.

The writer emits the fields modeled by ROMD, using `datafile` and `game` XML
elements. It preserves entry order, file order within each kind, relationship
declarations, categories, BIOS declarations, and ROM and disk facts. A
`nodump` ROM can omit its byte size. An explicit zero stays a known size.
Malformed size and supported checksum declarations prevent export.

For authored entries, set `DeclaredCategory` and `BiosDeclaration` when the DAT
should declare them. Use `BiosDeclaration = "yes"` for an explicit BIOS marker.
The reader derives name metadata, BIOS classification, and catalog provenance
from the exported declarations. Original XML and dialect-specific fields outside
the model are available from the retained source document. Replacement review
also checks the candidate's file evidence and document limits.

## Contract type names

Types in `Romd.Contracts.*` omit the `Dto` suffix; their project and namespace
already identify them as contracts. Name each type for its meaning and shape,
such as `Library`, `CollectionItem`, `SystemSummary`, or `ConsumerTitleDetail`.
Keep meaningful qualifiers and suffixes, including `Consumer`, `Request`,
`Response`, `Summary`, `Detail`, and `Manifest`; do not replace `Dto` with a
blanket `Response` or `Contract` suffix.

Contract types remain separate from domain and persistence types even when
their names match. Resolve ambiguous names with explicit namespace or type
aliases at mapping boundaries. Renames must update backend references, OpenAPI
snapshots, generated clients, and affected callers together through the
[API client workflow](../../.agents/skills/romd-web-api-client/SKILL.md), while
preserving JSON member names, enum values, and discriminator values unless a
wire change is explicitly intended.

## Pure decisions and explicit effects

Prefer a functional core with imperative orchestration:

1. Read the facts needed by a use case through its ports.
2. Decide with a pure policy or an invariant-preserving domain operation.
3. Revalidate assumptions that can change, then commit the mutation and durable
   work intents through the owning transaction boundary.
4. Execute required external effects through the durable dispatch mechanism.

A pure policy depends on explicit inputs, returns a decision or plan, and does
no database, filesystem, network or process I/O. It does not read ambient user
state or the system clock. Obtain time from `TimeProvider` or the existing
clock in orchestration and pass the timestamp to domain behavior. Supply other
nondeterministic inputs explicitly when they affect decisions or test outcomes.
Pure policies can be static functions; they do not need a service and interface
solely to be injected.

Keep exact timestamp facts in domain and in-memory result assertions. The backend
[`DateTimeOffset` converters](../../src/Romd.Persistence/RomDbContext.cs) store values
at Unix-millisecond precision; compare database readbacks with that round-trip
value. Retain finer-precision inputs and assertions where no persistence conversion
occurs. Do not change the stored representation to make a test pass.

Use immutable facts and results when callers need stable values. Local variables,
loops and mutation inside an algorithm are appropriate when they keep the
implementation clear or avoid measured allocation costs. Functional style does
not require replacing streaming or buffer-oriented media code with LINQ.

## Encapsulation and valid state

An aggregate owns the operations needed to preserve its invariants. Public
setters and child mutators must not let callers bypass those operations.
Validate a complete transition before changing state so a rejected operation
leaves the object valid. A mutable aggregate with guarded behavior is a useful
default; immutable snapshots and plans serve different needs.

Own retained collection inputs. Copy caller-owned mutable collections, and
expose a read-only view or immutable value that cannot be cast back to the
aggregate's mutable backing collection. Consider mutable elements as well as
the collection itself. `IReadOnlyList<T>` limits access through an interface;
it does not establish immutability. A record or `init` property also gives only
shallow immutability when it references mutable objects.

Use value objects where identity, units, validation or equality prevent likely
mistakes, such as hashes and storage keys. Prefer explicit outcome variants or
validated types when nullable fields, strings or independent booleans permit
contradictory states. Define allowed state transitions and rejection outcomes.
Preserve persisted and wire representations through deliberate mappings and
migrations; stronger internal types do not authorize renaming contract values.
Check the default value and equality semantics before choosing a struct or
record, especially when it contains collections.

## Errors and validation

| Situation | Handling |
| --- | --- |
| Expected business rejection, conflict or missing state | Return an explicit result; handlers use `ErrorOr<T>` and the existing `*Errors` factories. |
| Programmer misuse or an impossible internal state | Fail explicitly with a guard or exception. |
| Infrastructure failure | Preserve the cause and let the established boundary translate or report it; do not turn every exception into a business rejection. |
| Cancellation | Propagate the token and preserve cancellation semantics rather than reporting an ordinary failure or retrying blindly. |

Keep the domain independent of HTTP and application result libraries. A domain
operation can return a focused outcome, `Try` result or domain result type as
needed; the handler translates it to the application error contract.

Name validation ownership. Request binding and validators check input shape;
domain behavior enforces business invariants regardless of the caller;
database constraints protect persisted and concurrent integrity. Rechecking an
invariant at another trust or concurrency boundary is deliberate defense.
Avoid copying the same policy independently into endpoints, handlers and stores.

## Writes and reads

Use the [mutation guide](../architecture/backend-mutations.md) for short
handler-owned transactions, staged writes, revision checks and durable work.
External preparation finishes outside a database transaction; revalidate the
facts a write depends on when entering its protected boundary. The
[locked CAS publication protocol](../architecture/backend-mutations.md#locked-cas-publication)
defines the required storage effect under file locks. Automatic retries need
an idempotent operation and an explicit budget. A cancellation or lost response
after commit does not mean the durable mutation was rolled back.

Read ports return bounded application projections or domain values appropriate
to their use case. A query does not need to load a full aggregate to display a
list or detail screen. EF entities and `IQueryable` stay behind persistence
ports. Keep authorization and consistency promises explicit in projections.
Use keyset pagination by default; the API policy owns the narrow exceptions.
Measure query shape, round trips and allocations before adding parallelism or
caching. A scoped `DbContext` runs one operation at a time, and mutating reads
use `.AsTracking()` because ROMD defaults to no tracking.

## PostgreSQL schema

The application database is PostgreSQL 18. `src/Romd.Persistence/Migrations`
contains one fresh-install baseline, `20261031050000_FreshMediaBaseline`.
It installs the guarded media fact resources alongside the remaining application
schema. The additive `20261102000000_PspUmdObservations` migration adds nullable
PSP observations without backfilling evidence. The additive
`20261109000000_SaturnCdObservations` migration adds distinct Saturn fields while
preserving PS1 observations and constraints. The additive
`20261117000000_JobDispatchExpiryIndex` migration indexes expired execution
claims for dispatch recovery. The additive
`20261118000000_SystemHardwareMetadata` migration adds optional hardware facts for
installation-owned systems. The additive `20261118194850_SignInMessage`
migration seeds an empty server-wide web sign-in message. The additive
`20261120162632_MediaCollection` migration adds release placement, region,
language, packaging preference and provider asset identity to title media; existing
rows stay title-level. The additive `20261121030000_ImportOutcomeReasons` migration
records an optional reason on new import outcomes. The additive
`20261121040529_ServerImportInbox` migration records drop-folder activity and the
file selection for each accepted job. The
`20261121060000_RemoveServerImportFileHistory` migration removes the separate
folder-wide file history. The additive `20261121200000_LibraryPublicationOutcome`
migration records reviewed revisions and outcomes on library publication jobs.
The additive `20261123000000_DatParentDeclarations` migration adds optional
Logiqx entry and clone parent IDs to DAT entries. The additive
`20261123010000_ActiveDatProviderIdentity` migration scopes the provider
identity fingerprint to active DAT versions. The additive
`20261123020000_HashBackedDatProviderIdentity` migration adds the shared
SHA-1 match query, a clone parent ID index, and the matched DAT version and
release IDs to the provider trust fingerprint. The additive
`20261123030000_ProvisionalSteamGridDbPosters` migration records provisional
posters and checks that the provider decision still authorizes their display.
The additive `20261123040000_ProvisionalProviderArtwork` migration extends
that authorization to the other supported artwork roles. The additive
`20261123050000_ProvisionalTitleMetadata` migration stores provisional
metadata and checks its evidence during presentation. The additive
`20261123162217_ConsumerWebAppRegistrations` migration records operator-approved
browser registrations and worker provisioning state and makes disablement permanent.
The additive
`20261124000000_DatParentProviderIdentity` migration validates inherited
provider identities and the artwork they authorize. The additive
`20261124010000_ArtworkPlatformAliasEvidence` migration validates the
ROMD-owned system aliases used for artwork release-year matches. The additive
`20261124015000_ProvisionalArtworkPlatformAliasEvidence` migration extends
that validation to provisional artwork. The additive
`20261124020000_TitleMergeRedirects` migration records the surviving titles for
offline play-session submissions. The additive `20261124201434_TitleLookupNames`
migration stores curator-managed search names on titles. The additive
`20261126001626_SystemConsoleArtwork` migration stores separate references for
bundled console artwork and installation overrides. The additive
`20261126042256_SystemControllerArtwork` migration adds a distinct slot for
controller artwork. The additive `20261127024621_PlayLaterEntries` migration
stores account-owned title bookmarks. Migration `20261128152745_ProfileAppearance`
adds the profile catalog, server defaults, and account-owned appearance.
The additive `20261128200000_RomLookupIndexes` migration indexes ROM SHA-1
lookups and logical ROM references on the SQL-owned media tables; SHA-1 stays
non-unique. The additive `20261130030920_BulkEnrichmentUnresolvedTitles` migration
records the titles a deferred bulk enrichment run left unresolved. The additive
`20261130120000_MediaFactRepresentationIndexes` migration indexes the
representation references that media fact reads filter on. The
`20261201000000_SetBasedProviderIdentityFingerprints` migration changes functions
only: trust checks build the identity fingerprint only when they compare it, and
requirement facts build a batch's fingerprints in one call. The additive
`20261201195234_ImportSourceIndex` migration adds the worker's path-import source
index. Each source entry records its size, modification time, device, inode, and
change time. Each member records the ROM it produced. The
`20261202000000_TitleIdentityFingerprints` migration adds one stored fingerprint
row per title and input triggers that append a stale marker per affected title
and transaction. The fingerprint functions use the fresh view when it has a
value for the policy version and otherwise compute from live facts. The
invalidation table has no title foreign key, so two input writers can mark the
same title without locking each other or acquiring a title lock in a trigger.
The additive `20261202010000_ProviderIdentityFingerprintRefreshJobs` migration
enforces a single active worker-internal refresh job. The function-only
`20261202020000_UseFreshProviderIdentityFingerprints` migration joins fresh
fingerprint evidence into provisional presentation queries. Requirement facts
read fresh evidence through the existing batched fingerprint query.
The additive `20261202030000_LibraryMaterializationClaims` migration stores
the pending library update flag and adds the claim and invalidation functions.
Worker provisioning reapplies their Admin and Worker execution grants after a
restore that recreated the functions with default privileges.
The additive `20261202070000_ImportSourceLooseTrackingCoverage` migration stores
prior title coverage for exact loose import sources.
The additive `20261202080000_PathImportRescan` migration records whether a path
import should process unchanged sources again.
The additive `20261202090000_ImportSourceCdProof` migration adds worker-owned CD
receipts alongside ordinary import outcomes and stores the catalog and BIN proof
for indexed loose CD CHDs.
Migration `20261202170510_RecoverImportSourceCdReceipts` retains the latest
pending worker-owned CD proof per exact source witness and tracking mode.
The proof survives job history cleanup and is removed when that same proof
is promoted to the index. The migration backfills retained receipts and
clears the retry age for uploads still waiting only on promotion.

Migration `20261229022417_LibraryInheritance` adds the nullable source reference
and inherited collection placement state. Existing libraries keep their catalog
scope and local shelves. Migration
`20261229162757_LibraryCollectionSources` adds explicit collection selection
links, membership revisions and transactional invalidation for each dependent
draft. Shelf placement does not populate these links.
Migration `20261229213456_UnifiedLibraryInputs` records each collection's
role, preserves existing inclusions and adds indexed `LibraryDependencies`
for the builder. Migration `20261230010000_LibraryBrowseVersions` adds
transactional change tracking for the [Live game browser](../architecture/library-publication.md#live-game-browser).
Migration `20261230190854_CatalogSelectionRules` stores saved collection filters
and marks new automatic items. Existing members remain manual.
Migration `20261231004717_CuratedCollections` adds a Curated default to
collections without rewriting rules, items or placements. System lists
remain read-only. Migration `20261231013000_SmartCollections` records catalog
writer versions and each Smart collection's last successful observation
and failed attempt. It enables no automatic updates on upgrade.
Migration `20261231124406_CatalogSelectionReceipts` records the actor,
intent and original response for each reviewed collection creation from
Catalog. Deleting the collection preserves the receipt to prevent a retry
from creating another collection.
Migration `20261231124553_CollectionBundles` adds flat collection bundles
and library links. The effective source view combines direct links and
bundle members for publication checks and invalidation. Existing library
sources, selections and shelves keep their original relationships.
Migration `20261231204853_LibraryComposition` adds skipped bundle members,
published shelf snapshots and reviewed exceptions. The effective source view
excludes skips per library and bundle. Migration `20261231205900_InitializePublishedLibraries`
captures the visible shelves of published libraries, represents All Titles
as a built-in source and invalidates pending approvals for individual picks.
Migration `20261231210200_SerializeLibraryAllowanceReview` guards reviews
against concurrent rating edits, including the first allowance for a game
outside the library's selected systems.
Migration `20261231222700_BatchCollectionMembershipChanges` collects the affected
collections from PostgreSQL transition tables before invalidating dependent
drafts. Migration `20270101044404_AdditionalLibraryMemberships` adds secondary
grants with indexes in both directions. The user row retains the starting
assignment. Migration `20270101135050_PinVfsConnections` pins existing WebDAV
connections to their current starting library. Migration
`20270101184002_LibraryLiveCuration` adds expiring, ordered Live selections
with per-title exclusions. Migration `20270101194424_RemoveSavedLibraryViews`
drops the obsolete `LibraryViews` table and its data. Schema readiness is
version 128.

Fingerprint input writes use read committed transactions. Their triggers take
the shared fingerprint advisory guard and read input relationships after
acquiring it. A refresher must use a separate statement to acquire the exclusive
guard with `romd.title_identity_try_lock_refresh()` inside a read committed
transaction before reading any inputs. It updates a bounded batch of existing
fingerprint rows and deletes their invalidation markers in the same commit.
The worker locks its execution claim first. After taking the exclusive guard
it locks only cache rows. Title deletion takes the shared guard before the
fingerprint row cascades. Invalidation rows left by deleted titles can be
removed under the exclusive guard.
Admin input triggers can create the empty cache rows and append invalidations.
Only the worker runtime can populate the fingerprints and remove invalidations.
Worker provisioning reapplies these grants before publishing readiness, including
after a restore that recreated the objects with default privileges.
The SQL resources executed by the baseline are immutable and SHA-256 pinned by
`FreshMediaBaselineResourceTests`;
subsequent schema changes require a new migration. `RuntimeFactGrants.sql` is
separate startup policy, reapplied on every provision, and must stay idempotent.
Unsupported existing or unversioned application schemas are refused before any schema writes. Legacy upgrades,
evidence conversion, backfills and baseline downgrades are unsupported.

Migrations shipped by the supported stable release are immutable. The
`persistence.shipped-migrations` check (`mise run test` and the CI backend job)
uses the tag and exact commit pinned in `scripts/release/upgrade-baseline.json`.
It builds the pinned release and the working tree and runs each tree's pinned
EF CLI. Every migration EF lists must appear in the generated SQL in order. The
check requires identical SQL for each shipped migration and later IDs for new
migrations. This covers embedded resources and shared members that migrations
read. Keep a frozen copy of any startup grants that a migration applies.
Install the released worker's ASP.NET Core runtime alongside the current SDK when
the release targets an older major version. CI installs it from that release's
`global.json` before running the comparison.
`python3 scripts/validation/shipped_migrations.py --tag <tag>` audits another tag.

Only the worker provisions: `PostgreSqlSchemaProvisioner` (or
`--migrate-database`) runs as `romd_provisioner`, applies pending migrations, narrows
runtime grants and publishes `romd.romd_schema`. API hosts read that version and
fail readiness closed. Preserve unrelated schema constraints and functions when
adding migrations; SQL-owned media tables are excluded from EF scaffolding.

Restore the repository-pinned EF CLI before schema work. Keep
`.config/dotnet-tools.json` aligned with `Directory.Packages.props`; do not use
the global CLI. Check the model with:

```bash
mise run tools:restore
dotnet ef migrations has-pending-model-changes \
  --project src/Romd.Persistence \
  --startup-project src/Romd.Worker.Host
```

## .NET implementation practices

- Use async APIs through the I/O call chain and propagate cancellation tokens.
  Avoid blocking on tasks, `async void`, and detached work that captures scoped
  services. Bounded concurrency needs independent state/scopes and a stated
  consistency contract.
- Inject dependencies explicitly. Keep service resolution in composition or
  established scope factories, and preserve DI lifetime ownership. A singleton
  must not retain scoped services. Dispose owned resources with `using` or
  `await using`; the caller does not dispose injected services it does not own.
- Use the existing configured HTTP clients and resilience policies. Define
  timeouts, cancellation and retry ownership together; avoid layered retries
  and replaying non-idempotent requests. Stream large responses and dispose
  responses/streams according to their ownership contract.
- Use structured logs with stable event meaning and useful correlation. Keep
  secrets, tokens and private media data out of logs. Report failures at the
  owning boundary so retries do not generate duplicate or misleading errors.
- Prefer primary constructors for straightforward dependency capture and records
  for data with appropriate value semantics. Use explicit constructors when
  validation, initialization or ownership is clearer that way.
- Let names and control flow explain behavior. Extract methods around meaningful
  concepts, keep responsibilities cohesive, and comment on reasons, invariants
  and trade-offs. Choose pattern matching, LINQ or loops for clarity. Avoid
  arbitrary method-size rules and speculative generic frameworks.
- `.editorconfig` owns formatting. Use repository validation tooling and the
  pinned SDK; do not add a competing formatter or silence warnings for a pass.
  Optimize hot media paths with streaming, spans and pooled buffers when the
  ownership and measurements justify the complexity.

## Examples and verification

These examples demonstrate particular patterns, not blanket templates:

| Example | Pattern to inspect |
| --- | --- |
| [Provider identity policy](../../src/Romd.Domain/Catalog/ProviderIdentityPolicy.cs) | Owned immutable evidence, explicit search completeness and trusted bridges produce constrained deterministic outcomes. |
| [Title metadata resolution](../../src/Romd.Domain/Catalog/TitleMetadataResolutionPolicy.cs) | Typed captured facts produce a complete result before the aggregate applies effective fields, provenance and ratings. |
| [Add collection title](../../src/Romd.Admin.Application/Collections/Commands/AddTitle/AddTitle.cs) | Short transaction ownership, locked mutation, staged write and response read. |
| [Consumer title query](../../src/Romd.Consumer.Application/Browse/Queries/GetConsumerTitle/GetConsumerTitle.cs) | Caller scope, purpose-built read result and explicit outcome mapping. |
| [Container facts](../../src/Romd.Domain/Source/Rom/RomContainerFacts.cs) | Guarded construction, distinct variants and owned immutable captured metadata. |
| [Title encapsulation tests](../../tests/Romd.Domain.Tests/Catalog/TitleEncapsulationTests.cs) | Checks for external collection mutation and aggregate-bypassing child methods. |

Test observable behavior and invariant preservation, including rejected
transitions. Pure-policy tests should need no database or mock graph. Use table
cases or property-based tests for properties such as normalization idempotence,
ordering permutations, round trips and state transitions when they cover risks
better than examples alone. A new test library is an optional dependency choice.
Keep real PostgreSQL tests for locking, constraints, transaction atomicity and
recovery; mocks do not prove those guarantees. Architecture checks should pin
important dependency/capability boundaries while permitting internal refactoring.

The [domain time guard](../../tests/Romd.Infrastructure.Tests/Architecture/DomainTimeArchitectureTests.cs)
checks maintained source for ambient framework clock reads and `TimeProvider`
dependencies. The [transaction capability ledger](../../tests/Romd.Infrastructure.Tests/Persistence/RepositoryTransactionOwnershipArchitectureTests.Capabilities.cs)
records direct save/transaction sites across adapter types, with remaining
migration debt separate from reviewed worker, snapshot and batch protocols.
Both checks have explicit limits; validate runtime ownership and behavior too.

[Root validation routing](../../AGENTS.md#validation) selects checks, and
[test instructions](../../tests/AGENTS.md) explain test ownership. A style or
architecture scan cannot establish runtime correctness. In review, verify the
changed behavior, its boundaries, collection ownership, failure/cancellation
paths and meaningful test evidence; distinguish a preferred pattern from a
contract requirement.

Run `mise run dotnet:style -- --base origin/main` from the root for changed C#
files. The SDK whitespace formatter checks complete maintained files changed
since the base, including local changes, and excludes generated output. Pin
`--base` to a revision when citing reproducible evidence. An `.editorconfig`
change broadens the checked files conservatively. This gate does not certify
untouched files, enforce IDE style suggestions or turn general analyzer warnings
into errors; backend builds and behavior checks remain separate.

For a newly created Git ref, CI passes
the all-zero previous object ID. This checks every maintained C# file without
requiring a parent commit. Reproduce that selection with
`mise run dotnet:style -- --base 0000000000000000000000000000000000000000`.
A missing named base, missing commit or unrelated history still fails closed.

Further reference: Microsoft's [architectural principles](https://learn.microsoft.com/en-us/dotnet/architecture/modern-web-apps-azure/architectural-principles),
[domain validation](https://learn.microsoft.com/en-us/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/domain-model-layer-validations),
[CQRS reads](https://learn.microsoft.com/en-us/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/cqrs-microservice-reads)
and [record immutability](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/record#immutability).
