using Romd.Contracts.Common.Profiles;

namespace Romd.Contracts.Consumer.Account;

public sealed record ConsumerProfile(Guid Revision, bool Customized, ProfileAppearanceLook Look);
