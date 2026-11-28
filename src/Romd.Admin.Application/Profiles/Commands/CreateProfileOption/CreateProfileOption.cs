using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Artwork;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Profiles;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Contracts.Common.Profiles;
using Romd.Contracts.Management.Profiles;
using Romd.Domain.Catalog;
using Romd.Domain.Hashing;

namespace Romd.Admin.Application.Profiles.Commands.CreateProfileOption;

public sealed record CreateProfileOptionCommand(CreateProfileOptionRequest Request) : ICommand<AdminProfileOption>;

public sealed class CreateProfileOptionCommandHandler(IAdminProfileAppearanceStore store,
    IReferenceCatalogService assets, IArtworkImageProcessor images, IUnitOfWork work,
    ILogger<CreateProfileOptionCommandHandler> logger) : ICommandHandler<CreateProfileOptionCommand, AdminProfileOption>
{
    public async Task<ErrorOr<AdminProfileOption>> HandleAsync(CreateProfileOptionCommand command, CancellationToken ct = default)
    {
        var request = command.Request;
        string? name = request.Name?.Trim();
        List<Error> errors = [];
        if (name is null || name.Length is < 1 or > 48 || name.Any(char.IsControl))
            errors.Add(ProfileAppearanceErrors.Invalid("name", "Enter a name of 1 to 48 characters."));
        if (request.Kind is not { } kind || !Enum.IsDefined(kind))
            errors.Add(ProfileAppearanceErrors.Invalid("kind", "Choose Avatar, Accent, or Backdrop."));
        else if (kind == ProfileOptionKind.Accent)
        {
            if (request.Color is not { Length: 7 } color || color[0] != '#' || !color.AsSpan(1).ContainsOnlyHex())
                errors.Add(ProfileAppearanceErrors.Invalid("color", "Use a six-digit hex color, such as #88C9B9."));
            if (request.AssetHash is not null)
                errors.Add(ProfileAppearanceErrors.Invalid("assetHash", "An accent uses a color swatch."));
        }
        else
        {
            if (!Sha256.TryParse(request.AssetHash, out var hash) || request.AssetHash != hash.ToString())
                errors.Add(ProfileAppearanceErrors.Invalid("assetHash", "Upload a PNG or WebP image."));
            if (request.Color is not null)
                errors.Add(ProfileAppearanceErrors.Invalid("color", "Avatar and backdrop options use an image."));
        }

        if (errors.Count > 0)
            return errors;

        var option = new NewProfileOption(request.Kind!.Value, name!, request.Color?.ToUpperInvariant(), request.AssetHash);

        if (option.AssetHash is { } assetHash)
        {
            // Decode through the bounded artwork pipeline before taking any catalog locks.
            var asset = await assets.GetAssetAsync(assetHash, ct);
            if (asset is null || asset.ContentType is not ("image/png" or "image/webp") || asset.Bytes.Length > 2097152)
                return ProfileAppearanceErrors.Invalid("assetHash", "Upload a PNG or WebP image up to 2 MiB.");

            var role = option.Kind == ProfileOptionKind.Avatar ? ArtworkRole.Logo : ArtworkRole.Backdrop;
            if ((await images.ProcessAsync(asset.Bytes, role, ct)).IsError)
                return ProfileAppearanceErrors.Invalid("assetHash", "Upload a complete, static PNG or WebP image.");
        }

        return await work.ExecuteInTransactionAsync<AdminProfileOption>(async token =>
        {
            var staged = await store.StageCreateAsync(option, token);
            if (staged.IsError)
                return staged.Errors;

            await work.FlushAsync(token);
            return staged.Value.ReadAfterFlush();
        }, logger, ct);
    }
}

internal static class ProfileColorValidation
{
    public static bool ContainsOnlyHex(this ReadOnlySpan<char> value)
    {
        foreach (char character in value)
            if (!char.IsAsciiHexDigit(character))
                return false;
        return true;
    }
}
