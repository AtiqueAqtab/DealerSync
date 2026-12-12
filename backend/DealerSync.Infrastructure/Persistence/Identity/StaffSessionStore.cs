using System.Security.Cryptography;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace DealerSync.Infrastructure.Persistence.Identity;

public sealed class StaffSessionStore(
    DealerSyncIdentityDbContext database, TimeProvider clock, IOptions<StaffSessionPolicy> policy)
{
    public sealed class IssuedSession
    {
        internal IssuedSession(string id, DateTimeOffset issuedAt, DateTimeOffset expiresAt)
        {
            Id = id;
            IssuedAt = issuedAt;
            ExpiresAt = expiresAt;
        }

        public string Id { get; }
        public DateTimeOffset IssuedAt { get; }
        public DateTimeOffset ExpiresAt { get; }
    }

    private DbSet<StaffSession> Sessions => database.Set<StaffSession>();

    // The caller must have already verified credentials and login eligibility. The stamp
    // pins issuance to that verification, even if password recovery races with this call.
    public async Task<IssuedSession?> CreateForVerifiedAccountAsync(Guid userId, string verifiedStamp,
        CancellationToken cancellationToken = default)
    {
        await using var transaction = await database.Database.BeginTransactionAsync(cancellationToken);
        await LockAccountAsync(userId, cancellationToken);
        var eligible = await database.Users.AsNoTracking().AnyAsync(user => user.Id == userId &&
            EF.Property<DateTimeOffset?>(user, "DisabledAt") == null && user.SecurityStamp == verifiedStamp,
            cancellationToken);
        if (!eligible || string.IsNullOrEmpty(verifiedStamp)) return null;

        var session = await InsertAsync(userId, verifiedStamp, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return session;
    }

    internal async Task<IssuedSession> InsertAsync(Guid userId, string verifiedStamp, CancellationToken cancellationToken)
    {
        var id = RandomNumberGenerator.GetHexString(64, lowercase: true);
        var now = clock.GetUtcNow();
        // PostgreSQL timestamps have microsecond precision.
        now = now.AddTicks(-(now.Ticks % 10));
        var lifetime = policy.Value.AbsoluteLifetime;
        var expiresAt = now + lifetime.Add(TimeSpan.FromTicks(-(lifetime.Ticks % 10)));
        Sessions.Add(new StaffSession
        {
            IdDigest = Digest(id)!, UserId = userId, CreatedAt = now, LastActivityAt = now,
            AbsoluteExpiresAt = expiresAt, SecurityStamp = verifiedStamp
        });
        await database.SaveChangesAsync(cancellationToken);
        return new IssuedSession(id, now, expiresAt);
    }

    public async Task<bool> ValidateAsync(Guid userId, string id, DateTimeOffset ticketExpiresAt,
        CancellationToken cancellationToken = default) =>
        await ReadStatusAsync(userId, id, ticketExpiresAt, cancellationToken) is not null;

    public sealed record SessionStatus(string Username, DateTimeOffset IdleExpiresAt, DateTimeOffset AbsoluteExpiresAt);

    public async Task<SessionStatus?> ReadStatusAsync(Guid userId, string id, DateTimeOffset ticketExpiresAt,
        CancellationToken cancellationToken = default)
    {
        var digest = Digest(id);
        if (digest is null) return null;

        var session = await EligibleSessions(userId, digest, ticketExpiresAt)
            .Select(row => new { row.LastActivityAt, row.AbsoluteExpiresAt, row.User.UserName }).SingleOrDefaultAsync(cancellationToken);
        // Sample time after the read so a slow query cannot authorize an already expired response.
        var now = clock.GetUtcNow();
        if (session?.UserName is not { } username || ticketExpiresAt <= now || session.AbsoluteExpiresAt <= now)
            return null;

        var idleExpiresAt = session.LastActivityAt + policy.Value.IdleTimeout;
        return idleExpiresAt > now
            ? new SessionStatus(username, idleExpiresAt < ticketExpiresAt ? idleExpiresAt : ticketExpiresAt,
                session.AbsoluteExpiresAt)
            : null;
    }

    public async Task<bool> RecordActivityAsync(Guid userId, string id, DateTimeOffset ticketExpiresAt,
        CancellationToken cancellationToken = default)
    {
        var digest = Digest(id);
        if (digest is null) return false;
        var admittedAt = clock.GetUtcNow();
        await using var transaction = await database.Database.BeginTransactionAsync(cancellationToken);
        await LockAccountAsync(userId, cancellationToken);
        // Check current time after waiting for another writer. GREATEST semantics preserve a
        // newer activity timestamp when requests acquire the lock in a different order.
        var now = clock.GetUtcNow();
        var idleCutoff = now - policy.Value.IdleTimeout;
        var updated = await EligibleSessions(userId, digest, ticketExpiresAt)
            .Where(session => ticketExpiresAt > now && session.AbsoluteExpiresAt > now && session.LastActivityAt > idleCutoff)
            .ExecuteUpdateAsync(set => set.SetProperty(session => session.LastActivityAt,
                session => session.LastActivityAt < admittedAt ? admittedAt : session.LastActivityAt), cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return updated == 1;
    }

    public async Task RevokeAsync(Guid userId, string id, CancellationToken cancellationToken = default)
    {
        var digest = Digest(id);
        if (digest is not null)
            await RevokeAsync(userId, Sessions.Where(session => session.IdDigest == digest), cancellationToken);
    }

    public Task RevokeAllAsync(Guid userId, CancellationToken cancellationToken = default) =>
        RevokeAsync(userId, Sessions, cancellationToken);

    public async Task DisableAccountAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        await using var transaction = await database.Database.BeginTransactionAsync(cancellationToken);
        await LockAccountAsync(userId, cancellationToken);
        var now = clock.GetUtcNow();
        var concurrencyStamp = Guid.NewGuid().ToString();
        var securityStamp = Guid.NewGuid().ToString();
        await database.Users.Where(user => user.Id == userId && EF.Property<DateTimeOffset?>(user, "DisabledAt") == null)
            .ExecuteUpdateAsync(set => set
                .SetProperty(user => EF.Property<DateTimeOffset?>(user, "DisabledAt"), now)
                .SetProperty(user => user.ConcurrencyStamp, concurrencyStamp)
                .SetProperty(user => user.SecurityStamp, securityStamp), cancellationToken);
        await MarkRevokedAsync(userId, Sessions, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    private async Task RevokeAsync(Guid userId, IQueryable<StaffSession> sessions, CancellationToken cancellationToken)
    {
        await using var transaction = await database.Database.BeginTransactionAsync(cancellationToken);
        await LockAccountAsync(userId, cancellationToken);
        await MarkRevokedAsync(userId, sessions, clock.GetUtcNow(), cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    private Task MarkRevokedAsync(Guid userId, IQueryable<StaffSession> sessions, DateTimeOffset now,
        CancellationToken cancellationToken) =>
        sessions.Where(session => session.UserId == userId && session.RevokedAt == null)
            .ExecuteUpdateAsync(set => set.SetProperty(session => session.RevokedAt, now), cancellationToken);

    private IQueryable<StaffSession> EligibleSessions(Guid userId, string digest, DateTimeOffset ticketExpiresAt) =>
        Sessions.AsNoTracking().Where(session => session.IdDigest == digest && session.UserId == userId &&
            session.RevokedAt == null && session.AbsoluteExpiresAt >= ticketExpiresAt &&
            EF.Property<DateTimeOffset?>(session.User, "DisabledAt") == null &&
            session.User.SecurityStamp == session.SecurityStamp);

    internal Task LockAccountAsync(Guid userId, CancellationToken cancellationToken) =>
        database.Database.SqlQuery<Guid>(
            $"""SELECT "Id" AS "Value" FROM identity."AspNetUsers" WHERE "Id" = {userId} FOR UPDATE""")
            .ToListAsync(cancellationToken);

    private static string? Digest(string id)
    {
        if (id.Length != 64 || id.Any(character => character is not (>= '0' and <= '9' or >= 'a' and <= 'f')))
            return null;
        return Convert.ToHexString(SHA256.HashData(Convert.FromHexString(id)));
    }
}
