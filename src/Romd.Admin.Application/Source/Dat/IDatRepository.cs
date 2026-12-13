using ErrorOr;
using Romd.Application.Common.Pagination;
using Romd.Domain.Catalog;
using Romd.Domain.Hashing;
using Romd.Domain.Source.Dat;

namespace Romd.Admin.Application.Source.Dat;

public interface IDatRepository
{
    Task<ErrorOr<PagedList<DatWithSize>>> GetPageAsync(int? platformId, bool? unrouted, string? query, string? cursor, int limit, CancellationToken ct);
    Task<ErrorOr<PagedList<DatWithSourceStatus>>> GetSystemPageAsync(int platformId, string? query, string? cursor, int limit, CancellationToken ct);

    Task<IReadOnlyList<DatReviewRomLink>> GetReviewRomLinksAsync(int datId, CancellationToken ct);
    Task<IReadOnlyList<DatReviewTitleLink>> GetReviewTitleLinksAsync(int datId, CancellationToken ct);
    Task<IReadOnlyList<DatReviewStoredRom>> GetReviewStoredRomsAsync(Sha1[] candidateHashes, CancellationToken ct);

    Task<DatFile?> GetByIdAsync(int id, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Gets the live (Active or PendingActivation) version referencing the stored file.
    ///     Superseded provenance rows are ignored so retained history never trips duplicate
    ///     detection: re-uploading superseded content is the legitimate rollback path.
    /// </summary>
    Task<DatFile?> GetByFileIdAsync(int fileId, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Gets the live version referencing stored content with this SHA-256, as
    ///     <see cref="GetByFileIdAsync" /> does, before the content has a file row of its own.
    /// </summary>
    Task<DatFile?> GetByFileSha256Async(Sha256 sha256, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Gets the source's current Active version, if any.
    /// </summary>
    Task<DatFile?> GetActiveBySourceIdAsync(int datSourceId, CancellationToken cancellationToken = default);

    Task<IReadOnlyList<DatFile>> GetAllAsync(CancellationToken cancellationToken = default);
    Task<DateTimeOffset?> GetLatestActiveImportAtAsync(CancellationToken cancellationToken = default);

    /// <summary>
    ///     Gets a DAT by id together with the size of its stored source file (left-joined from CAS).
    /// </summary>
    Task<DatWithSize?> GetByIdWithSizeAsync(int id, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Gets all DATs together with the size of each stored source file (left-joined from CAS).
    /// </summary>
    Task<IReadOnlyList<DatWithSize>> GetAllWithSizeAsync(CancellationToken cancellationToken = default);

    /// <summary>
    ///     Gets a platform's Active DATs with their catalog source status and id, joined in a
    ///     single query snapshot so concurrent deletions never surface torn rows.
    /// </summary>
    Task<IReadOnlyList<DatWithSourceStatus>> GetByPlatformIdAsync(
        int platformId,
        CancellationToken cancellationToken = default);

    /// <summary>
    ///     Gets all unrouted Active DATs with their catalog source status and id, joined in a
    ///     single query snapshot so concurrent deletions never surface torn rows.
    /// </summary>
    Task<IReadOnlyList<DatWithSourceStatus>> GetUnroutedAsync(CancellationToken cancellationToken = default);

    /// <summary>
    ///     Counts distinct stored ROM files matched to each of the given DATs.
    ///     DATs with no matched files are absent from the result.
    /// </summary>
    Task<IReadOnlyDictionary<int, int>> CountMatchedRomFilesByDatAsync(
        IReadOnlyList<int> datIds,
        CancellationToken cancellationToken = default);
    /// <summary>
    ///     Stages a DAT row and its new source anchor without saving. The caller owns the
    ///     flush and commit; the generated source id is fixed up onto the DAT row at flush.
    /// </summary>
    Task AddStagedAsync(DatFile datFile, DatSource source, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Stages a new version row for an existing source without saving. The caller owns
    ///     the flush and commit; the partial unique indexes enforce lifecycle exclusivity.
    /// </summary>
    Task AddVersionStagedAsync(DatFile datFile, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Stages the version's lifecycle transition (Lifecycle and SupersededAt) without
    ///     saving. The caller owns the flush and commit.
    /// </summary>
    Task UpdateLifecycleStagedAsync(DatFile datFile, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Deletes the version's parsed game graph within the caller's ambient transaction.
    ///     Provider payload child rows cascade at the database; catalog projection provenance
    ///     converges after the caller marks the affected platform Dirty. The DatFile row itself
    ///     is retained.
    /// </summary>
    Task DeleteGamesByDatFileIdAsync(int datFileId, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Retention N=1: deletes every Superseded version of the source except the most
    ///     recently superseded one. Idempotent and safely re-runnable; deleted rows release
    ///     their stored-file references for the recurring orphan cleanup.
    /// </summary>
    Task<int> DeleteSupersededVersionsBeyondMostRecentAsync(
        int datSourceId,
        CancellationToken cancellationToken = default);

    /// <summary>
    ///     Deletes abandoned PendingActivation versions imported before the cutoff that no
    ///     non-terminal replace job references via its persisted NewDatId. The version row
    ///     and its parsed graph go together (child rows cascade at the database); the source
    ///     anchor and its Active version are untouched. Idempotent; deleted rows release
    ///     their stored-file references for the recurring orphan cleanup.
    /// </summary>
    Task<int> DeleteAbandonedPendingVersionsAsync(
        DateTimeOffset importedBefore,
        CancellationToken cancellationToken = default);

    /// <summary>
    ///     Gets every routed platform on a PendingActivation version older than the cutoff.
    ///     This deliberate superset ignores job phase and claim presence, so a concurrent change
    ///     that makes a candidate deletable cannot escape catalog invalidation.
    /// </summary>
    Task<IReadOnlyList<int>> GetRoutedPlatformIdsWithAgedPendingVersionsAsync(
        DateTimeOffset importedBefore,
        CancellationToken cancellationToken = default);

    /// <summary>
    ///     Gets ids of sources holding more Superseded versions than the N=1 retention
    ///     policy allows, for the convergence sweep's retention backstop.
    /// </summary>
    Task<IReadOnlyList<int>> GetSourceIdsExceedingSupersededRetentionAsync(
        CancellationToken cancellationToken = default);

    /// <summary>
    ///     Returns whether one source currently exceeds the N=1 superseded-version retention
    ///     limit. Used as a read-only preflight so the immediate replacement path does not open
    ///     a no-op write transaction for the first retained superseded version.
    /// </summary>
    Task<bool> HasSupersededVersionsBeyondRetentionAsync(
        int datSourceId,
        CancellationToken cancellationToken = default);

    /// <summary>
    ///     Gets every routed platform represented by any version of the source. This deliberate
    ///     superset remains safe if lifecycle/winner state changes before the retention delete
    ///     under ReadCommitted isolation.
    /// </summary>
    Task<IReadOnlyList<int>> GetRoutedPlatformIdsBySourceIdAsync(
        int datSourceId,
        CancellationToken cancellationToken = default);

    /// <summary>
    ///     Deletes the source anchor when no DAT versions reference it anymore. Executes within
    ///     the caller's ambient transaction so a last-version delete leaves no orphan anchor.
    /// </summary>
    Task DeleteSourceIfOrphanedAsync(int datSourceId, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Gets the neutral catalog source realized by a DAT source anchor, for handing
    ///     claims to the title derivation service.
    /// </summary>
    Task<int> GetCatalogSourceIdAsync(int datSourceId, CancellationToken cancellationToken = default);

    /// <summary>Finds the catalog source for an anchor that may have been deleted.</summary>
    Task<int?> FindCatalogSourceIdAsync(int datSourceId, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Stages a batch of new games stitched to their catalog-owned source entries. Entry
    ///     identity comes from ITitleDerivationService assignments; this method never creates
    ///     entries. The caller flushes before reading the ordered game identities or linking ROMs.
    /// </summary>
    Task<IStagedDatGameBatch> AddGamesBatchStagedAsync(IReadOnlyList<DatGameWithEntry> games, CancellationToken cancellationToken = default);
    /// <summary>Stages region junctions in the caller's transaction without flushing or deduplicating them.</summary>
    Task AddGameRegionsBatchStagedAsync(IReadOnlyList<(int GameId, int RegionId)> mappings, CancellationToken cancellationToken = default);
    /// <summary>Stages language junctions in the caller's transaction without flushing or deduplicating them.</summary>
    Task AddGameLanguagesBatchStagedAsync(IReadOnlyList<(int GameId, int LanguageId)> mappings, CancellationToken cancellationToken = default);

    Task UpdateCountsAsync(int datFileId, int gameCount, int romCount, int diskCount,
        CancellationToken cancellationToken = default);

    /// <summary>
    ///     Acquires the catalog-topology fence for a DAT mutation inside the caller-owned
    ///     transaction. DAT delete/activation, source status, lifecycle and subscription changes,
    ///     title merges, catalog rebuilds, and disc-set and layout decisions take the same fence,
    ///     so read-before-delete state derived after this call is serialized with those writers.
    ///     Ingest derivation and game moves do not take it. A pending replacement ingest takes
    ///     <see cref="TryAcquireSourceLockAsync" /> instead. The fence is released when the
    ///     transaction ends.
    /// </summary>
    Task AcquireMutationWriteLockAsync(int datFileId, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Tries the DAT source lock inside the caller-owned transaction and never waits. Checks,
    ///     lifecycle actions and status changes on the source try the same lock before the
    ///     fence, so none of them runs while it is held. Activation takes only the fence, so the
    ///     lock alone does not hold the active version: a replacement's baseline holds because
    ///     replacements run one at a time on the <c>upload</c> queue and activation rechecks it
    ///     under the fence. The lock is released when the transaction ends.
    /// </summary>
    Task<bool> TryAcquireSourceLockAsync(int datSourceId, CancellationToken cancellationToken = default);

    Task DeleteAsync(int id, CancellationToken cancellationToken = default);

    Task<DatRom?> FindRomBySha1Async(Sha1 sha1, CancellationToken cancellationToken = default);
    Task<IReadOnlyList<DatRom>> FindRomsBySha1Async(Sha1 sha1, CancellationToken cancellationToken = default);

    Task<PagedList<DatGame>> GetGamesByDatIdAsync(
        int datId,
        string? cursor,
        int limit = 50,
        BiosFilter biosFilter = BiosFilter.Exclude,
        int? libraryId = null,
        CancellationToken cancellationToken = default);

    Task<PagedList<DatRom>> GetRomsByGameIdAsync(
        int gameId,
        string? cursor,
        int limit = 50,
        CancellationToken cancellationToken = default);

    Task<PagedList<DatRom>> GetRomsByDatIdAsync(
        int datId,
        string? cursor,
        int limit = 50,
        CancellationToken cancellationToken = default);

    Task<DatGame?> GetGameByIdAsync(int id, CancellationToken cancellationToken = default);
    Task<int> LinkDatRomsToRomFileAsync(Sha1 sha1, int romFileId, CancellationToken cancellationToken = default);
    /// <summary>
    ///     Stages links for persisted, unlinked DAT ROMs with existing SHA-1 matches. Returns the
    ///     number newly staged; pending non-null links are retained. The caller owns flushing/commit.
    /// </summary>
    Task<int> LinkDatRomsToExistingRomFilesStagedAsync(
        IReadOnlyList<int> datGameIds,
        CancellationToken cancellationToken = default);

    Task<IReadOnlyList<DatGame>> GetAllGamesByDatIdAsync(int datId, BiosFilter biosFilter = BiosFilter.Exclude,
        CancellationToken cancellationToken = default);

    Task UpdateDatFilePlatformAsync(int datFileId, int platformId, CancellationToken cancellationToken = default);
    Task<int> BackfillIsBiosAsync(CancellationToken cancellationToken = default);
}

/// <summary>A DAT game paired with the catalog source entry it realizes.</summary>
public sealed record DatGameWithEntry(DatGame Game, int SourceEntryId);
