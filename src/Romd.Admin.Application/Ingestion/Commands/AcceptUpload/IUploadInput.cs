namespace Romd.Admin.Application.Ingestion.Commands.AcceptUpload;

/// <summary>
///     A multipart file part whose headers have been read but whose bytes have not, so replay can
///     be checked first. <see cref="OpenRead" /> returns the part's forward-only body once, for
///     streaming into the job workspace. The handler owns the stream it opens; the request retains
///     the multipart input itself.
/// </summary>
public interface IUploadInput
{
    string FileName { get; }
    Stream OpenRead();
}
