namespace Romd.Application.Common.Content;

/// <summary>
/// Temporary admission pressure. The caller may release its resources and retry later.
/// Invalid inputs, execution deadlines and configuration failures must not use this signal.
/// </summary>
public sealed class ResourceCapacityException(string message) : Exception(message)
{
    /// <summary>
    /// Every refused slot is held by a live run that will release it. Exhausted staging or disk space and
    /// unresolved child custody are not slot contention: they may persist and need a bounded retry.
    /// </summary>
    public bool IsSlotContention { get; private init; }

    public static ResourceCapacityException SlotContention(string message) => new(message) { IsSlotContention = true };
}
