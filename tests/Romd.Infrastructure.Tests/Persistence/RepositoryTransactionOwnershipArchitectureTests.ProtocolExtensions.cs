using System.Collections.Immutable;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class RepositoryTransactionOwnershipArchitectureTests
{
    // Newly introduced protocol capabilities require exact ownership review. They are not
    // added to, or substituted for, the frozen repository and adapter debt baselines.
    private static readonly ImmutableArray<ReviewedTransactionBoundary> ReviewedProtocolExtensions =
    [
        Boundary(TransactionBoundaryKind.UnitOfWorkAdapter,
            "Consumer-owned security mutations delegate to the existing unit-of-work helper, preserving rollback and durable-result cleanup semantics without a Consumer-to-Admin application dependency.",
            Site("src/Romd.Persistence/Identity/ConsumerSecurityTransaction.cs", "ConsumerSecurityTransaction", "ExecuteAsync", "ExecuteInTransactionAsync")),
        Boundary(TransactionBoundaryKind.UnitOfWorkAdapter,
            "Play Later commands own settlement through the shared unit of work. The account and topology locks protect the staged membership change until commit.",
            Site("src/Romd.Persistence/PlayLaterTransaction.cs", "PlayLaterTransaction", "ExecuteAsync", "ExecuteInTransactionAsync")),
        Boundary(TransactionBoundaryKind.UnitOfWorkAdapter,
            "The shared authentication command owns session acceptance on both API hosts and delegates settlement to the same scoped unit of work before cookie or protocol issuance.",
            Site("src/Romd.Persistence/Identity/AccountSessionTransaction.cs", "AccountSessionTransaction", "ExecuteAsync", "ExecuteInTransactionAsync")),
        Boundary(TransactionBoundaryKind.BootstrapProtocol,
            "The worker seeder flushes the generated starter library ID inside its locked bootstrap transaction so the initial account, role and assignment commit together.",
            Site("src/Romd.Persistence/AdminSeeder.cs", "AdminSeeder", "SeedDefaultAdminAsync", "SaveChangesAsync")),
        Boundary(TransactionBoundaryKind.BootstrapProtocol,
            "The existing locked catalog bootstrap owner flushes staged icon file identities before recording reference assets and typed catalog foreign keys; the bridge never flushes or commits.",
            Site("src/Romd.Persistence/ReferenceData/RomdCatalogImporter.cs", "RomdCatalogImporter", "ImportAsync", "SaveChangesAsync")),
        Boundary(TransactionBoundaryKind.WorkerProtocol,
            "The worker locks one Smart collection through atomic membership and observation settlement. After rollback a fresh transaction fences retry metadata against the same revision so a failure cannot expose partial results or overwrite an intervening edit.",
            Site("src/Romd.Infrastructure/Libraries/SmartCollectionWorker.cs", "SmartCollectionWorker", "ProcessPendingAsync", "BeginTransactionAsync", 2)),
        Boundary(TransactionBoundaryKind.WorkerProtocol,
            "The worker's import source index commits each bounded batch in its own short read-committed transaction, independently of a user command. The entry row lock taken first must be held while the batch's member rows are replaced, so the call refuses a caller's transaction.",
            Site("src/Romd.Persistence/Repositories/ImportSourceIndex.cs", "ImportSourceIndex", "RecordAsync", "BeginTransactionAsync")),
        Boundary(TransactionBoundaryKind.WorkerProtocol,
            "Copy-mode skipping journals retained ROM outcomes while holding their row locks and the upload execution fence in one transaction. Deferred loose, archived, and compound CD outcomes use the same boundary after the DAT phase. All members of one archive publish together, and CD bindings remain protected until settlement.",
            Site("src/Romd.Infrastructure/Jobs/Executors/ImportSourceSkips.cs", "ImportSourceSkips", "TryRecordUnchangedOutcomesAsync", "BeginTransactionAsync"),
            Site("src/Romd.Infrastructure/Jobs/Executors/ImportSourceSkips.cs", "ImportSourceSkips", "RecordDeferredLooseOutcomesAsync", "BeginTransactionAsync"),
            Site("src/Romd.Infrastructure/Jobs/Executors/ImportSourceSkips.cs", "ImportSourceSkips", "RecordDeferredArchiveAsync", "BeginTransactionAsync"),
            Site("src/Romd.Infrastructure/Jobs/Executors/ImportSourceSkips.cs", "ImportSourceSkips", "RecordDeferredCdOutcomesAsync", "BeginTransactionAsync"))
    ];

    [Fact]
    public void ReviewedProtocolExtensions_HaveExactShapeAndDoNotReplaceMeasuredDebt()
    {
        var sites = ReviewedProtocolExtensions.SelectMany(boundary => boundary.Sites).ToArray();
        sites.Length.ShouldBe(11);
        sites.Sum(site => site.Count).ShouldBe(12);
        sites.Select(site => site.Key).Distinct().Count().ShouldBe(11);
        var measured = InitialDebt.Select(site => site.Key)
            .Concat(AdditionalTransactionBoundaries.SelectMany(boundary => boundary.Sites).Select(site => site.Key))
            .ToImmutableHashSet();
        sites.ShouldAllBe(site => !measured.Contains(site.Key));
        ReviewedProtocolExtensions.Select(boundary => boundary.Kind).ShouldBe([
            TransactionBoundaryKind.UnitOfWorkAdapter,
            TransactionBoundaryKind.UnitOfWorkAdapter,
            TransactionBoundaryKind.UnitOfWorkAdapter,
            TransactionBoundaryKind.BootstrapProtocol,
            TransactionBoundaryKind.BootstrapProtocol,
            TransactionBoundaryKind.WorkerProtocol,
            TransactionBoundaryKind.WorkerProtocol,
            TransactionBoundaryKind.WorkerProtocol
        ]);
        ReviewedProtocolExtensions.ShouldAllBe(boundary =>
            !string.IsNullOrWhiteSpace(boundary.Rationale) && !boundary.Sites.IsEmpty);
    }

    [Theory]
    [InlineData("await work.ExecuteInTransactionAsync(WriteAsync, logger, ct);")]
    [InlineData("await work.ExecuteInTransactionAsync<int>(WriteAsync, logger, ct);")]
    public void ObserveSource_DelegatedTransaction_RecordsTheCapability(string operation)
    {
        const string path = "src/Romd.Persistence/Feature/TransactionAdapter.cs";
        string source = $$"""
            public sealed class TransactionAdapter
            {
                public async Task ExecuteAsync() { {{operation}} }
            }
            """;

        var observed = GroupOccurrences(ObserveSource(source, path));

        AssertMatchesReviewedSites(observed.Values,
            [Site(path, "TransactionAdapter", "ExecuteAsync", "ExecuteInTransactionAsync")]);
    }
}
