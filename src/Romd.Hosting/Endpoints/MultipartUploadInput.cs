using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Primitives;
using Microsoft.Net.Http.Headers;
using Romd.Admin.Application.Ingestion.Commands.AcceptUpload;

namespace Romd.Host.Endpoints;

/// <summary>
///     The first <c>file</c> file part of a multipart upload, read without buffering the request.
///     Reading stops after that part's headers, so acceptance checks replay before any file byte is
///     read; <see cref="OpenRead" /> then streams the part body once. Parts before it are skipped and
///     parts after it are read past when its body ends, under the form options form binding would
///     apply. A malformed or over-limit body is a 400 <see cref="BadHttpRequestException" />; the
///     server's own body rejections, such as 413, keep their status.
/// </summary>
internal sealed class MultipartUploadInput : IUploadInput
{
    private const string FileField = "file";
    private readonly MultipartReader _reader;
    private readonly int _partLimit;
    private MultipartSection? _file;
    private int _sections;
    private bool _opened;

    private MultipartUploadInput(MultipartReader reader, int partLimit)
    {
        _reader = reader;
        _partLimit = partLimit;
    }

    public string FileName { get; private set; } = string.Empty;

    /// <summary>
    ///     Whether form binding would answer 415: the request can have a body and declares no form media
    ///     type. A request that cannot have a body is a 400 from <see cref="ReadAsync" /> instead.
    /// </summary>
    public static bool HasUnsupportedMediaType(HttpRequest request) => CanHaveBody(request) && !request.HasFormContentType;

    /// <summary>
    ///     Reads up to the file part's headers; null when the body has no such part. As form binding
    ///     checks first, a request that cannot have a body is a 400.
    /// </summary>
    public static async Task<MultipartUploadInput?> ReadAsync(HttpRequest request, CancellationToken ct)
    {
        if (!CanHaveBody(request))
            throw InvalidBody(new InvalidDataException("The request has no body."));
        var options = FormOptionsFor(request.HttpContext);
        var reader = new MultipartReader(BoundaryOf(request.ContentType, options.MultipartBoundaryLengthLimit), request.Body)
        {
            HeadersCountLimit = options.MultipartHeadersCountLimit,
            HeadersLengthLimit = options.MultipartHeadersLengthLimit,
            BodyLengthLimit = options.MultipartBodyLengthLimit
        };
        var input = new MultipartUploadInput(reader, options.ValueCountLimit);
        try
        {
            while (await input.NextPartAsync(ct) is { } part)
            {
                if (part.FileName is { } fileName && part.Name.Equals(FileField, StringComparison.OrdinalIgnoreCase))
                {
                    input._file = part.Section;
                    input.FileName = fileName;
                    return input;
                }
            }
            return null;
        }
        catch (Exception error) when (IsBodyFailure(error))
        {
            throw InvalidBody(error);
        }
    }

    public Stream OpenRead()
    {
        if (_opened || _file is null)
            throw new InvalidOperationException("The upload file part can be read only once.");
        _opened = true;
        return new FileBody(this, _file.Body);
    }

    /// <summary>
    ///     The next part, checked like form binding checks sections: every part counts toward the value
    ///     count limit, and a part without a parseable content disposition is malformed. The reader skips
    ///     any unread rest of the previous part, bounded by the per-part body limit.
    /// </summary>
    private async Task<(MultipartSection Section, string Name, string? FileName)?> NextPartAsync(CancellationToken ct)
    {
        if (await _reader.ReadNextSectionAsync(ct) is not { } section)
            return null;
        if (++_sections > _partLimit)
            throw new InvalidDataException($"Form value count limit {_partLimit} exceeded.");
        if (section.GetContentDispositionHeader() is not { } disposition)
            throw new InvalidDataException("Form section has invalid Content-Disposition value.");
        string? fileName = disposition.IsFileDisposition()
            ? new FileMultipartSection(section, disposition).FileName
            : null;
        return (section, HeaderUtilities.RemoveQuotes(disposition.Name).ToString(), fileName);
    }

    /// <summary>Reads past the parts after the file, so a malformed or over-limit remainder still fails.</summary>
    private async Task ReadRemainingPartsAsync(CancellationToken ct)
    {
        var part = await NextPartAsync(ct);
        while (part is not null)
            part = await NextPartAsync(ct);
    }

    /// <summary>
    ///     The limits form binding uses: each form-limit metadata in endpoint order overrides the limits it
    ///     sets, starting from the configured options.
    /// </summary>
    private static FormOptions FormOptionsFor(HttpContext context) =>
        (context.GetEndpoint()?.Metadata.GetOrderedMetadata<IFormOptionsMetadata>() ?? [])
        .Aggregate(context.RequestServices.GetRequiredService<IOptions<FormOptions>>().Value,
            (options, metadata) => new FormOptions
            {
                ValueCountLimit = metadata.ValueCountLimit ?? options.ValueCountLimit,
                MultipartBoundaryLengthLimit = metadata.MultipartBoundaryLengthLimit ?? options.MultipartBoundaryLengthLimit,
                MultipartHeadersCountLimit = metadata.MultipartHeadersCountLimit ?? options.MultipartHeadersCountLimit,
                MultipartHeadersLengthLimit = metadata.MultipartHeadersLengthLimit ?? options.MultipartHeadersLengthLimit,
                MultipartBodyLengthLimit = metadata.MultipartBodyLengthLimit ?? options.MultipartBodyLengthLimit
            });

    private static bool CanHaveBody(HttpRequest request) =>
        request.HttpContext.Features.Get<IHttpRequestBodyDetectionFeature>()?.CanHaveBody != false;

    private static string BoundaryOf(string? contentType, int lengthLimit)
    {
        var boundary = MediaTypeHeaderValue.TryParse(contentType, out var mediaType)
            ? HeaderUtilities.RemoveQuotes(mediaType.Boundary)
            : StringSegment.Empty;
        if (StringSegment.IsNullOrEmpty(boundary))
            throw InvalidBody(new InvalidDataException("Missing content-type boundary."));
        if (boundary.Length > lengthLimit)
            throw InvalidBody(new InvalidDataException($"Multipart boundary length limit {lengthLimit} exceeded."));
        return boundary.ToString();
    }

    /// <summary>A malformed, truncated or over-limit body; the server's own rejections are already 4xx.</summary>
    private static bool IsBodyFailure(Exception error) =>
        error is InvalidDataException or IOException and not BadHttpRequestException;

    private static BadHttpRequestException InvalidBody(Exception error) =>
        new("The multipart upload body is malformed or exceeds a form limit.", StatusCodes.Status400BadRequest, error);

    /// <summary>The file part's forward-only body. It does not own the request.</summary>
    private sealed class FileBody(MultipartUploadInput upload, Stream body) : Stream
    {
        private bool _ended;

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();

        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }

        public override int Read(byte[] buffer, int offset, int count) =>
            throw new NotSupportedException("The upload body is read asynchronously.");

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            try
            {
                int read = await body.ReadAsync(buffer, cancellationToken);
                if (read == 0 && !_ended)
                {
                    _ended = true;
                    await upload.ReadRemainingPartsAsync(cancellationToken);
                }
                return read;
            }
            catch (Exception error) when (IsBodyFailure(error))
            {
                throw InvalidBody(error);
            }
        }

        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
