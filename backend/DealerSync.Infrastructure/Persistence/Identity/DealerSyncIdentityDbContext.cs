using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;

namespace DealerSync.Infrastructure.Persistence.Identity;

public sealed class DealerSyncIdentityDbContext(
    DbContextOptions<DealerSyncIdentityDbContext> options)
    : IdentityDbContext<IdentityUser<Guid>, IdentityRole<Guid>, Guid>(options)
{
    internal const string Schema = "identity";

    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);
        builder.HasDefaultSchema(Schema);
        builder.Entity<AdministratorBootstrapMarker>(marker =>
        {
            marker.ToTable("AdministratorBootstrap", table =>
                table.HasCheckConstraint("CK_AdministratorBootstrap_Singleton", "\"Id\" = 1"));
            marker.Property(x => x.Id).ValueGeneratedNever();
        });
    }
}

internal sealed class AdministratorBootstrapMarker
{
    public int Id { get; set; }
}
