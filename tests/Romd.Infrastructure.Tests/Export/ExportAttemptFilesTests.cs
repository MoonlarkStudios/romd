using Romd.Infrastructure.Export;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Export;

public sealed class ExportAttemptFilesTests
{
    private const string Job = "0123456789abcdef0123456789abcdef";
    private const string Attempt = "fedcba9876543210fedcba9876543210";

    [Theory]
    [InlineData(Job + "-" + Attempt + ".zip", true)]
    [InlineData("g123456789abcdef0123456789abcdef-" + Attempt + ".zip", false)]
    [InlineData(Job + "-gedcba9876543210fedcba9876543210.zip", false)]
    [InlineData(Job + "_" + Attempt + ".zip", false)]
    [InlineData(Job + "-" + Attempt + ".ZIP", false)]
    public void JobIdOf_NameOfAttemptLength_AcceptsOnlyTwoHexIdsJoinedByHyphenWithZipExtension(string name, bool isAttempt)
    {
        name.Length.ShouldBe(69);

        ExportAttemptFiles.JobIdOf(name).ShouldBe(isAttempt ? Guid.ParseExact(Job, "N") : null);
    }

    [Fact]
    public void NewPath_ForJob_IsRecognizedAsThatJobsAttemptUnderTheExportsDirectory()
    {
        var jobId = Guid.NewGuid();
        string exports = ExportAttemptFiles.DirectoryUnder(Path.Combine("data", "romd"));

        string path = ExportAttemptFiles.NewPath(exports, jobId);

        Path.GetDirectoryName(path).ShouldBe(Path.Combine("data", "romd", "exports"));
        ExportAttemptFiles.JobIdOf(Path.GetFileName(path)).ShouldBe(jobId);
    }
}
