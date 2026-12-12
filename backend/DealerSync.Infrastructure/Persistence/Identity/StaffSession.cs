using Microsoft.AspNetCore.Identity;

namespace DealerSync.Infrastructure.Persistence.Identity;

internal sealed class StaffSession
{
    public required string IdDigest { get; init; }
    public Guid UserId { get; init; }
    public IdentityUser<Guid> User { get; init; } = null!;
    public DateTimeOffset CreatedAt { get; init; }
    public DateTimeOffset LastActivityAt { get; set; }
    public DateTimeOffset AbsoluteExpiresAt { get; init; }
    public DateTimeOffset? RevokedAt { get; set; }
    public required string SecurityStamp { get; init; }
}
