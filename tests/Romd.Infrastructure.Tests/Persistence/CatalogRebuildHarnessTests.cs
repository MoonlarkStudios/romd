using System.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Romd.PostgreSql.TestSupport;
using Romd.ScaleHarness;
using Romd.ScaleHarness.Scenarios;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed class CatalogRebuildHarnessTests
{
    [Fact]
    public void Options_CatalogRebuild_UsesItsOwnFixtureOutsideTheDefaultScenarios()
    {
        var rebuild = HarnessOptions.Parse(["--scale", "30k", "--scenario", "catalog-rebuild",
            "--connection-string", "Host=localhost;Username=synthetic"]);
        var preview = rebuild with { Scenario = "library-preview" };
        var all = rebuild with { Scenario = "all" };

        rebuild.UsesCatalogRebuildDataset.ShouldBeTrue();
        rebuild.DatasetKind.ShouldBe("catalog-rebuild-v1");
        rebuild.DatabaseName.ShouldBe("romd_scale_30k_rebuild");
        rebuild.ManifestPath.ShouldEndWith("romd_scale_30k_rebuild.manifest.json");
        rebuild.ManifestPath.ShouldNotBe(preview.ManifestPath);
        rebuild.DatabaseName.ShouldNotBe(preview.DatabaseName);
        all.UsesCatalogRebuildDataset.ShouldBeFalse();
        all.DatabaseName.ShouldBe("romd_scale_30k");
    }

    [Theory]
    [InlineData("SELECT pg_advisory_xact_lock(hashtext(@p0))", RebuildTimeline.Fence)]
    [InlineData("UPDATE romd.\"Platforms\" AS p SET \"CatalogRebuildState\" = @p", RebuildTimeline.PlatformState)]
    [InlineData("SELECT c.\"Id\" FROM romd.\"CatalogReleases\" AS c WHERE c.\"PlatformId\" = @p", RebuildTimeline.ReleaseUpsert)]
    [InlineData("DELETE FROM romd.\"CatalogReleaseFiles\" AS c WHERE EXISTS (SELECT 1 FROM romd.\"CatalogReleases\" AS r)", "child-delete")]
    [InlineData("INSERT INTO romd.\"CatalogReleaseSources\" (\"CatalogReleaseId\") VALUES (@p0);\nINSERT INTO romd.\"CatalogReleaseFiles\" (\"Name\") VALUES (@p1);\n", "child-insert")]
    [InlineData("SELECT f.\"Id\" FROM romd.\"CatalogReleaseFileSources\" AS f", "child-select")]
    [InlineData("WITH changes AS (SELECT * FROM unnest(@p0)) INSERT INTO romd.\"CatalogReleaseFiles\" SELECT * FROM changes", "child-diff")]
    [InlineData("UPDATE romd.\"TrackedTitles\" AS t SET \"PinnedCatalogReleaseId\" = NULL", "title-state")]
    [InlineData("SELECT d.\"Id\" FROM romd.\"DiscSets\" AS d", "other")]
    [InlineData("SELECT 1", "other")]
    public void Classify_RebuildCommand_NamesItsPhaseByVerbAndFirstTable(string sql, string phase) =>
        RebuildTimeline.Classify(sql).ShouldBe(phase);

    [Theory]
    [InlineData("INSERT INTO t (a) VALUES (@p0);\nINSERT INTO t (a) VALUES (@p1);\n", 2)]
    [InlineData("DELETE FROM t WHERE id = ANY(@ids);\nUPDATE t SET a = 1;\nINSERT INTO t (a) VALUES (2)", 3)]
    [InlineData("DELETE FROM t WHERE id = ANY(@ids); UPDATE t SET a = 1; INSERT INTO t (a) VALUES (2);", 3)]
    [InlineData("UPDATE romd.\"Platforms\" SET \"Name\" = 'a;b' WHERE \"Id\" = $1", 1)]
    [InlineData("SELECT 1; -- trailing; note\n/* closing; remark */", 1)]
    [InlineData("DO $body$ BEGIN PERFORM 1; PERFORM 2; END $body$; SELECT \"a;b\" FROM t", 2)]
    [InlineData("  \n", 0)]
    public void CountStatements_BatchesAndRawCommands_CountsEachTopLevelStatement(string sql, int statements)
    {
        ScenarioRunner.CountStatements(sql).ShouldBe(statements);
        ScenarioRunner.Statements(sql).Count().ShouldBe(statements);
    }

    [Fact]
    public void Statements_OneLineRawCommand_YieldsEachStatementWithoutItsTerminator() =>
        ScenarioRunner.Statements("DELETE FROM t WHERE id = ANY(@ids); UPDATE t SET a = ';'; INSERT INTO t (a) VALUES (2);")
            .ShouldBe(["DELETE FROM t WHERE id = ANY(@ids)", "UPDATE t SET a = ';'", "INSERT INTO t (a) VALUES (2)"]);

    [Fact]
    public async Task CommandHooks_SyncAsyncScalarAndFailed_EachRecordOneCommandWithItsStatements()
    {
        var timeline = new RebuildTimeline();
        using var command = new NpgsqlCommand(
            "DELETE FROM romd.\"CatalogReleaseFiles\" WHERE \"Id\" = ANY(@ids); UPDATE romd.\"CatalogReleaseFiles\" SET \"Name\" = @n; " +
            "INSERT INTO romd.\"CatalogReleaseFiles\" (\"Name\") VALUES (@n)");

        timeline.Begin();
        timeline.ReaderExecuting(command, null!, default);
        timeline.DataReaderDisposing(command, null!, default);
        await timeline.ReaderExecutingAsync(command, null!, default);
        timeline.DataReaderDisposing(command, null!, default);
        timeline.NonQueryExecuting(command, null!, default);
        timeline.NonQueryExecuted(command, null!, 3);
        await timeline.NonQueryExecutingAsync(command, null!, default);
        await timeline.NonQueryExecutedAsync(command, null!, 3);
        timeline.ScalarExecuting(command, null!, default);
        timeline.ScalarExecuted(command, null!, null);
        await timeline.ScalarExecutingAsync(command, null!, default);
        await timeline.ScalarExecutedAsync(command, null!, null);
        timeline.NonQueryExecuting(command, null!, default);
        timeline.CommandFailed(command, null!);
        await timeline.NonQueryExecutingAsync(command, null!, default);
        await timeline.CommandFailedAsync(command, null!);
        var events = timeline.End();

        events.Count.ShouldBe(8);
        events.ShouldAllBe(e => e.Kind == RebuildEventKind.Command && e.Phase == "child-delete" && e.Statements == 3);
    }

    [Fact]
    public void Summarize_RebuildEvents_SplitsTheHoldIntoPhasesThatSumToIt()
    {
        RebuildEvent[] events =
        [
            Command(RebuildTimeline.Fence, 0, 40),
            Command(RebuildTimeline.PlatformState, 41, 43),
            new(RebuildEventKind.Port, RebuildTimeline.SourceRead, Ms(44), Ms(100)),
            Command("other", 45, 99, statements: 1),
            Command("child-delete", 160, 170),
            Command(RebuildTimeline.ReleaseUpsert, 175, 200, statements: 30),
            Command("child-insert", 230, 300, statements: 1000),
            new(RebuildEventKind.Port, RebuildTimeline.DiscProposals, Ms(301), Ms(310)),
            Command("other", 302, 309),
            Command("title-state", 312, 330),
            Command(RebuildTimeline.PlatformState, 331, 333),
            new(RebuildEventKind.Commit, RebuildTimeline.Commit, Ms(334), Ms(340))
        ];

        var summary = RebuildTimeline.Summarize(events);

        summary.FenceWaitMs.ShouldBe(40);
        summary.FenceHoldMs.ShouldBe(300);
        summary.Commands.ShouldBe(9);
        summary.Statements.ShouldBe(1037);
        summary.Phases.Sum(phase => phase.Ms).ShouldBe(summary.FenceHoldMs, 0.001);
        summary.Phases.Select(phase => (phase.Name, phase.Ms, phase.Commands)).ShouldBe(
        [
            (RebuildTimeline.PlatformState, 6, 2),
            (RebuildTimeline.SourceRead, 57, 1),
            // The gap after the source read is the desired-set computation, not the delete that follows it.
            (RebuildTimeline.DesiredCompute, 60, 0),
            ("child-delete", 10, 1),
            (RebuildTimeline.ReleaseUpsert, 30, 1),
            ("child-insert", 100, 1),
            (RebuildTimeline.DiscProposals, 10, 1),
            // After the disc proposals the service only refreshes payload assertions before it marks the platform Clean.
            (RebuildTimeline.PayloadRefresh, 20, 1),
            (RebuildTimeline.Commit, 7, 0)
        ]);
    }

    [Fact]
    public void Summarize_WithoutACommit_Rejects() =>
        Should.Throw<InvalidOperationException>(() => RebuildTimeline.Summarize([Command(RebuildTimeline.Fence, 0, 1)]));

    [Fact]
    public async Task Run_SmallDiscPlatform_RecordsRowChurnFenceHoldAndUnboundCdRepresentations()
    {
        await using var server = PostgreSqlTestDatabase.CreateEmpty();
        var dataDirectory = Path.Combine(Path.GetTempPath(), $"romd-rebuild-harness-{Guid.NewGuid():N}");
        var scale = new ScaleParameters($"rebuild{Guid.NewGuid():N}", 360, 300, 900);
        var options = new HarnessOptions(scale, "catalog-rebuild", dataDirectory, server.ConnectionString, true);
        try
        {
            var manifest = await new DatasetGenerator(options).GenerateCatalogRebuildAsync();
            await using var provider = HarnessServices.Build(options.ScaleConnectionString);
            var context = new ScenarioContext(provider, provider.GetRequiredService<SqlCaptureInterceptor>(),
                new(scale), manifest, options.ScaleConnectionString);

            var result = await new CatalogRebuildScenario().RunAsync(context);

            result.Cases.Select(sample => sample.Case).ShouldBe(
                [CatalogRebuildScenario.FirstBuild, CatalogRebuildScenario.UnchangedRebuild, CatalogRebuildScenario.OneTitleMerge]);
            foreach (var sample in result.Cases)
            {
                sample.SucceededIterations.ShouldBe(1, string.Join("\n", sample.Notes));
                var rebuild = sample.CatalogRebuild.ShouldNotBeNull();
                rebuild.FenceHoldMs.ShouldBeGreaterThan(0);
                rebuild.Phases.Sum(phase => phase.Ms).ShouldBe(rebuild.FenceHoldMs, 0.05);
                rebuild.Phases.Select(phase => phase.Name).ShouldContain(RebuildTimeline.SourceRead);
                rebuild.Phases.Select(phase => phase.Name).ShouldContain(RebuildTimeline.PayloadRefresh);
                rebuild.Statements.ShouldBeGreaterThanOrEqualTo(sample.CommandCount);
                rebuild.WalBytes.ShouldBeGreaterThan(0);
                rebuild.SharedFenceProbe.Attempts.ShouldBeGreaterThan(0);
                rebuild.CdRepresentations.ShouldBe(3);
                sample.Rows.ShouldBe(rebuild.Rows.Sum(row => row.Inserted + row.Updated + row.Deleted));
            }

            // 297 releases have a CUE and two BINs; the three with a CD layout have a CUE and one BIN.
            var first = result.Cases[0].CatalogRebuild!;
            first.Rows.Select(row => (row.Table, row.Inserted, row.Updated, row.Deleted)).ShouldBe(
            [
                ("CatalogReleases", 300, 0, 0),
                ("CatalogReleaseFiles", 897, 0, 0),
                ("CatalogReleaseFileSources", 897, 0, 0),
                ("CatalogReleaseSources", 300, 0, 0),
                ("CatalogReleaseRegions", 300, 0, 0),
                ("CatalogReleaseLanguages", 300, 0, 0),
                ("CatalogCdLayoutBindings", 0, 0, 0)
            ]);
            first.UnboundCdRepresentationsBefore.ShouldBe(3);
            first.UnboundCdRepresentations.ShouldBe(3);
            first.CdRepresentationsWithoutCurrentBinding.ShouldBe(3);

            // The merge already moves the release and its live title link. The rebuild only updates the
            // derived title on that release's provenance row.
            foreach (var (sample, sourceUpdates) in new[] { (result.Cases[1], 0), (result.Cases[2], 1) })
            {
                var delta = sample.CatalogRebuild!;
                delta.Rows.Select(row => (row.Table, row.Inserted, row.Updated, row.Deleted)).ShouldBe(
                [
                    ("CatalogReleases", 0, 0, 0),
                    ("CatalogReleaseFiles", 0, 0, 0),
                    ("CatalogReleaseFileSources", 0, 0, 0),
                    ("CatalogReleaseSources", 0, sourceUpdates, 0),
                    ("CatalogReleaseRegions", 0, 0, 0),
                    ("CatalogReleaseLanguages", 0, 0, 0),
                    ("CatalogCdLayoutBindings", 0, 0, 0)
                ]);
                delta.UnboundCdRepresentationsBefore.ShouldBe(0);
                delta.UnboundCdRepresentations.ShouldBe(0);
                delta.CdRepresentationsWithoutCurrentBindingBefore.ShouldBe(0);
                delta.CdRepresentationsWithoutCurrentBinding.ShouldBe(0);
            }
        }
        finally
        {
            NpgsqlConnection.ClearPool(new NpgsqlConnection(options.ScaleConnectionString));
            await using var cleanup = new NpgsqlConnection(options.MaintenanceConnectionString);
            await cleanup.OpenAsync();
            await using var drop = new NpgsqlCommand($"DROP DATABASE IF EXISTS \"{options.DatabaseName}\" WITH (FORCE)", cleanup);
            await drop.ExecuteNonQueryAsync();
            if (Directory.Exists(dataDirectory))
                Directory.Delete(dataDirectory, recursive: true);
        }
    }

    private static RebuildEvent Command(string phase, int startMs, int endMs, int statements = 1) =>
        new(RebuildEventKind.Command, phase, Ms(startMs), Ms(endMs), statements);

    private static long Ms(int milliseconds) => milliseconds * Stopwatch.Frequency / 1000;
}
