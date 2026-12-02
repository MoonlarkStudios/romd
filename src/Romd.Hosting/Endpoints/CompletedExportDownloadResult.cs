using Microsoft.Net.Http.Headers;

namespace Romd.Host.Endpoints;

internal sealed class CompletedExportDownloadResult(
    FileStream archive, string filename, DateTimeOffset lastModified, EntityTagHeaderValue entityTag) : IResult
{
    public async Task ExecuteAsync(HttpContext context)
    {
        if (Preconditions.ValidateOptionalIfMatch(context) is { } invalidMatch)
        {
            await archive.DisposeAsync();
            await invalidMatch.ExecuteAsync(context);
            return;
        }

        var condition = context.Request.GetTypedHeaders().IfRange;
        // ASP.NET treats a later date as valid. Range dates must match the emitted HTTP date exactly.
        bool allowRange = !context.Request.Headers.ContainsKey(HeaderNames.IfRange) ||
            condition?.EntityTag is not null || condition?.LastModified?.ToUnixTimeSeconds() == lastModified.ToUnixTimeSeconds();
        context.Response.Headers.AcceptRanges = "bytes";
        await Results.File(archive, "application/zip", filename, lastModified: lastModified,
            entityTag: entityTag, enableRangeProcessing: allowRange).ExecuteAsync(context);

        var problem = context.Response.StatusCode switch
        {
            StatusCodes.Status412PreconditionFailed => ProblemResults.Problem(StatusCodes.Status412PreconditionFailed,
                "Export.DownloadPreconditionFailed", "The completed export does not match the requested validator."),
            StatusCodes.Status416RangeNotSatisfiable => ProblemResults.Problem(StatusCodes.Status416RangeNotSatisfiable,
                "Export.DownloadRangeNotSatisfiable", "The requested range does not overlap the completed export."),
            _ => null
        };
        if (problem is not null)
        {
            // File results end these responses before writing a body. Retain the 416 Content-Range.
            context.Response.ContentLength = null;
            context.Response.Headers.Remove(HeaderNames.ContentDisposition);
            await problem.ExecuteAsync(context);
        }
    }
}
