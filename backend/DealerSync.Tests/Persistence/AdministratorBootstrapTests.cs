using DealerSync.Api.Commands;
using DealerSync.Infrastructure.Persistence.Identity;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Testcontainers.PostgreSql;

namespace DealerSync.Tests.Persistence;

public class AdministratorBootstrapTests
{
    private const string Password = "synthetic bootstrap passphrase";

    [Fact]
    public async Task FirstAdministratorPersistsAndDeletionDoesNotReopenBootstrap()
    {
        await using var database = await BootstrapDatabase.StartAsync();
        Assert.Equal(AdministratorBootstrapResult.Created, await database.InitializeAsync("SyntheticAdmin"));

        await using (var scope = database.Services.CreateAsyncScope())
        {
            var users = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
            var admin = Assert.IsType<IdentityUser<Guid>>(await users.FindByNameAsync("SYNTHETICADMIN"));
            Assert.Null(admin.Email);
            Assert.True(await users.CheckPasswordAsync(admin, Password));
            Assert.True(await users.IsInRoleAsync(admin, AdministratorBootstrap.RoleName));
            Assert.True((await users.DeleteAsync(admin)).Succeeded);
        }

        Assert.Equal(AdministratorBootstrapResult.AlreadyInitialized, await database.InitializeAsync("SecondAdmin"));
        await database.AssertCountsAsync(0, 1, 1);
    }

    [Fact]
    public async Task InvalidInputLeavesAllTablesEmpty()
    {
        await using var database = await BootstrapDatabase.StartAsync();
        Assert.Equal(AdministratorBootstrapResult.InvalidUsername, await database.InitializeAsync("invalid name"));
        Assert.Equal(AdministratorBootstrapResult.InvalidPassword, await database.InitializeAsync("SyntheticAdmin", "short", "short"));
        var oversized = new string('a', AdministratorBootstrap.MaxPasswordLength + 1);
        Assert.Equal(AdministratorBootstrapResult.InvalidPassword, await database.InitializeAsync("SyntheticAdmin", oversized, oversized));
        Assert.Equal(AdministratorBootstrapResult.PasswordMismatch, await database.InitializeAsync("SyntheticAdmin", Password, Password + "x"));
        await database.AssertCountsAsync(0, 0, 0);
    }

    [Fact]
    public async Task ConcurrentAttemptsCreateExactlyOneAdministrator()
    {
        await using var database = await BootstrapDatabase.StartAsync();
        var results = await Task.WhenAll(database.InitializeAsync("FirstAdmin"), database.InitializeAsync("SecondAdmin"));
        Assert.Single(results, result => result == AdministratorBootstrapResult.Created);
        Assert.Single(results, result => result == AdministratorBootstrapResult.AlreadyInitialized);
        await database.AssertCountsAsync(1, 1, 1);
        await using var scope = database.Services.CreateAsyncScope();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
        Assert.Single(await users.GetUsersInRoleAsync(AdministratorBootstrap.RoleName));
    }

    [Theory]
    [InlineData("AspNetUsers")]
    [InlineData("AspNetRoles")]
    [InlineData("AspNetUserRoles")]
    public async Task DatabaseWriteFailureRollsBackBootstrapAndAllowsRetry(string table)
    {
        await using var database = await BootstrapDatabase.StartAsync();
        // Test-only constraints on a verified disposable database fail at each store's actual SQL write.
        var addConstraint = table switch
        {
            "AspNetUsers" => """ALTER TABLE identity."AspNetUsers" ADD CONSTRAINT reject_write CHECK (false)""",
            "AspNetRoles" => """ALTER TABLE identity."AspNetRoles" ADD CONSTRAINT reject_write CHECK (false)""",
            _ => """ALTER TABLE identity."AspNetUserRoles" ADD CONSTRAINT reject_write CHECK (false)"""
        };
        await database.ExecuteAsync(addConstraint);
        var error = await Assert.ThrowsAsync<DbUpdateException>(() => database.InitializeAsync("SyntheticAdmin"));
        Assert.Equal(PostgresErrorCodes.CheckViolation, Assert.IsType<PostgresException>(error.InnerException).SqlState);
        await database.AssertCountsAsync(0, 0, 0);

        var removeConstraint = table switch
        {
            "AspNetUsers" => """ALTER TABLE identity."AspNetUsers" DROP CONSTRAINT reject_write""",
            "AspNetRoles" => """ALTER TABLE identity."AspNetRoles" DROP CONSTRAINT reject_write""",
            _ => """ALTER TABLE identity."AspNetUserRoles" DROP CONSTRAINT reject_write"""
        };
        await database.ExecuteAsync(removeConstraint);
        Assert.Equal(AdministratorBootstrapResult.Created, await database.InitializeAsync("SyntheticAdmin"));
    }

