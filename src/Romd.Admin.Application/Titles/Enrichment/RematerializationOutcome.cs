namespace Romd.Admin.Application.Titles.Enrichment;

/// <summary>What one title rematerialization did.</summary>
public enum RematerializationOutcome
{
    /// <summary>The title's metadata committed, or the title no longer exists.</summary>
    Completed,

    /// <summary>
    ///     Another enrichment writer holds the title, so nothing was written. This is expected while a single-title job
    ///     runs; the caller retries the title later without treating it as a failure.
    /// </summary>
    TitleHeld
}
