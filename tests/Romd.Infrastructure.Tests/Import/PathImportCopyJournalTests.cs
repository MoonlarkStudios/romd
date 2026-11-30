using Romd.Infrastructure.Import;
using Romd.Infrastructure.Jobs;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Import;

/// <summary>The record of completed workspace copies a redelivered path import resumes from.</summary>
public sealed class PathImportCopyJournalTests : IDisposable
{
    private static readonly SourceFileIdentity Recorded = new(4, DateTime.UnixEpoch, 1, 2, 3);
    private readonly string workspace = Directory.CreateTempSubdirectory("romd-copy-journal-").FullName;

    [Theory]
    [InlineData(null, true)]
    [InlineData("device", false)]
    [InlineData("inode", false)]
    [InlineData("change time", false)]
    [InlineData("changed", false)]
    public void StillMatches_RequiresEveryIdentityFieldToBeKnownAndEqual(string? difference, bool expected)
    {
        var current = difference switch
        {
            "device" => Recorded with { Device = null },
            "inode" => Recorded with { Inode = null },
            "change time" => Recorded with { ChangeTimeNanoseconds = null },
            "changed" => Recorded with { ChangeTimeNanoseconds = 4 },
            _ => Recorded
        };

        PathImportCopyJournal.StillMatches(Recorded, current).ShouldBe(expected);
        // Metadata a platform does not report is missing on both sides, which is still not a match.
        PathImportCopyJournal.StillMatches(current, current).ShouldBe(difference is null or "changed");
    }

    [Fact]
    public async Task ReadAsync_InterruptedOrUnreadableLines_AreIgnoredAndTheLastRecordWins()
    {
        using (var journal = await PathImportCopyJournal.StartAsync(workspace, [Copy("a.zip", 1)], default))
        {
            await journal.RecordAsync(Copy("b.zip", 1), default);
            await journal.RecordAsync(Copy("a.zip", 2), default);
        }
        await File.AppendAllTextAsync(PathImportCopyJournal.PathFor(workspace), "{ not json }\n{\"WorkspaceRelativePath\":\"c.zip\"");

        var records = await PathImportCopyJournal.ReadAsync(workspace, default);

        records.Keys.ShouldBe(["a.zip", "b.zip"], ignoreOrder: true);
        records["a.zip"].Identity.Inode.ShouldBe(2UL);
    }

    [Fact]
    public async Task StartAsync_PublishesOnlyTheKeptRecords()
    {
        using (var journal = await PathImportCopyJournal.StartAsync(workspace, [Copy("a.zip", 1)], default))
            await journal.RecordAsync(Copy("b.zip", 1), default);

        using (var resumed = await PathImportCopyJournal.StartAsync(workspace, [Copy("b.zip", 1)], default))
        {
            resumed.Find("a.zip").ShouldBeNull();
            resumed.Find("b.zip").ShouldBe(Copy("b.zip", 1));
        }

        (await PathImportCopyJournal.ReadAsync(workspace, default)).Keys.ShouldBe(["b.zip"]);
        File.Exists(PathImportCopyJournal.PathFor(workspace) + ".pending").ShouldBeFalse();
    }

    [Fact]
    public async Task WorkspaceDisposal_RemovesTheJournalAndPartialCopies()
    {
        using (await PathImportCopyJournal.StartAsync(workspace, [Copy("a.zip", 1)], default))
        {
        }
        string partials = Directory.CreateDirectory(PathImportCopyJournal.PartialCopiesFor(workspace)).FullName;
        await File.WriteAllBytesAsync(Path.Combine(partials, "copy"), [1]);

        await new JobWorkspace(workspace).DisposeAsync();

        Directory.Exists(partials).ShouldBeFalse();
        File.Exists(PathImportCopyJournal.PathFor(workspace)).ShouldBeFalse();
    }

    private static PathImportCopyJournal.CompletedCopy Copy(string path, ulong inode) =>
        new(path, "originals/" + path, Recorded with { Inode = inode }, Recorded with { Inode = inode + 100 });

    public void Dispose()
    {
        PathImportCopyJournal.Delete(workspace);
        if (Directory.Exists(workspace))
            Directory.Delete(workspace, recursive: true);
    }
}
