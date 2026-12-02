using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Romd.PostgreSql.TestSupport;
using Romd.ScaleHarness;
using Romd.ScaleHarness.Scenarios;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed class MaterializationPublicationHarnessTests
{
    [Fact]
    public void Options_Materialization_UsesASeparateDatabase()
    {
        var publication = HarnessOptions.Parse(["--scale", "30k", "--scenario", "materialization",
            "--connection-string", "Host=localhost;Username=synthetic"]);
        var all = publication with { Scenario = "all" };

        publication.DatasetKind.ShouldBe("library-materialization-v1");
        publication.DatabaseName.ShouldBe("romd_scale_30k_publication");
        publication.ManifestPath.ShouldEndWith("romd_scale_30k_publication.manifest.json");
        publication.ManifestPath.ShouldNotBe(all.ManifestPath);
        all.UsesMaterializationDataset.ShouldBeFalse();
        all.DatabaseName.ShouldBe("romd_scale_30k");
    }

    [Fact]
    public Task Run_SmallPublication_RecordsTheMeasuredChangesAndDiscSetMembership() => WithDatasetAsync(async context =>
    {
        var report = await new MaterializationPublicationScenario().RunAsync(context);

        report.Cases.Select(sample => sample.Case).ShouldBe(
        [
            MaterializationPublicationScenario.FirstPublish,
            MaterializationPublicationScenario.Churn,
            MaterializationPublicationScenario.SteadyState(0),
            MaterializationPublicationScenario.SteadyState(50),
            MaterializationPublicationScenario.SteadyState(150)
        ]);
        foreach (var sample in report.Cases)
        {
            sample.SucceededIterations.ShouldBe(1, string.Join("\n", sample.Notes));
            sample.MaxParametersPerCommand.ShouldBeGreaterThan(0);
            var measurement = sample.Materialization.ShouldNotBeNull();
            measurement.FenceHoldMs.ShouldBeGreaterThan(0);
            measurement.StatementsUnderFence.ShouldBeGreaterThan(0);
            measurement.WalBytes.ShouldBeGreaterThan(0);
        }

        var first = report.Cases[0].Materialization!;
        first.Rows.ShouldBe(
        [
            new TableRowDelta("Libraries", 0, 1, 0),
            new TableRowDelta("MaterializedLibraryTitles", 300, 0, 0),
            new TableRowDelta("MaterializedLibraryReleases", 450, 0, 0),
            new TableRowDelta("MaterializedLibraryDiscSets", 0, 0, 0)
        ]);
        var churn = report.Cases[1].Materialization!;
        churn.Rows.ShouldBe(
        [
            new TableRowDelta("Libraries", 0, 1, 0),
            new TableRowDelta("MaterializedLibraryTitles", 0, 3, 0),
            new TableRowDelta("MaterializedLibraryReleases", 0, 3, 0),
            new TableRowDelta("MaterializedLibraryDiscSets", 0, 0, 0)
        ]);
        var steadyStates = report.Cases.Skip(2).Select(sample => sample.Materialization!).ToArray();
        first.StatementsUnderFence.ShouldBe(steadyStates[0].StatementsUnderFence);
        churn.StatementsUnderFence.ShouldBe(steadyStates[0].StatementsUnderFence);
        foreach (var steadyState in steadyStates)
        {
            steadyState.ChangedDiscSetRowIds.ShouldBe(0);
            steadyState.Rows.ShouldBe(
            [
                new TableRowDelta("Libraries", 0, 1, 0),
                new TableRowDelta("MaterializedLibraryTitles", 0, 0, 0),
                new TableRowDelta("MaterializedLibraryReleases", 0, 0, 0),
                new TableRowDelta("MaterializedLibraryDiscSets", 0, 0, 0)
            ]);
        }

        steadyStates[2].StatementsUnderFence.ShouldBe(steadyStates[1].StatementsUnderFence);
        steadyStates[1].StatementsUnderFence.ShouldBeGreaterThan(steadyStates[0].StatementsUnderFence);
        var plans = report.Cases[^1].QueryPlans;
        plans.Count.ShouldBe(3);
        plans.ShouldAllBe(plan => plan.Plan.Contains("Execution Time:"));
        plans.ShouldContain(plan => plan.Sql.Contains("ON CONFLICT (\"LibraryId\", \"TitleId\")"));
        plans.ShouldContain(plan => plan.Sql.Contains("ON CONFLICT (\"LibraryId\", \"DatGameId\")"));
        plans.ShouldContain(plan => plan.Sql.Contains("\"CatalogReleaseSources\""));
    });

    [Theory]
    [InlineData(false, "differs from the fixture projection")]
    [InlineData(true, "changed row ID across publication")]
    public Task Run_CorruptedTitleSnapshot_RejectsUnexpectedValuesOrRowIds(bool changeIdentity, string expectedError) =>
        WithDatasetAsync(async context =>
        {
            await using var connection = new NpgsqlConnection(context.ConnectionString);
            await connection.OpenAsync();
            string timing = changeIdentity ? "UPDATE" : "INSERT";
            string assignment = changeIdentity ? """
                NEW."Id" := OLD."Id" + 10000;
                """ : """
                NEW."Genre" := 'corrupted';
                """;
            await using var probe = new NpgsqlCommand($$"""
                CREATE FUNCTION romd.probe_corrupt_projection() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    {{assignment}}
                    RETURN NEW;
                END;
                $$;
                CREATE TRIGGER probe_corrupt_projection BEFORE {{timing}} ON romd."MaterializedLibraryTitles"
                FOR EACH ROW EXECUTE FUNCTION romd.probe_corrupt_projection()
                """, connection);
            await probe.ExecuteNonQueryAsync();
            var error = await Should.ThrowAsync<InvalidOperationException>(() => new MaterializationPublicationScenario().RunAsync(context));
            error.Message.ShouldContain(expectedError);
        });

    private static async Task WithDatasetAsync(Func<ScenarioContext, Task> verify)
    {
        await using var server = PostgreSqlTestDatabase.CreateEmpty();
        string dataDirectory = Path.Combine(Path.GetTempPath(), $"romd-publication-harness-{Guid.NewGuid():N}");
        var scale = new ScaleParameters($"pub{Guid.NewGuid():N}", 360, 300, 900);
        var options = new HarnessOptions(scale, "materialization", dataDirectory, server.ConnectionString, true);
        try
        {
            var manifest = await new DatasetGenerator(options).GenerateAsync();
            manifest.RowCounts["MaterializedLibraryTitles"].ShouldBe(0);
            manifest.RowCounts["MaterializedLibraryReleases"].ShouldBe(0);
            manifest.RowCounts["DiscSets"].ShouldBe(150);
            await using var provider = HarnessServices.Build(options.ScaleConnectionString);
            await verify(new(provider, provider.GetRequiredService<SqlCaptureInterceptor>(),
                new(scale), manifest, options.ScaleConnectionString));
        }
        finally
        {
            using var pool = new NpgsqlConnection(options.ScaleConnectionString);
            NpgsqlConnection.ClearPool(pool);
            await using var cleanup = new NpgsqlConnection(options.MaintenanceConnectionString);
            await cleanup.OpenAsync();
            await using var drop = new NpgsqlCommand($"DROP DATABASE IF EXISTS \"{options.DatabaseName}\" WITH (FORCE)", cleanup);
            await drop.ExecuteNonQueryAsync();
            if (Directory.Exists(dataDirectory))
                Directory.Delete(dataDirectory, recursive: true);
        }
    }
}
