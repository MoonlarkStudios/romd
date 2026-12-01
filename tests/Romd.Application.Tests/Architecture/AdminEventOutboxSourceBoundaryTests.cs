using System.Text.RegularExpressions;
using Shouldly;
using Xunit;
using static Romd.Application.Tests.Architecture.RepositoryPaths;

namespace Romd.Application.Tests.Architecture;

/// <summary>
///     Source-scan guardrails for durable outbox events. Detached notifications are retired from
///     the migrated files, and Hosting has no remaining application-outbox references. The
///     reflection guardrails over Hosting types live in <c>AdminEventOutboxBoundaryTests</c> in the
///     hosting integration project.
/// </summary>
public sealed class AdminEventOutboxSourceBoundaryTests
{
    private static readonly Regex DetachedNotificationPattern = new(
        @"(?:\bTask\s*\.\s*Run\s*\(|_\s*=\s*[^;\r\n]*\b[A-Za-z_]\w*Async\s*\()",
        RegexOptions.CultureInvariant);

    private static readonly Regex AdminEventOutboxReferencePattern = new(
        @"\bIAdminEventOutbox\b",
        RegexOptions.CultureInvariant);

    private static readonly Regex InfrastructureOutboxReferencePattern = new(
        @"\bIAdminRealtimeOutbox\b",
        RegexOptions.CultureInvariant);

    private static readonly Regex RetiredNotifierReferencePattern = new(
        @"\b(?:IStatsNotifier|IJobNotifier)\b",
        RegexOptions.CultureInvariant);

    private static readonly IReadOnlyDictionary<string, string> AllowedDetachedNotificationSites =
        new Dictionary<string, string>(StringComparer.Ordinal);

    private static readonly IReadOnlyList<string> RetiredNotificationFiles =
    [
        "src/Romd.Admin.Application/Source/Dat/Commands/DeleteDat/DeleteDat.cs",
        "src/Romd.Admin.Application/Source/Rom/Commands/BatchDelete/BatchDelete.cs",
        "src/Romd.Admin.Application/Source/Rom/Commands/PurgeUnidentified/PurgeUnidentified.cs",
        "src/Romd.Admin.Application/Source/Rom/Commands/DeleteRom/DeleteRom.cs",
        "src/Romd.Admin.Application/Titles/Commands/UploadTitleMedia/UploadTitleMedia.cs",
        "src/Romd.Admin.Application/Titles/Commands/DeleteTitleMedia/DeleteTitleMedia.cs",
        "src/Romd.Infrastructure/Jobs/Executors/ReplaceDatJobExecutor.cs",
        "src/Romd.Infrastructure/Jobs/Executors/UploadJobExecutor.cs",
        "src/Romd.Admin.Application/Source/Rom/Commands/IngestRom/IngestRom.cs"
    ];

    private static readonly IReadOnlyDictionary<string, string> AllowedHostingEnqueuePortReferences =
        new Dictionary<string, string>(StringComparer.Ordinal);

    [Fact]
    public void DetachedNotificationSites_HaveNoRemainingAllowlistOrOccurrences()
    {
        AllowedDetachedNotificationSites.Count.ShouldBe(0);

        var occurrences = GetSourceFiles("src/Romd.Admin.Application", "src/Romd.Infrastructure")
            .Select(file => new
            {
                Path = ToRepositoryRelativePath(file),
                Count = DetachedNotificationPattern.Matches(File.ReadAllText(file)).Count
            })
            .Where(site => site.Count > 0)
            .ToList();
        occurrences.Sum(site => site.Count).ShouldBe(0);

        var detected = occurrences
            .Select(site => site.Path)
            .Order(StringComparer.Ordinal)
            .ToList();
        var expected = AllowedDetachedNotificationSites.Keys
            .Order(StringComparer.Ordinal)
            .ToList();

        detected.ShouldBe(expected);
    }

    [Fact]
    public void RetiredNotificationFiles_DoNotReferenceNotifierPorts()
    {
        RetiredNotificationFiles.Count.ShouldBe(9);
        RetiredNotificationFiles.Distinct(StringComparer.Ordinal).Count().ShouldBe(9);

        var references = RetiredNotificationFiles
            .Select(path => new
            {
                Path = path,
                Contents = File.ReadAllText(Path.Combine(FindRepositoryRoot(), path))
            })
            .Where(file => RetiredNotifierReferencePattern.IsMatch(file.Contents))
            .Select(file => file.Path)
            .ToList();

        references.ShouldBeEmpty();
    }

    [Fact]
    public void HostingApplicationOutboxReferences_HaveNoRemainingAllowlistOrOccurrences()
    {
        AllowedHostingEnqueuePortReferences.Count.ShouldBe(0);

        var hostingFiles = GetSourceFiles("src/Romd.Hosting");
        var detectedEnqueueReferences = hostingFiles
            .Where(file => AdminEventOutboxReferencePattern.IsMatch(File.ReadAllText(file)))
            .Select(ToRepositoryRelativePath)
            .Order(StringComparer.Ordinal)
            .ToList();
        var expected = AllowedHostingEnqueuePortReferences.Keys
            .Order(StringComparer.Ordinal)
            .ToList();

        detectedEnqueueReferences.ShouldBe(expected);

        var infrastructureOutboxReferences = hostingFiles
            .Where(file => InfrastructureOutboxReferencePattern.IsMatch(File.ReadAllText(file)))
            .Select(ToRepositoryRelativePath)
            .Order(StringComparer.Ordinal)
            .ToList();
        infrastructureOutboxReferences.ShouldBeEmpty();
    }

