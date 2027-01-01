namespace Romd.Consumer.Application.Libraries;

public sealed record LibraryChoiceData(int Id, string Name, bool IsStarting);
public sealed record LibraryDirectoryData(bool HasMembership, IReadOnlyList<LibraryChoiceData> Items);

/// <summary>Account-wide discovery is independent of the library subsequently selected.</summary>
public interface IConsumerLibraryDirectoryReader
{
    Task<LibraryDirectoryData> ListLibrariesAsync(
        Guid userId, int? afterId, bool afterStarting, int take, CancellationToken ct);
}
