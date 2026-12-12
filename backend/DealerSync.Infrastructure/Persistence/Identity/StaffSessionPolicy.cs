namespace DealerSync.Infrastructure.Persistence.Identity;

public sealed class StaffSessionPolicy
{
    public TimeSpan IdleTimeout { get; init; } = TimeSpan.FromMinutes(30);
    public TimeSpan AbsoluteLifetime { get; init; } = TimeSpan.FromHours(12);
}