    [Fact]
    public async Task MissingMigrationProducesSafeErrorAndDoesNotMigrate()
    {
        await using var database = await BootstrapDatabase.StartAsync(initialOnly: true);
        var output = new List<string>();
        var exit = await AdministratorBootstrapCommand.RunAsync(["bootstrap-admin", "SyntheticAdmin"], true,
            _ => Password, output.Add, output.Add, (user, password, confirmation) =>
                database.InitializeAsync(user, password, confirmation));

        Assert.Equal(1, exit);
        Assert.StartsWith("The Identity schema is incomplete.", Assert.Single(output));
        await using var scope = database.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>();
        Assert.Collection(await context.Database.GetPendingMigrationsAsync(),
            migration => Assert.EndsWith("_AdministratorBootstrap", migration),
            migration => Assert.EndsWith("_StaffSessions", migration));
        Assert.Equal(0, await context.Database.SqlQueryRaw<int>(
            """SELECT count(*)::integer AS "Value" FROM identity."AspNetUsers" """).SingleAsync());
    }

    [Fact]
    public async Task NormalApiStartupDoesNotInitializeIdentity()
    {
        await using var database = await BootstrapDatabase.StartAsync();
        using var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
            builder.UseSetting("ConnectionStrings:DefaultConnection", database.ConnectionString));
        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/health");
        response.EnsureSuccessStatusCode();
        await database.AssertCountsAsync(0, 0, 0);
    }

    private sealed class BootstrapDatabase(PostgreSqlContainer postgres, ServiceProvider services) : IAsyncDisposable
    {
        public ServiceProvider Services => services;
        public string ConnectionString => postgres.GetConnectionString();

        public static async Task<BootstrapDatabase> StartAsync(bool initialOnly = false)
        {
            var database = "dealersync_bootstrap_" + Guid.NewGuid().ToString("N");
            var postgres = new PostgreSqlBuilder("postgres:17")
                .WithDatabase(database)
                .WithUsername("bootstrap_test")
                .WithPassword(Guid.NewGuid().ToString("N"))
                .WithLabel("com.dealersync.upgrade-test", database)
                .WithTmpfsMount("/var/lib/postgresql/data")
                .WithCreateParameterModifier(parameters =>
                {
                    var bindings = parameters.HostConfig?.PortBindings
                        ?? throw new InvalidOperationException("Test database port bindings are missing.");
                    foreach (var binding in bindings.Values.SelectMany(value => value))
                        binding.HostIP = "127.0.0.1";
                }).Build();
            var registrations = new ServiceCollection();
            registrations.AddLogging();
            try
            {
                await postgres.StartAsync();
                registrations.AddDealerSyncIdentityPersistence(postgres.GetConnectionString());
                await using var verification = registrations.BuildServiceProvider();
                await using var scope = verification.CreateAsyncScope();
                var context = scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>();
                Assert.Equal(database, await context.Database.SqlQueryRaw<string>(
                    "SELECT current_database() AS \"Value\"").SingleAsync());
                if (initialOnly)
                    await context.GetService<IMigrator>().MigrateAsync("20261211035857_InitialIdentity");
                else
                    await context.Database.MigrateAsync();
                return new BootstrapDatabase(postgres, registrations.BuildServiceProvider());
            }
            catch
            {
                await postgres.DisposeAsync();
                throw;
            }
        }

        public async Task<AdministratorBootstrapResult> InitializeAsync(
            string username, string password = Password, string confirmation = Password)
        {
            await using var scope = services.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<AdministratorBootstrap>()
                .InitializeAsync(username, password, confirmation);
        }

        public async Task ExecuteAsync(string sql)
        {
            await using var scope = services.CreateAsyncScope();
            var context = scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>();
            await context.Database.ExecuteSqlRawAsync(sql);
        }

        public async Task AssertCountsAsync(int users, int roles, int markers)
        {
            await using var scope = services.CreateAsyncScope();
            var context = scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>();
            Assert.Equal(users, await context.Users.CountAsync());
            Assert.Equal(roles, await context.Roles.CountAsync());
            Assert.Equal(markers, await context.Database.SqlQueryRaw<int>(
                """SELECT count(*)::integer AS "Value" FROM identity."AdministratorBootstrap" """).SingleAsync());
        }

        public async ValueTask DisposeAsync()
        {
            await services.DisposeAsync();
            await postgres.DisposeAsync();
        }
    }
}
