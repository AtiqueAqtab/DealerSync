using DealerSync.Tests.Fixtures;
using Microsoft.Extensions.Options;

namespace DealerSync.Tests.Api;

public class SessionStartupTests
{
    [Theory]
    [InlineData("00:00:00", "12:00:00")]
    [InlineData("13:00:00", "12:00:00")]
    public async Task InvalidSessionPolicyFailsStartup(string idle, string absolute)
    {
        // Launch the actual entry point. WebApplicationFactory can observe provider disposal
        // before its deferred host has observed the original startup exception.
        var (exitCode, output) = await ApiStartupProcess.RunAsync(new Dictionary<string, string>
        {
            ["ConnectionStrings__DefaultConnection"] =
                "Host=127.0.0.1;Port=1;Database=dealersync_startup_unused;Username=test;Password=test",
            ["StaffSessions__IdleTimeout"] = idle,
            ["StaffSessions__AbsoluteLifetime"] = absolute
        });

        Assert.NotEqual(0, exitCode);
        Assert.Contains($"Unhandled exception. {typeof(OptionsValidationException).FullName}:", output);
        Assert.Contains("StaffSessions requires 1 second <= IdleTimeout <= AbsoluteLifetime <= 365 days.", output);
        Assert.DoesNotContain("Now listening on:", output);
    }
}