    [Fact]
    public void ApplicationUnitOfWork_DoesNotExposeEfTrackerReset()
    {
        var references = GetSourceFiles("src")
            .Where(file => File.ReadAllText(file).Contains("ResetAfterRollback", StringComparison.Ordinal))
            .Select(ToRepositoryRelativePath)
            .ToList();

        references.ShouldBeEmpty();
    }

    [Fact]
    public void UploadExecutor_DelegatesEventOwnershipToAtomicIngestHandlers()
    {
        string executor = ReadSource("src/Romd.Infrastructure/Jobs/Executors/UploadJobExecutor.cs");
        string datProcessor = ReadSource("src/Romd.Infrastructure/Jobs/Processors/DatProcessor.cs");
        string romProcessor = ReadSource("src/Romd.Infrastructure/Jobs/Processors/RomProcessor.cs");
        string ingestDat = ReadSource(
            "src/Romd.Admin.Application/Source/Dat/Commands/IngestDat/IngestDat.cs");
        string ingestRom = ReadSource(
            "src/Romd.Admin.Application/Source/Rom/Commands/IngestRom/IngestRom.cs");

        executor.ShouldContain("_datProcessor.ProcessAsync(");
        executor.ShouldContain("_romProcessor.ProcessAsync(");
        AssertExecutorDoesNotOwnNotificationsOrCommits(executor);

        datProcessor.ShouldContain(
            "ICommandHandler<IngestDatCommand, DatIngestResult>");
        romProcessor.ShouldContain(
            "ICommandHandler<IngestRomCommand, RomIngestResult>");
        AssertChildHandlerOwnsAtomicEventCommit(ingestDat, includesUploadOutcome: true);
        AssertChildHandlerOwnsAtomicEventCommit(ingestRom, includesUploadOutcome: true, usesRepresentationPublisher: true);
    }

    [Fact]
    public void ReplaceDatExecutor_DelegatesEventOwnershipToAtomicIngestAndActivateHandlers()
    {
        string executor = ReadSource("src/Romd.Infrastructure/Jobs/Executors/ReplaceDatJobExecutor.cs");
        string ingestDat = ReadSource(
            "src/Romd.Admin.Application/Source/Dat/Commands/IngestDat/IngestDat.cs");
        string activateDatVersion = ReadSource(
            "src/Romd.Admin.Application/Source/Dat/Commands/ActivateDatVersion/ActivateDatVersion.cs");

        executor.ShouldContain(
            "ICommandHandler<IngestDatCommand, DatIngestResult>");
        executor.ShouldContain(
            "ICommandHandler<ActivateDatVersionCommand, DatActivationResult>");
        AssertExecutorDoesNotOwnNotificationsOrCommits(executor);
        AssertChildHandlerOwnsAtomicEventCommit(ingestDat, includesUploadOutcome: true);
        AssertChildHandlerOwnsAtomicEventCommit(activateDatVersion);
    }

    private static void AssertExecutorDoesNotOwnNotificationsOrCommits(string contents)
    {
        RetiredNotifierReferencePattern.IsMatch(contents).ShouldBeFalse();
        contents.ShouldNotContain("IAdminEventOutbox");
        contents.ShouldNotContain("IUnitOfWork");
        contents.ShouldNotContain("EnqueueAsync(");
        contents.ShouldNotContain("SaveChangesAsync(");
        contents.ShouldNotContain("CommitAsync(");
    }

    private static void AssertChildHandlerOwnsAtomicEventCommit(string contents, bool includesUploadOutcome = false, bool usesRepresentationPublisher = false)
    {
        contents.ShouldMatch(@"_outbox\.Enqueue(Coalesced)?Async\(");
        if (!includesUploadOutcome)
        {
            contents.ShouldContain("transaction.CommitAsync(");
            return;
        }

        // ROM publication owns the transaction in its shared Application publisher; DAT
        // ingestion owns it in the handler. Both keep events and outcomes in that unit of work.
        // Real rollback/commit behavior is exercised by the PostgreSQL atomicity tests.
        if (usesRepresentationPublisher)
        {
            contents.ShouldContain("_publisher.PublishAsync(");
            contents.ShouldNotContain("BeginTransactionAsync(");
            contents = ReadSource("src/Romd.Admin.Application/Source/Rom/RomRepresentationPublisher.cs");
            contents.ShouldContain("_work.BeginTransactionAsync(");
            contents.ShouldContain("UploadOutcomeCommit.CommitAsync(_work, transaction, _outcomes,");
        }
        else
            contents.ShouldContain("UploadOutcomeCommit.CommitAsync(_unitOfWork, transaction, _jobItems,");
        string commit = ReadSource("src/Romd.Admin.Application/Ingestion/Jobs/UploadItemContext.cs");
        commit.ShouldContain("repository.AddStagedAsync(");
        commit.ShouldContain("unitOfWork.FlushAsync(");
        commit.ShouldContain("transaction.CommitAsync(");
        commit.ShouldNotContain("BeginTransactionAsync(");
    }

    private static IReadOnlyList<string> GetSourceFiles(params string[] relativeRoots) =>
        relativeRoots
            .SelectMany(relativeRoot => Directory.GetFiles(
                Path.Combine(FindRepositoryRoot(), relativeRoot),
                "*.cs",
                SearchOption.AllDirectories))
            .Where(path => !ToRepositoryRelativePath(path).Contains("/bin/", StringComparison.Ordinal)
                           && !ToRepositoryRelativePath(path).Contains("/obj/", StringComparison.Ordinal))
            .Order(StringComparer.Ordinal)
            .ToList();

    private static string ReadSource(string relativePath) =>
        File.ReadAllText(Path.Combine(FindRepositoryRoot(), relativePath));
}
