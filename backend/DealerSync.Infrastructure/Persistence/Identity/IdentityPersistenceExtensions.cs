using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace DealerSync.Infrastructure.Persistence.Identity;

public static class IdentityPersistenceExtensions
{
    public static IServiceCollection AddDealerSyncIdentityPersistence(
        this IServiceCollection services, string connectionString)
    {
        services.AddDbContext<DealerSyncIdentityDbContext>(options =>
            options.UseNpgsql(connectionString, postgres =>
                postgres.MigrationsHistoryTable("__EFMigrationsHistory", DealerSyncIdentityDbContext.Schema)));

        services.AddIdentityCore<IdentityUser<Guid>>(options => options.User.RequireUniqueEmail = false)
            .AddRoles<IdentityRole<Guid>>()
            .AddEntityFrameworkStores<DealerSyncIdentityDbContext>();

        return services;
    }
}
