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

        services.AddIdentityCore<IdentityUser<Guid>>(options =>
            {
                options.User.RequireUniqueEmail = false;
                options.Password.RequiredLength = 15;
                options.Password.RequiredUniqueChars = 1;
                options.Password.RequireDigit = false;
                options.Password.RequireLowercase = false;
                options.Password.RequireUppercase = false;
                options.Password.RequireNonAlphanumeric = false;
            })
            .AddRoles<IdentityRole<Guid>>()
            .AddEntityFrameworkStores<DealerSyncIdentityDbContext>();

        services.AddScoped<AdministratorBootstrap>();

        return services;
    }
}
