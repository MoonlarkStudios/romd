using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Catalog.Ratings;
using Romd.Domain.Libraries;
using Romd.Persistence.Entities;
using Library = Romd.Domain.Libraries.Library;
using LibraryConfiguration = Romd.Domain.Libraries.LibraryConfiguration;
using Mode = Romd.Domain.Libraries.LibraryTitleSelectionMode;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryRepository
{
    public async Task<string?> GetExceptionReviewIdAsync(Library library, CancellationToken ct) =>
        (await LibraryExceptionPublication.ReviewAsync(context, library, ct)).ExceptionReviewId;
}

public sealed partial class LibraryDraftEvaluator
{
    private Task<LibraryExceptionPublication.Review> ReviewExceptionsAsync(Library library, CancellationToken ct) =>
        LibraryExceptionPublication.ReviewAsync(context, library, ct);
}

/// <summary>Keep the comparison baseline with the last successful publication, never with a draft save.</summary>
internal static class LibraryExceptionPublication
{
    internal sealed record Review(IReadOnlyList<LibraryExceptionReview> Exceptions, string? ExceptionReviewId);

    private sealed record PublishedAllowance(int TitleId, int? MinimumAge, int? MaximumAge, string[] Reasons);

    internal static LibraryExceptionReview Describe(string name, TitleCandidates title, LibraryConfiguration config)
    {
        var rating = ContentRatingPolicyEvaluator.Evaluate(config.ContentRatingPolicy, title.ContentRatings);
        return new(IdCoder.Encode(title.TitleId), name, rating.Basis?.MinimumAge, config.ContentRatingPolicy.MaxMinimumAge,
            MaterializedLibraryProjectionBuilder.AudienceBlocks(title, config)
                .Where(reason => reason != "OutsideSourceLibrary").ToArray());
    }

    internal static async Task<Review> ReviewAsync(RomdDbContext context, Library library, CancellationToken ct)
    {
        var current = await ReadAllowancesAsync(context, library.Configuration, ct);
        if (current.Count == 0)
            return new([], null);

        var json = await context.Libraries.Where(l => l.Id == library.Id).Select(l => l.PublishedExceptionsJson).SingleAsync(ct);
        var previous = (json is null ? [] : JsonSerializer.Deserialize<PublishedAllowance[]>(json) ?? [])
            .ToDictionary(p => p.TitleId);
        var changed = current.Where(row => RequiresReview(row.Value, previous.GetValueOrDefault(row.Key)))
            .Select(row => row.Value).ToArray();
        return new(changed, changed.Length == 0 ? null :
            KeysetCursor.Fingerprint("library.exceptions.v1", library.Id, library.MaterializationRevision, changed));
    }

    private static bool RequiresReview(LibraryExceptionReview current, PublishedAllowance? previous)
    {
        if (previous is null)
            return current.Reasons.Count > 0;
        return current.Reasons.Except(previous.Reasons).Any() ||
            current.MinimumAge > previous.MinimumAge ||
            current.Reasons.Contains("ContentRating") && current.MaximumAge < previous.MaximumAge;
    }

    internal static async Task ActivateAsync(RomdDbContext context, int libraryId, CancellationToken ct)
    {
        var row = await context.Libraries.Where(l => l.Id == libraryId)
            .Select(l => new { l.ConfigurationJson, l.PublishedExceptionsJson }).SingleAsync(ct);
        var config = LibraryEntity.DeserializeConfig(row.ConfigurationJson);
        var current = await ReadAllowancesAsync(context, config, ct);
        if (current.Count == 0 && row.PublishedExceptionsJson is null)
            return;

        string? json = current.Count == 0 ? null : JsonSerializer.Serialize(current.Select(entry =>
            new PublishedAllowance(entry.Key, entry.Value.MinimumAge, entry.Value.MaximumAge, entry.Value.Reasons.ToArray())));
        await context.Libraries.Where(l => l.Id == libraryId)
            .ExecuteUpdateAsync(s => s.SetProperty(l => l.PublishedExceptionsJson, json), ct);
    }

    internal static Task WithdrawAsync(RomdDbContext context, int libraryId, CancellationToken ct) =>
        context.Libraries.Where(l => l.Id == libraryId && l.PublishedExceptionsJson != null)
            .ExecuteUpdateAsync(s => s.SetProperty(l => l.PublishedExceptionsJson, (string?)null), ct);

    private static async Task<Dictionary<int, LibraryExceptionReview>> ReadAllowancesAsync(
        RomdDbContext context, LibraryConfiguration config, CancellationToken ct)
    {
        if (config.TitleSelectionMode != Mode.Builder || config.IncludeTitleIds.Count == 0)
            return [];

        // Query only named games, independent of the number of titles supplied by collections.
        var ids = config.IncludeTitleIds.Except(config.ExcludeTitleIds).ToArray();
        var titles = await context.Titles.Where(t => ids.Contains(t.Id)).OrderBy(t => t.Id).AsSingleQuery()
            .Select(t => new
            {
                t.Id,
                t.Name,
                t.PlatformId,
                t.Genre,
                Tracked = context.TrackedTitles.Any(s => s.TitleId == t.Id),
                Ratings = t.ContentRatings.Select(r => new ContentRating
                {
                    Board = (RatingBoard)r.Board,
                    Code = r.Code,
                    Designation = (RatingDesignation)r.Designation,
                    MinimumAge = r.MinimumAge,
                    SourceId = r.SourceId
                }).ToArray()
            }).ToListAsync(ct);
        var allowances = new Dictionary<int, LibraryExceptionReview>();
        foreach (var row in titles)
        {
            var facts = new TitleCandidates(row.Id, row.PlatformId, row.Genre, row.Ratings, [], row.Tracked);
            var review = Describe(row.Name, facts, config);
            if (!review.Reasons.Contains("RefusedClassification"))
                allowances.Add(row.Id, review);
        }
        return allowances;
    }
}
