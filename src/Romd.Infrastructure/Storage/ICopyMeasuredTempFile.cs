using Romd.Admin.Application.Hashing;

namespace Romd.Infrastructure.Storage;

/// <summary>
/// A temp file whose staging copy measured SHA-256, MD5 and SHA-1 over exactly the bytes it wrote.
/// Storing under that SHA-256 binds the checksums to the stored artifact, so staging need not hash it again.
/// Sealed encoder outputs carry none, because a child process reported their checksums.
/// </summary>
internal interface ICopyMeasuredTempFile
{
    /// <summary>The copy's artifact checksums, or null when it measured only SHA-256.</summary>
    ContentHash? CopyHashes { get; }
}
