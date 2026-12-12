using System.Security.Claims;
using DealerSync.Api.Security;
using DealerSync.Infrastructure.Persistence;
using DealerSync.Infrastructure.Persistence.Identity;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;

namespace DealerSync.Tests.Api;

public sealed class SessionApiFactory : WebApplicationFactory<Program>, IAsyncLifetime
{
    private readonly DealerSync.Tests.Fixtures.DealerSyncApiFactory domain = new();
    internal string Connection => domain.TestConnectionString;

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Testing");
        builder.UseSetting("ConnectionStrings:DefaultConnection",
            "Host=127.0.0.1;Port=1;Database=security_unused;Username=test;Password=test;Timeout=1");
        builder.ConfigureTestServices(services =>
        {
            services.AddDataProtection().UseEphemeralDataProtectionProvider();
            services.RemoveAll<DbContextOptions<DealerSyncIdentityDbContext>>();
            services.RemoveAll<Microsoft.EntityFrameworkCore.Infrastructure.IDbContextOptionsConfiguration<DealerSyncIdentityDbContext>>();
            services.AddDealerSyncIdentityPersistence(Connection);
        });
    }

    public async Task InitializeAsync()
    {
        try
        {
            await domain.InitializeAsync();
            await using var scope = Services.CreateAsyncScope();
            await scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>().Database.MigrateAsync();
        }
        catch
        {
            await ((IAsyncLifetime)this).DisposeAsync();
            throw;
        }
    }

    async Task IAsyncLifetime.DisposeAsync()
    {
        try
        {
            await DisposeAsync();
        }
        finally
        {
            await ((IAsyncLifetime)domain).DisposeAsync();
        }
    }

    internal async Task<(Guid Id, string Stamp)> CreateUserAsync()
    {
        await using var scope = Services.CreateAsyncScope();
        var manager = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
        var user = new IdentityUser<Guid> { UserName = "SyntheticStaff-" + Guid.NewGuid().ToString("N") };
        Assert.True((await manager.CreateAsync(user, "synthetic session passphrase")).Succeeded);
        return (user.Id, user.SecurityStamp!);
    }

    internal async Task<(string Cookie, StaffSessionStore.IssuedSession Session, Guid UserId)> CreateSessionAsync(
        WebApplicationFactory<Program> factory, (Guid Id, string Stamp)? existing = null)
    {
        var account = existing ?? await CreateUserAsync();
        await using var scope = factory.Services.CreateAsyncScope();
        var store = scope.ServiceProvider.GetRequiredService<StaffSessionStore>();
        var session = await store.CreateForVerifiedAccountAsync(account.Id, account.Stamp);
        Assert.NotNull(session);
        return (Protect(factory, account.Id, session.Id, session.ExpiresAt), session, account.Id);
    }

    internal static string Protect(WebApplicationFactory<Program> factory, Guid userId, string? id, DateTimeOffset expiry,
        bool persistent = false)
    {
        var identity = new ClaimsIdentity([new(ClaimTypes.NameIdentifier, userId.ToString())], ApiSecurity.Scheme);
        if (id is not null) identity.AddClaim(new Claim(SessionBoundary.SessionClaim, id));
        var format = factory.Services.GetRequiredService<IOptionsMonitor<CookieAuthenticationOptions>>()
            .Get(ApiSecurity.Scheme).TicketDataFormat;
        var ticket = new AuthenticationTicket(new ClaimsPrincipal(identity),
            new AuthenticationProperties { ExpiresUtc = expiry, IsPersistent = persistent }, ApiSecurity.Scheme);
        return ApiSecurity.SessionCookie + "=" + format.Protect(ticket);
    }
}
