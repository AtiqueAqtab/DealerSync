using DealerSync.Api.Commands;
using DealerSync.Infrastructure.Persistence.Identity;
using Microsoft.Extensions.DependencyInjection;

namespace DealerSync.Tests.Persistence;

public class AdministratorBootstrapCommandTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RedirectedInputAndExtraArgumentsAreRejectedBeforePrompt(bool interactive)
    {
        var output = new List<string>();
        var args = interactive ? new[] {"bootstrap-admin", "SyntheticAdmin", "synthetic-sensitive"} :
            new[] {"bootstrap-admin", "SyntheticAdmin"};
        var exitCode = await AdministratorBootstrapCommand.RunAsync(args, interactive,
            _ => throw new Xunit.Sdk.XunitException("Unexpected prompt."), output.Add, output.Add,
            (_, _, _) => throw new Xunit.Sdk.XunitException("Unexpected initialization."));
        Assert.Equal(2, exitCode);
        Assert.DoesNotContain("synthetic-sensitive", Assert.Single(output));
    }

    [Fact]
    public async Task UnavailableDatabaseReturnsOnlyStaticError()
    {
        var registrations = new ServiceCollection();
        registrations.AddLogging();
        registrations.AddDealerSyncIdentityPersistence(
            "Host=127.0.0.1;Port=1;Database=synthetic_marker;Username=synthetic_marker;Password=synthetic_marker;Timeout=2");
        await using var services = registrations.BuildServiceProvider();
        await using var scope = services.CreateAsyncScope();
        var bootstrap = scope.ServiceProvider.GetRequiredService<AdministratorBootstrap>();
        var output = new List<string>();
        var exit = await AdministratorBootstrapCommand.RunAsync(["bootstrap-admin", "SyntheticAdmin"], true,
            _ => "synthetic_marker passphrase", output.Add, output.Add, bootstrap.InitializeAsync);
        Assert.Equal(1, exit);
        Assert.StartsWith("The Identity database could not complete bootstrap.", Assert.Single(output));
        Assert.DoesNotContain("synthetic_marker", Assert.Single(output));
    }

    [Fact]
    public async Task UnexpectedExceptionTextIsNeverWritten()
    {
        var output = new List<string>();
        var exit = await AdministratorBootstrapCommand.RunAsync(["bootstrap-admin", "SyntheticAdmin"], true,
            _ => "synthetic secret phrase", output.Add, output.Add,
            (_, _, _) => throw new InvalidOperationException("synthetic secret phrase"));
        Assert.Equal(1, exit);
        Assert.Equal("Bootstrap could not complete. Check the terminal and database configuration.", Assert.Single(output));
    }
}
