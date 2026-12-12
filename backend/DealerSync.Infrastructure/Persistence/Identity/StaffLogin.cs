using System.Security.Cryptography;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace DealerSync.Infrastructure.Persistence.Identity;

public sealed class StaffLogin(
    DealerSyncIdentityDbContext database, UserManager<IdentityUser<Guid>> users,
    StaffSessionStore sessions, TimeProvider clock, DummyPassword dummy)
{
    public const int FailedAttemptLimit = 5;
    public static readonly TimeSpan LockoutDuration = TimeSpan.FromMinutes(15);

    public sealed record Result(Guid UserId, string Username, StaffSessionStore.IssuedSession Session);

    public async Task<Result?> AuthenticateAsync(string username, string password, CancellationToken cancellationToken)
    {
        var normalized = users.NormalizeName(username);
        var snapshot = await database.Users.AsNoTracking().SingleOrDefaultAsync(
            user => user.NormalizedUserName == normalized, cancellationToken);

        // PasswordHasher is read-only. UserManager.CheckPasswordAsync may transparently write a rehash.
        if (snapshot?.PasswordHash is not { } hash || string.IsNullOrEmpty(snapshot.SecurityStamp))
        {
            users.PasswordHasher.VerifyHashedPassword(dummy.User, dummy.Hash, password);
            return null;
        }

        var verification = users.PasswordHasher.VerifyHashedPassword(snapshot, hash, password);
        await using var transaction = await database.Database.BeginTransactionAsync(cancellationToken);
        await sessions.LockAccountAsync(snapshot.Id, cancellationToken);

        var user = await database.Users.SingleOrDefaultAsync(account => account.Id == snapshot.Id &&
            account.NormalizedUserName == normalized && EF.Property<DateTimeOffset?>(account, "DisabledAt") == null,
            cancellationToken);
        var now = clock.GetUtcNow();
        if (user is null || user.SecurityStamp != snapshot.SecurityStamp || user.PasswordHash != hash ||
            user.LockoutEnd > now || user.TwoFactorEnabled)
            return null;

        // Identity stores these fields. Evaluate the deadline with the application's clock.
        // Enable lockout on existing accounts as well as new ones.
        user.LockoutEnabled = true;
        if (user.LockoutEnd is not null)
        {
            user.LockoutEnd = null;
            user.AccessFailedCount = 0;
        }

        if (verification == PasswordVerificationResult.Failed)
        {
            if (++user.AccessFailedCount >= FailedAttemptLimit)
            {
                user.AccessFailedCount = 0;
                user.LockoutEnd = now + LockoutDuration;
            }
            await SaveUserAsync(user);
            await transaction.CommitAsync(cancellationToken);
            return null;
        }

        user.AccessFailedCount = 0;
        if (verification == PasswordVerificationResult.SuccessRehashNeeded)
            user.PasswordHash = users.PasswordHasher.HashPassword(user, password);
        await SaveUserAsync(user);

        var session = await sessions.InsertAsync(user.Id, user.SecurityStamp!, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return new Result(user.Id, user.UserName!, session);
    }

    private async Task SaveUserAsync(IdentityUser<Guid> user)
    {
        if (!(await users.UpdateAsync(user)).Succeeded)
            throw new InvalidOperationException("Identity could not persist the login operation.");
    }
}

public sealed class DummyPassword
{
    internal IdentityUser<Guid> User { get; } = new();
    internal string Hash { get; }

    public DummyPassword(IPasswordHasher<IdentityUser<Guid>> hasher) =>
        Hash = hasher.HashPassword(User, Convert.ToHexString(RandomNumberGenerator.GetBytes(32)));
}
