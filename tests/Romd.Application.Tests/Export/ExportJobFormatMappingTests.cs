using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Application.Common.Systems;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Rom;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.Export;

public sealed class ExportJobFormatMappingTests
{
    [Theory]
    [InlineData(RomDeliveryFormat.Original, "original")]
    [InlineData(RomDeliveryFormat.Rvz, "rvz")]
    [InlineData(RomDeliveryFormat.Chd, "chd")]
    public void ToContract_ExportFormat_UsesStableLowercaseId(RomDeliveryFormat format, string wire)
    {
        var job = ExportJob.CreateAllCatalog(createdAt: DateTimeOffset.UtcNow, format: format);
        job.ToContract(new SystemKeys(new Dictionary<int, string>()), DateTimeOffset.UnixEpoch).Format.ShouldBe(wire);
    }

    [Fact]
    public void ToContract_CompletedArchive_StopsAdvertisingDownloadAtCutoff()
    {
        var completedAt = DateTimeOffset.UnixEpoch.AddHours(1);
        var job = ExportJob.CreateAllCatalog(createdAt: completedAt.AddMinutes(-10));
        job.Start("export-test", startedAt: completedAt.AddMinutes(-5));
        job.BeginPackaging();
        job.BeginStoring();
        job.SetExportPath(Path.GetFullPath("completed.zip"));
        job.Complete(completedAt: completedAt);
        var keys = new SystemKeys(new Dictionary<int, string>());
        var cutoff = completedAt.AddHours(24);

        job.ToContract(keys, cutoff.AddTicks(-1)).HasDownload.ShouldBeTrue();
        job.ToContract(keys, cutoff).HasDownload.ShouldBeFalse();
        job.ToContract(keys, cutoff.AddTicks(1)).HasDownload.ShouldBeFalse();
    }
}
