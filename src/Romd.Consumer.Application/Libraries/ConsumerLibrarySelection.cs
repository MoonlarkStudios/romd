namespace Romd.Consumer.Application.Libraries;

/// <summary>Request-local preference. Only a live membership check grants access.</summary>
public sealed class ConsumerLibrarySelection
{
    public int? RequestedId { get; private set; }

    public void Select(int id)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(id);
        if (RequestedId.HasValue)
            throw new InvalidOperationException("A library is already selected for this request.");
        RequestedId = id;
    }
}
