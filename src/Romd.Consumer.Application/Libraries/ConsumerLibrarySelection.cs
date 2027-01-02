namespace Romd.Consumer.Application.Libraries;

/// <summary>Request-local preference. Only a live membership check grants access.</summary>
public sealed class ConsumerLibrarySelection
{
    public int? RequestedId { get; private set; }

    // A connection issued before the first grant must never fall through to a future default.
    public bool UnassignedConnection { get; private set; }

    public void PinConnection(int? libraryId)
    {
        if (libraryId is null)
            UnassignedConnection = true;
        else if (RequestedId != libraryId)
            Select(libraryId.Value);
    }

    public void Select(int id)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(id);
        if (RequestedId.HasValue)
            throw new InvalidOperationException("A library is already selected for this request.");
        RequestedId = id;
    }
}
