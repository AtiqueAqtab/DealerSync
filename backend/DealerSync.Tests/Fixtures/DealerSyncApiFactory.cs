using DealerSync.Infrastructure.Persistence.Identity;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore.Infrastructure;
using DealerSync.Infrastructure.Persistence;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Testcontainers.PostgreSql;
using Xunit;

namespace DealerSync.Tests.Fixtures;

public class DealerSyncApiFactory :
    WebApplicationFactory<Program>,
    IAsyncLifetime
{
    private readonly string _database = "dealersync_test_" + Guid.NewGuid().ToString("N");
    private readonly PostgreSqlContainer _postgres;

    public DealerSyncApiFactory()
    {
        _postgres = new PostgreSqlBuilder("postgres:17")
            .WithDatabase(_database)
            .WithUsername("test")
            .WithPassword(Guid.NewGuid().ToString("N"))
            .WithTmpfsMount("/var/lib/postgresql/data")
            .WithCreateParameterModifier(parameters =>
            {
                var bindings = parameters.HostConfig?.PortBindings
                    ?? throw new InvalidOperationException("Test database port bindings are missing.");
                foreach (var binding in bindings.Values.SelectMany(value => value))
                    binding.HostIP = "127.0.0.1";
            })
            .Build();
    }

    internal string TestConnectionString => _postgres.GetConnectionString();

    public async Task InitializeAsync()
    {
        try
        {
            await _postgres.StartAsync();
            using var scope = Services.CreateScope();
            var domain = scope.ServiceProvider.GetRequiredService<DealerSyncDbContext>();
            var identity = scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>();
            const string verifyDatabase = "SELECT current_database() AS \"Value\"";
            Assert.Equal(_database, await domain.Database.SqlQueryRaw<string>(verifyDatabase).SingleAsync());
            Assert.Equal(_database, await identity.Database.SqlQueryRaw<string>(verifyDatabase).SingleAsync());
            await domain.Database.MigrateAsync();
            await identity.Database.MigrateAsync();
        }
        catch
        {
            await ((IAsyncLifetime)this).DisposeAsync();
            throw;
        }
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Testing");
        builder.UseSetting("ConnectionStrings:DefaultConnection", TestConnectionString);
        // Legacy domain tests can each sign in at once on the same TestServer peer.
        // Dedicated security tests run with the normal configuration.
        builder.UseSetting("LoginLimits:PerSourcePerMinute", "100");
        builder.UseSetting("LoginLimits:GlobalPerMinute", "100");
        builder.ConfigureServices(services =>
            services.AddDataProtection().UseEphemeralDataProtectionProvider());
    }

    internal static void UseDomainConnection(IServiceCollection services, string connection,
        params Microsoft.EntityFrameworkCore.Diagnostics.IInterceptor[] interceptors)
    {
        services.RemoveAll<DbContextOptions<DealerSyncDbContext>>();
        services.RemoveAll<IDbContextOptionsConfiguration<DealerSyncDbContext>>();
        services.AddDbContext<DealerSyncDbContext>(options => options.UseNpgsql(connection).AddInterceptors(interceptors));
    }

    async Task IAsyncLifetime.DisposeAsync()
    {
        try
        {
            await DisposeAsync();
        }
        finally
        {
            await _postgres.DisposeAsync();
        }
    }
}
