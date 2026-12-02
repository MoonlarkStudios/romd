using Microsoft.AspNetCore.Http.Headers;
using Microsoft.Net.Http.Headers;

namespace Romd.Host.Endpoints;

internal sealed class CompletedExportDownloadResult(
    FileStream archive, string filename, DateTimeOffset lastModified, DateTimeOffset completedAt,
    EntityTagHeaderValue entityTag, TimeProvider clock) : IResult
{
    public async Task ExecuteAsync(HttpContext context)
    {
        if (Preconditions.ValidateOptionalIfMatch(context) is { } invalidMatch)
        {
            await archive.DisposeAsync();
            await invalidMatch.ExecuteAsync(context);
            return;
        }

        var now = clock.GetUtcNow();
        // An immutable archive cannot have changed after completion. Keep the same validator as a skewed clock catches up.
        var safeModified = lastModified <= completedAt ? lastModified : completedAt;
        if (safeModified > now)
            safeModified = now;
        var modified = DateTimeOffset.FromUnixTimeSeconds(safeModified.ToUnixTimeSeconds());
        var requestHeaders = context.Request.GetTypedHeaders();
        var responseHeaders = context.Response.GetTypedHeaders();
        responseHeaders.LastModified = modified;
        responseHeaders.ETag = entityTag;
        context.Response.Headers.AcceptRanges = "bytes";

        if (EvaluatePreconditions(context.Request.Headers, requestHeaders, modified, now) is { } precondition)
        {
            await archive.DisposeAsync();
            await precondition.ExecuteAsync(context);
            return;
        }

        var ifRange = requestHeaders.IfRange;
        bool byteRange = string.Equals(requestHeaders.Range?.Unit.Value, "bytes", StringComparison.OrdinalIgnoreCase);
        bool allowRange = byteRange && (!context.Request.Headers.ContainsKey(HeaderNames.IfRange) ||
            ifRange?.EntityTag?.Compare(entityTag, useStrongComparison: true) == true || ifRange?.LastModified == modified);

        // The validators are already applied in RFC 9110 order. The file result still handles streaming and range bounds.
        await Results.File(archive, "application/zip", filename, enableRangeProcessing: allowRange).ExecuteAsync(context);
        if (context.Response.StatusCode == StatusCodes.Status416RangeNotSatisfiable)
        {
            // The file result has not written a body. Retain the Content-Range it set.
            context.Response.ContentLength = null;
            context.Response.Headers.Remove(HeaderNames.ContentDisposition);
            await ProblemResults.Problem(StatusCodes.Status416RangeNotSatisfiable,
                "Export.DownloadRangeNotSatisfiable", "The requested range does not overlap the completed export.").ExecuteAsync(context);
        }
    }

    private IResult? EvaluatePreconditions(IHeaderDictionary raw, RequestHeaders headers, DateTimeOffset modified, DateTimeOffset now)
    {
        bool allowed = raw.ContainsKey(HeaderNames.IfMatch)
            ? Matches(headers.IfMatch, strong: true)
            : headers.IfUnmodifiedSince is not { } unmodifiedSince || unmodifiedSince > now || modified <= unmodifiedSince;
        if (!allowed)
            return ProblemResults.Problem(StatusCodes.Status412PreconditionFailed,
                "Export.DownloadPreconditionFailed", "The completed export does not match the requested validator.");

        bool notModified = raw.ContainsKey(HeaderNames.IfNoneMatch)
            ? Matches(headers.IfNoneMatch, strong: false)
            : headers.IfModifiedSince is { } modifiedSince && modifiedSince <= now && modified <= modifiedSince;
        return notModified ? Results.StatusCode(StatusCodes.Status304NotModified) : null;
    }

    private bool Matches(IList<EntityTagHeaderValue> tags, bool strong) =>
        tags.Any(tag => tag.Equals(EntityTagHeaderValue.Any) || tag.Compare(entityTag, useStrongComparison: strong));
}
