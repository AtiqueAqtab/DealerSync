using System.Text.Json;
using DealerSync.Infrastructure.Persistence;
using DealerSync.Infrastructure.Persistence.Entities;
using DealerSync.Infrastructure.Persistence.Identity;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Testcontainers.PostgreSql;

namespace DealerSync.Tests.Persistence;

public class IdentityMigrationTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task IdentityMigration_IsIndependentAndPreservesDomainData(bool populated)
    {
        var database = "dealersync_identity_" + Guid.NewGuid().ToString("N");
        await using var postgres = new PostgreSqlBuilder("postgres:17")
            .WithDatabase(database)
            .WithUsername("identity_test")
            .WithPassword(Guid.NewGuid().ToString("N"))
            .WithLabel("com.dealersync.upgrade-test", database)
            .WithTmpfsMount("/var/lib/postgresql/data")
            .WithCreateParameterModifier(parameters =>
            {
                var bindings = parameters.HostConfig?.PortBindings
                    ?? throw new InvalidOperationException("Test database port bindings are missing.");
                foreach (var binding in bindings.Values.SelectMany(value => value))
                    binding.HostIP = "127.0.0.1";
            })
            .Build();
        await postgres.StartAsync();

        var connectionString = postgres.GetConnectionString();
        var domainOptions = new DbContextOptionsBuilder<DealerSyncDbContext>()
            .UseNpgsql(connectionString).Options;
        var registrations = new ServiceCollection();
        registrations.AddLogging();
        registrations.AddDealerSyncIdentityPersistence(connectionString);
        await using var services = registrations.BuildServiceProvider();
        await using var migrationScope = services.CreateAsyncScope();
        var identity = migrationScope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>();
        Assert.Equal(database, await identity.Database.SqlQueryRaw<string>(
            "SELECT current_database() AS \"Value\"").SingleAsync());

        await using var domain = new DealerSyncDbContext(domainOptions);
        if (populated)
        {
            await domain.Database.MigrateAsync();
            await SeedDomainAsync(domain);
        }

        var domainHistory = (await domain.Database.GetAppliedMigrationsAsync()).ToArray();
        Assert.Equal(populated ? 5 : 0, domainHistory.Length);
        var domainBefore = populated ? await ReadDomainAsync(domain) : null;

        Guid? existingId = null;
        string? existingHash = null;
        string? existingStamp = null;
        if (populated)
        {
            await identity.GetService<IMigrator>().MigrateAsync("AdministratorBootstrap");
            var user = new IdentityUser<Guid>
            {
                Id = Guid.NewGuid(), UserName = "SyntheticLegacyAdmin",
                NormalizedUserName = "SYNTHETICLEGACYADMIN", SecurityStamp = Guid.NewGuid().ToString("N")
            };
            var hash = new PasswordHasher<IdentityUser<Guid>>().HashPassword(user, "synthetic legacy password");
            var roleId = Guid.NewGuid();
            await identity.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO identity."AspNetUsers" ("Id", "UserName", "NormalizedUserName", "PasswordHash",
                    "SecurityStamp", "EmailConfirmed", "PhoneNumberConfirmed", "TwoFactorEnabled",
                    "LockoutEnabled", "AccessFailedCount")
                VALUES ({user.Id}, {user.UserName}, {user.NormalizedUserName}, {hash}, {user.SecurityStamp},
                    false, false, false, false, 0);
                INSERT INTO identity."AspNetRoles" ("Id", "Name", "NormalizedName")
                VALUES ({roleId}, 'Administrator', 'ADMINISTRATOR');
                INSERT INTO identity."AspNetUserRoles" ("UserId", "RoleId") VALUES ({user.Id}, {roleId});
                INSERT INTO identity."AdministratorBootstrap" ("Id") VALUES (1);
                """);
            (existingId, existingHash, existingStamp) = (user.Id, hash, user.SecurityStamp);
        }

        await identity.Database.MigrateAsync();
        var identityHistory = (await identity.Database.GetAppliedMigrationsAsync()).ToArray();
        Assert.Collection(identityHistory,
            migration => Assert.EndsWith("_InitialIdentity", migration),
            migration => Assert.EndsWith("_AdministratorBootstrap", migration),
            migration => Assert.EndsWith("_StaffSessions", migration));
        Assert.Empty(await identity.Database.GetPendingMigrationsAsync());
        Assert.Equal(0, await identity.Database.SqlQueryRaw<int>(
            """SELECT count(*)::integer AS "Value" FROM identity."StaffSessions" """).SingleAsync());
        if (populated)
        {
            var account = await identity.Users.AsNoTracking()
                .Where(user => EF.Property<DateTimeOffset?>(user, "DisabledAt") == null).SingleAsync();
            Assert.Equal(existingId, account.Id);
            Assert.Equal(existingHash, account.PasswordHash);
            Assert.Equal(existingStamp, account.SecurityStamp);
            var users = migrationScope.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
            Assert.True(await users.IsInRoleAsync(account, AdministratorBootstrap.RoleName));
            Assert.Equal(1, await identity.Database.SqlQueryRaw<int>(
                """SELECT count(*)::integer AS "Value" FROM identity."AdministratorBootstrap" """).SingleAsync());
        }
        else
        {
            Assert.Empty(await identity.Users.ToListAsync());
            Assert.Empty(await identity.Roles.ToListAsync());
        }
        await AssertStoresAsync(services);

        await identity.Database.MigrateAsync();
        Assert.Equal(identityHistory, (await identity.Database.GetAppliedMigrationsAsync()).ToArray());
        Assert.Equal(domainHistory, (await domain.Database.GetAppliedMigrationsAsync()).ToArray());
        Assert.Equal(populated, await domain.Database.SqlQueryRaw<bool>(
            "SELECT to_regclass('public.\"SkuMappings\"') IS NOT NULL AS \"Value\"").SingleAsync());

        if (populated)
        {
            Assert.Equal(domainBefore, await ReadDomainAsync(domain));
            Assert.Equal(2, await domain.SkuMappings.CountAsync(x => x.ShopifySku == "synthetic-shopify"));
            await using var constraintCheck = new DealerSyncDbContext(domainOptions);
            constraintCheck.SkuMappings.Add(new SkuMapping
            {
                LightspeedPartNumber = "synthetic-part-a", ShopifySku = "OTHER-SYNTHETIC-SKU"
            });
            var error = await Assert.ThrowsAsync<DbUpdateException>(() => constraintCheck.SaveChangesAsync());
            Assert.Equal(PostgresErrorCodes.UniqueViolation, Assert.IsType<PostgresException>(error.InnerException).SqlState);
        }
    }

    private static async Task AssertStoresAsync(ServiceProvider services)
    {
        var password = $"Synthetic!9-{Guid.NewGuid():N}";
        Guid id;
        await using (var scope = services.CreateAsyncScope())
        {
            var users = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
            var roles = scope.ServiceProvider.GetRequiredService<RoleManager<IdentityRole<Guid>>>();
            var user = new IdentityUser<Guid> {UserName = "SyntheticStaff"};
            Assert.True((await users.CreateAsync(user, password)).Succeeded);
            id = user.Id;
            Assert.NotEqual(Guid.Empty, id);
            Assert.True((await roles.CreateAsync(new IdentityRole<Guid>("SyntheticRole"))).Succeeded);
            Assert.True((await users.AddToRoleAsync(user, "SyntheticRole")).Succeeded);
            var duplicate = await users.CreateAsync(new IdentityUser<Guid> {UserName = "syntheticstaff"}, password);
            Assert.Contains(duplicate.Errors, error => error.Code == "DuplicateUserName");
        }

        await using var readScope = services.CreateAsyncScope();
        var persistedUsers = readScope.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
        var persisted = Assert.IsType<IdentityUser<Guid>>(await persistedUsers.FindByNameAsync("SYNTHETICSTAFF"));
        Assert.Equal(id, persisted.Id);
        Assert.Null(persisted.Email);
        Assert.False(string.IsNullOrWhiteSpace(persisted.PasswordHash));
        Assert.True(persisted.PasswordHash != password);
        Assert.True(await persistedUsers.CheckPasswordAsync(persisted, password));
        Assert.False(await persistedUsers.CheckPasswordAsync(persisted, password + "-wrong"));
        Assert.True(await persistedUsers.IsInRoleAsync(persisted, "SyntheticRole"));

        // Bypass manager validation to check the database's normalized username constraint too.
        var identity = readScope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>();
        identity.Users.Add(new IdentityUser<Guid>
        {
            UserName = "syntheticstaff", NormalizedUserName = persisted.NormalizedUserName,
        });
        var error = await Assert.ThrowsAsync<DbUpdateException>(() => identity.SaveChangesAsync());
        Assert.Equal(PostgresErrorCodes.UniqueViolation, Assert.IsType<PostgresException>(error.InnerException).SqlState);
    }

    private static async Task SeedDomainAsync(DealerSyncDbContext context)
    {
        var timestamp = new DateTime(2026, 10, 1, 12, 0, 0, DateTimeKind.Utc);
        context.SkuMappings.AddRange(
            new SkuMapping {LightspeedPartNumber = "SYNTHETIC-PART-A", ShopifySku = "SYNTHETIC-SHOPIFY",
                IsVerified = true, CreatedAt = timestamp, UpdatedAt = timestamp.AddDays(1)},
            new SkuMapping {LightspeedPartNumber = "SYNTHETIC-PART-B", ShopifySku = "synthetic-shopify",
                IsVerified = false, CreatedAt = timestamp.AddHours(1), UpdatedAt = timestamp.AddDays(2)});
        context.ReconciliationRuns.Add(new ReconciliationRun
        {
            CreatedAt = timestamp, LightspeedItemCount = 7, ShopifyItemCount = 6,
            ExactMatches = 1, VerifiedMatches = 2, NormalizedMatches = 1, Unmatched = 2,
            InventoryDifferences = 3, InventoryUpdatesGenerated = 2, NegativeQuantitiesExcluded = 1,
            NormalizedUpdatesExcluded = 1, ShopifyCoverage = 0.5,
        });
        await context.SaveChangesAsync();
    }

    private static async Task<string> ReadDomainAsync(DealerSyncDbContext context) =>
        JsonSerializer.Serialize(new
        {
            Mappings = await context.SkuMappings.AsNoTracking().OrderBy(x => x.Id).ToListAsync(),
            Runs = await context.ReconciliationRuns.AsNoTracking().OrderBy(x => x.Id).ToListAsync(),
        });
}
