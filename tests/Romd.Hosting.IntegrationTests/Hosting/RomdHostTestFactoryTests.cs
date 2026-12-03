using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Infrastructure.Jobs;
using Romd.Persistence;
using Shouldly;
using Xunit;

namespace Romd.Hosting.IntegrationTests.Hosting;

public sealed class RomdHostTestFactoryTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Create_DevelopmentHost_UsesOnlyFixtureConnectionStrings(bool explicitSettings)
    {
        var data = Directory.CreateTempSubdirectory("romd-host-factory-");
        string[] names =
        [
            PostgreSqlConfiguration.RuntimeConnectionName,
            PostgreSqlConfiguration.ProvisioningConnectionName,
            HangfirePostgreSqlConfiguration.RuntimeConnectionName,
            HangfirePostgreSqlConfiguration.ProvisioningConnectionName
        ];
        var settings = explicitSettings ? names.ToDictionary(name => $"ConnectionStrings:{name}",
            _ => "Host=127.0.0.1;Port=2;Database=test_fixture;Username=unused") : null;
        try
        {
            await using var factory = RomdHostTestFactory.Create<Romd.Admin.Host.Program>(data.FullName, "Development",
                "fixture-only-key-long-enough-for-test-host-authentication", settings: settings);
            var configuration = factory.Services.GetRequiredService<IConfiguration>();

            foreach (string name in names)
            {
                var value = new NpgsqlConnectionStringBuilder(configuration.GetConnectionString(name).ShouldNotBeNull());
                value.Host.ShouldBe("127.0.0.1");
                value.Port.ShouldBe(explicitSettings ? 2 : 1);
                value.Database.ShouldBe(explicitSettings ? "test_fixture" : "unused");
            }
        }
        finally
        {
            data.Delete(recursive: true);
        }
    }
}
