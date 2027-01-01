using Romd.Contracts.Common.Models;

namespace Romd.Contracts.Consumer.Libraries;

public sealed record LibraryChoice(string Id, string Name, bool IsStarting);

public sealed record LibraryDirectory(Guid ServerInstanceId, bool HasMembership, Page<LibraryChoice> Choices);
