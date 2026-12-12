using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;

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
        // The standard Identity store updates the whole user, including shadow properties.
        // Only the explicit account lifecycle operation may change this column.
        builder.Entity<IdentityUser<Guid>>().Property<DateTimeOffset?>("DisabledAt")
            .Metadata.SetAfterSaveBehavior(PropertySaveBehavior.Ignore);
        builder.Entity<StaffSession>(session =>
        {
            session.ToTable("StaffSessions");
            session.HasKey(x => x.IdDigest);
            session.Property(x => x.IdDigest).HasMaxLength(64);
            session.HasOne(x => x.User).WithMany().HasForeignKey(x => x.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });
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
