namespace Romd.Infrastructure.Jobs;

/// <summary>Opt-in publication interval for an executor's nonterminal checkpoints.</summary>
internal interface IJobCheckpointPublicationCadence
{
    TimeSpan MinimumPublicationInterval { get; }
}
