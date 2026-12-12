using System.Data.Common;
using System.Net.Http.Json;
using System.Text.Json;
using DealerSync.Api.Security;
using DealerSync.Infrastructure.Persistence;
using DealerSync.Infrastructure.Persistence.Identity;
using DealerSync.Tests.Logging;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace DealerSync.Tests.Api;

public class StaffSessionTests(SessionApiFactory database) : IClassFixture<SessionApiFactory>
{
    private static readonly DateTimeOffset Start = new(2026, 10, 1, 12, 0, 0, TimeSpan.Zero);
    private const string Status = "/api/reconciliation/status";
    private const string Verify = "/api/sku-mappings/00000000-0000-0000-0000-000000000001/verify";
    private const string Secret = "SYNTHETIC-SESSION-FAULT";

    private WebApplicationFactory<Program> Host(TestClock clock, DbCommandInterceptor? fault = null,
        bool useDomain = false, LogCapture? logs = null, Action<IServiceCollection>? configure = null) =>
        database.WithWebHostBuilder(builder =>
        {
            if (logs is not null)
                builder.ConfigureLogging(logging => logging.AddFilter("", LogLevel.Trace).AddProvider(logs));
            builder.ConfigureTestServices(services =>
            {
                services.AddSingleton<TimeProvider>(clock);
                if (fault is not null)
                    services.ConfigureDbContext<DealerSyncIdentityDbContext>(options => options.AddInterceptors(fault));
                if (useDomain)
                    services.ConfigureDbContext<DealerSyncDbContext>(options => options.UseNpgsql(database.Connection));
                configure?.Invoke(services);
            });
        });

    private static HttpClient Client(WebApplicationFactory<Program> host) =>
        host.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false, HandleCookies = false
        });

    [Theory]
    [InlineData("missing")]
    [InlineData("malformed")]
    [InlineData("unknown")]
    [InlineData("mismatch")]
    [InlineData("longer-ticket")]
    [InlineData("persistent-ticket")]
    [InlineData("revoked")]
    [InlineData("disabled")]
    [InlineData("changed stamp")]
    public async Task InvalidSessionIsRejectedWithoutClearingCookie(string reason)
    {
        using var host = Host(new TestClock());
        using var client = Client(host);
        var (cookie, session, userId) = await database.CreateSessionAsync(host);
        using var initial = await Send(client, HttpMethod.Get, Status, cookie);
        Assert.Equal(200, (int)initial.StatusCode);
        switch (reason)
        {
            case "missing": cookie = SessionApiFactory.Protect(host, userId, null, session.ExpiresAt); break;
            case "malformed": cookie = SessionApiFactory.Protect(host, userId, Secret, session.ExpiresAt); break;
            case "unknown": cookie = SessionApiFactory.Protect(host, userId, new string('a', 64), session.ExpiresAt); break;
            case "mismatch": cookie = SessionApiFactory.Protect(host, (await database.CreateUserAsync()).Id, session.Id, session.ExpiresAt); break;
            case "longer-ticket": cookie = SessionApiFactory.Protect(host, userId, session.Id, session.ExpiresAt.AddSeconds(1)); break;
            case "persistent-ticket": cookie = SessionApiFactory.Protect(host, userId, session.Id, session.ExpiresAt, true); break;
            default: await Invalidate(host, reason, userId, session); break;
        }

        using var response = await Send(client, HttpMethod.Get, Status, cookie);
        await AssertError(response, 401, "authentication_required");
        Assert.False(response.Headers.Contains("Set-Cookie"));
    }

    [Fact]
    public async Task ExpiryIsStrictAndOnlyInteractiveActivityRenewsIdleTime()
    {
        var clock = new TestClock();
        using var host = Host(clock, useDomain: true);
        using var client = Client(host);
        var (cookie, session, _) = await database.CreateSessionAsync(host);
        Assert.Equal(Start.AddHours(12), session.ExpiresAt);

        clock.Now = Start.AddMinutes(30).AddSeconds(-1);
        using var passive = await Send(client, HttpMethod.Get, Status, cookie);
        Assert.Equal(200, (int)passive.StatusCode);
        clock.Now = Start.AddMinutes(30);
        using var idle = await Send(client, HttpMethod.Get, Status, cookie);
        await AssertError(idle, 401, "authentication_required");

        clock.Now = Start;
        cookie = (await database.CreateSessionAsync(host)).Cookie;
        for (var minute = 29; minute < 720; minute += 29)
        {
            clock.Now = Start.AddMinutes(minute);
            using var active = await Send(client, HttpMethod.Get, "/api/sku-mappings", cookie);
            Assert.Equal(200, (int)active.StatusCode);
        }

        clock.Now = Start.AddHours(12).AddSeconds(-1);
        using var before = await Send(client, HttpMethod.Get, Status, cookie);
        Assert.Equal(200, (int)before.StatusCode);
        clock.Now = Start.AddHours(12);
        using var expired = await Send(client, HttpMethod.Get, Status, cookie);
        await AssertError(expired, 401, "authentication_required");
    }

    [Fact]
    public async Task SessionsAreIndependentlyRevocableAndAccountRevocationInvalidatesEverySession()
    {
        using var host = Host(new TestClock());
        using var client = Client(host);
        var account = await database.CreateUserAsync();
        var first = await database.CreateSessionAsync(host, account);
        var second = await database.CreateSessionAsync(host, account);
        Assert.NotEqual(first.Session.Id, second.Session.Id);
        await Invalidate(host, "revoked", account.Id, first.Session);
        using var revoked = await Send(client, HttpMethod.Get, Status, first.Cookie);
        await AssertError(revoked, 401, "authentication_required");
        using var valid = await Send(client, HttpMethod.Get, Status, second.Cookie);
        Assert.Equal(200, (int)valid.StatusCode);
        var third = await database.CreateSessionAsync(host, account);
        await using (var scope = host.Services.CreateAsyncScope())
            await scope.ServiceProvider.GetRequiredService<StaffSessionStore>().RevokeAllAsync(account.Id);
        foreach (var session in new[] { second, third })
        {
            using var response = await Send(client, HttpMethod.Get, Status, session.Cookie);
            await AssertError(response, 401, "authentication_required");
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task StaleIdentityUpdateCannotUndoDisablement(bool detached)
    {
        using var host = Host(new TestClock());
        using var client = Client(host);
        var account = await database.CreateUserAsync();
        var existing = await database.CreateSessionAsync(host, account);

        await using var scopeA = host.Services.CreateAsyncScope();
        var users = scopeA.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
        var stale = (await users.FindByIdAsync(account.Id.ToString()))!;
        Assert.NotNull(stale);
        if (detached)
            scopeA.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>().Entry(stale).State = EntityState.Detached;

        await using (var scopeB = host.Services.CreateAsyncScope())
            await scopeB.ServiceProvider.GetRequiredService<StaffSessionStore>().DisableAccountAsync(account.Id);

        var result = await WriteFailedAttemptAsync(scopeA.ServiceProvider, users, stale, detached);

        await using var readScope = host.Services.CreateAsyncScope();
        var state = await ReadAccount(host, account.Id);
        using var denied = await Send(client, HttpMethod.Get, Status, existing.Cookie);
        await AssertError(denied, 401, "authentication_required");
        var store = readScope.ServiceProvider.GetRequiredService<StaffSessionStore>();
        var issued = await store.CreateForVerifiedAccountAsync(account.Id, state.SecurityStamp!);
        Assert.True(state.DisabledAt == Start && issued is null,
            $"Identity update succeeded: {result.Succeeded}. Disablement preserved: {state.DisabledAt == Start}. Issuance blocked: {issued is null}.");
        Assert.Contains(result.Errors, error => error.Code == "ConcurrencyFailure");
        Assert.Equal(Start, await ReadRevocation(host, account.Id));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task OrdinaryUpdateToDisabledAccountPreservesDisablement(bool detached)
    {
        using var host = Host(new TestClock());
        var account = await database.CreateUserAsync();
        await using (var scope = host.Services.CreateAsyncScope())
            await scope.ServiceProvider.GetRequiredService<StaffSessionStore>().DisableAccountAsync(account.Id);

        await using (var scope = host.Services.CreateAsyncScope())
        {
            var users = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
            var user = (await users.FindByIdAsync(account.Id.ToString()))!;
            Assert.NotNull(user);
            if (detached)
                scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>().Entry(user).State = EntityState.Detached;
            Assert.True((await WriteFailedAttemptAsync(scope.ServiceProvider, users, user, detached)).Succeeded);
        }

        var state = await ReadAccount(host, account.Id);
        Assert.Equal(Start, state.DisabledAt);
        Assert.Equal(1, state.AccessFailedCount);
        await using var readScope = host.Services.CreateAsyncScope();
        var store = readScope.ServiceProvider.GetRequiredService<StaffSessionStore>();
        Assert.Null(await store.CreateForVerifiedAccountAsync(account.Id, state.SecurityStamp));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ConcurrentIssuanceLeavesNoValidSessionAfterDisablement(bool issuanceWaits)
    {
        var barrier = new SessionCommandBarrier("FOR UPDATE", 1);
        using var host = Host(new TestClock(), barrier);
        var account = await database.CreateUserAsync();
        await using var first = host.Services.CreateAsyncScope();
        await using var second = host.Services.CreateAsyncScope();
        var issuer = first.ServiceProvider.GetRequiredService<StaffSessionStore>();
        var disabler = second.ServiceProvider.GetRequiredService<StaffSessionStore>();
        barrier.Arm();
        StaffSessionStore.IssuedSession? issued = null;
        Task waiting = issuanceWaits
            ? issuer.CreateForVerifiedAccountAsync(account.Id, account.Stamp)
            : disabler.DisableAccountAsync(account.Id);
        try
        {
            await barrier.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
            if (issuanceWaits)
                await disabler.DisableAccountAsync(account.Id);
            else
                issued = await issuer.CreateForVerifiedAccountAsync(account.Id, account.Stamp);
        }
        finally
        {
            barrier.Release.TrySetResult();
        }

        await waiting;
        if (issuanceWaits)
            Assert.Null(await (Task<StaffSessionStore.IssuedSession?>)waiting);
        else
        {
            Assert.NotNull(issued);
            Assert.False(await issuer.ValidateAsync(account.Id, issued.Id, issued.ExpiresAt));
            Assert.NotNull(await ReadRevocation(host, account.Id));
        }
        Assert.Equal(Start, (await ReadAccount(host, account.Id)).DisabledAt);
    }

    [Fact]
    public async Task SecurityStampChangeRejectsEarlierCredentialVerification()
    {
        using var host = Host(new TestClock());
        var account = await database.CreateUserAsync();
        await using (var scope = host.Services.CreateAsyncScope())
        {
            var users = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
            var user = (await users.FindByIdAsync(account.Id.ToString()))!;
            Assert.True((await users.UpdateSecurityStampAsync(user)).Succeeded);
        }

        await using var readScope = host.Services.CreateAsyncScope();
        var store = readScope.ServiceProvider.GetRequiredService<StaffSessionStore>();
        Assert.Null(await store.CreateForVerifiedAccountAsync(account.Id, account.Stamp));
        var state = await ReadAccount(host, account.Id);
        Assert.Null(state.DisabledAt);
        Assert.NotNull(await store.CreateForVerifiedAccountAsync(account.Id, state.SecurityStamp));
    }

    private static Task<IdentityResult> WriteFailedAttemptAsync(IServiceProvider services,
        UserManager<IdentityUser<Guid>> manager, IdentityUser<Guid> user, bool detached)
    {
        if (!detached) return manager.AccessFailedAsync(user);

        // Call the same standard EF store directly. UserManager validation can load a
        // second tracked instance by username before the store attaches a detached user.
        user.AccessFailedCount++;
        return services.GetRequiredService<IUserStore<IdentityUser<Guid>>>()
            .UpdateAsync(user, CancellationToken.None);
    }

    private static async Task<(DateTimeOffset? DisabledAt, string SecurityStamp, string ConcurrencyStamp, int AccessFailedCount)>
        ReadAccount(WebApplicationFactory<Program> host, Guid id)
    {
        await using var scope = host.Services.CreateAsyncScope();
        var identity = scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>();
        var user = await identity.Users.Where(user => user.Id == id)
            .Select(user => new { DisabledAt = EF.Property<DateTimeOffset?>(user, "DisabledAt"),
                user.SecurityStamp, user.ConcurrencyStamp, user.AccessFailedCount }).SingleAsync();
        return (user.DisabledAt, user.SecurityStamp!, user.ConcurrencyStamp!, user.AccessFailedCount);
    }

    private static async Task<DateTimeOffset?> ReadRevocation(WebApplicationFactory<Program> host, Guid id)
    {
        await using var scope = host.Services.CreateAsyncScope();
        var identity = scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>();
        return await identity.Database.SqlQuery<DateTimeOffset?>(
            $"""SELECT "RevokedAt" AS "Value" FROM identity."StaffSessions" WHERE "UserId" = {id}""").SingleAsync();
    }

    [Fact]
    public async Task DisablingAccountRevokesSessionsAndPreventsIssuance()
    {
        var clock = new TestClock();
        using var host = Host(clock);
        using var client = Client(host);
        var account = await database.CreateUserAsync();
        var first = await database.CreateSessionAsync(host, account);
        var second = await database.CreateSessionAsync(host, account);
        await using var scope = host.Services.CreateAsyncScope();
        var store = scope.ServiceProvider.GetRequiredService<StaffSessionStore>();
        await store.DisableAccountAsync(account.Id);
        var disabled = await ReadAccount(host, account.Id);
        Assert.NotEqual(account.Stamp, disabled.SecurityStamp);
        clock.Now = Start.AddMinutes(1);
        await store.DisableAccountAsync(account.Id);
        Assert.Equal(disabled, await ReadAccount(host, account.Id));
        Assert.Null(await store.CreateForVerifiedAccountAsync(account.Id, disabled.SecurityStamp));

        // Simulate a future reviewed re-enable operation. Old sessions remain revoked.
        var identity = scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>();
        await identity.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE identity."AspNetUsers" SET "DisabledAt" = NULL WHERE "Id" = {account.Id}
            """);
        foreach (var session in new[] { first, second })
        {
            using var response = await Send(client, HttpMethod.Get, Status, session.Cookie);
            await AssertError(response, 401, "authentication_required");
        }

        Assert.Null(await store.CreateForVerifiedAccountAsync(account.Id, account.Stamp));
        var fresh = await database.CreateSessionAsync(host, (account.Id, disabled.SecurityStamp));
        using var allowed = await Send(client, HttpMethod.Get, Status, fresh.Cookie);
        Assert.Equal(200, (int)allowed.StatusCode);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ActivityAndRevocationHandleOutOfOrderWriters(bool revoke)
    {
        var clock = new TestClock();
        var barrier = new SessionCommandBarrier("FOR UPDATE", 1);
        using var host = Host(clock, barrier);
        var (_, session, userId) = await database.CreateSessionAsync(host);
        await using var oldScope = host.Services.CreateAsyncScope();
        var oldStore = oldScope.ServiceProvider.GetRequiredService<StaffSessionStore>();
        // Use a separate host scope with the same controlled clock and a barrier that only blocks once.
        await using var concurrentScope = host.Services.CreateAsyncScope();
        var concurrentStore = concurrentScope.ServiceProvider.GetRequiredService<StaffSessionStore>();
        clock.Now = Start.AddMinutes(5);
        barrier.Arm();
        var earlier = oldStore.RecordActivityAsync(userId, session.Id, session.ExpiresAt);
        try
        {
            await barrier.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
            clock.Now = Start.AddMinutes(10);
            if (revoke) await concurrentStore.RevokeAsync(userId, session.Id);
            else Assert.True(await concurrentStore.RecordActivityAsync(userId, session.Id, session.ExpiresAt));
        }
        finally
        {
            barrier.Release.TrySetResult();
        }

        Assert.Equal(!revoke, await earlier);
        clock.Now = Start.AddMinutes(39);
        Assert.Equal(!revoke, await concurrentStore.ValidateAsync(userId, session.Id, session.ExpiresAt));
        clock.Now = Start.AddMinutes(40);
        Assert.False(await concurrentStore.ValidateAsync(userId, session.Id, session.ExpiresAt));
    }

    [Fact]
    public async Task CrossSessionAndAnonymousTokensFailWithoutReadingMultipartOrTouchingActivity()
    {
        var clock = new TestClock();
        using var host = Host(clock, useDomain: true,
            configure: services => services.AddSingleton<IStartupFilter, RejectBodyReadFilter>());
        using var client = Client(host);
        var account = await database.CreateUserAsync();
        var first = await database.CreateSessionAsync(host, account);
        var second = await database.CreateSessionAsync(host, account);
        var other = await database.CreateSessionAsync(host);
        var firstPair = await Token(client, first.Cookie);
        var anonymous = await Token(client, null);

        clock.Now = Start.AddMinutes(29);
        foreach (var (cookie, pair) in new[] { (second.Cookie, firstPair), (second.Cookie, anonymous), (other.Cookie, firstPair) })
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "/api/reconciliation")
                { Content = new StringContent("synthetic malformed multipart", null, "multipart/form-data") };
            request.Headers.Add("X-Test-Guard-Body", "1");
            request.Headers.Add("Cookie", cookie + "; " + pair.Cookie);
            request.Headers.Add(ApiSecurity.AntiforgeryHeader, pair.Value);
            using var response = await client.SendAsync(request);
            await AssertError(response, 400, "csrf_invalid");
        }

        using var valid = await Send(client, HttpMethod.Patch, Verify, first.Cookie, firstPair);
        await AssertError(valid, 404, "mapping_not_found");
        clock.Now = Start.AddMinutes(30);
        using var expired = await Send(client, HttpMethod.Get, Status, second.Cookie);
        await AssertError(expired, 401, "authentication_required");
        using var renewed = await Send(client, HttpMethod.Get, Status, first.Cookie);
        Assert.Equal(200, (int)renewed.StatusCode);
    }

    [Fact]
    public async Task DatabaseOutageFailsClosedAndLivenessSkipsValidation()
    {
        using var logs = new LogCapture();
        var fault = new SessionCommandBarrier("StaffSessions", 1) { Fail = true };
        using var host = Host(new TestClock(), fault, logs: logs);
        using var client = Client(host);
        var (cookie, session, userId) = await database.CreateSessionAsync(host);
        using var initial = await Send(client, HttpMethod.Get, Status, cookie);
        Assert.Equal(200, (int)initial.StatusCode);
        fault.Arm();
        using var health = await Send(client, HttpMethod.Get, "/api/health", cookie);
        Assert.Equal(200, (int)health.StatusCode);
        Assert.False(fault.Entered.Task.IsCompleted);
        using var response = await Send(client, HttpMethod.Get, Status, cookie);
        await AssertError(response, 503, "database_unavailable");
        Assert.True(fault.Entered.Task.IsCompleted);
        foreach (var entry in logs.Entries)
        {
            var output = entry.Message + JsonSerializer.Serialize(entry.Fields) +
                JsonSerializer.Serialize(entry.Scopes) + entry.Exception;
            foreach (var value in new[] { Secret, cookie, session.Id, userId.ToString() })
                Assert.DoesNotContain(value, output);
        }
    }

    [Theory]
    [InlineData("", false, "revoked")]
    [InlineData("?detailed=true", false, "disabled")]
    [InlineData("?detailed=true", true, "changed stamp")]
    [InlineData("?format=csv", false, "expired")]
    [InlineData("?detailed=true", false, "outage")]
    public async Task ReconciliationDiscardsPreparedResponseWhenSessionChanges(
        string query, bool blockedExport, string reason)
    {
        var clock = new TestClock();
        var barrier = new SessionCommandBarrier("SELECT s.\"LastActivityAt\"", 2);
        using var host = Host(clock, barrier, useDomain: true);
        using var client = Client(host);
        var (cookie, session, userId) = await database.CreateSessionAsync(host);
        var pair = await Token(client, cookie);
        using (var control = await Send(client, HttpMethod.Post, "/api/reconciliation" + query, cookie, pair, Inventory(blockedExport)))
        {
            Assert.Equal(200, (int)control.StatusCode);
            if (query == "?detailed=true")
            {
                using var json = await control.Content.ReadFromJsonAsync<JsonDocument>();
                var csv = json!.RootElement.GetProperty("approvedInventoryExport").GetProperty("csv");
                if (blockedExport) Assert.Equal(JsonValueKind.Null, csv.ValueKind);
                else Assert.Contains("SYNTHETIC-DISCLOSURE", csv.GetString());
            }
            if (query == "?format=csv") Assert.NotNull(control.Content.Headers.ContentDisposition);
        }

        barrier.Arm();
        var before = await HistoryCount();
        var pending = Send(client, HttpMethod.Post, "/api/reconciliation" + query, cookie, pair, Inventory(blockedExport));
        try
        {
            await barrier.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
            Assert.Equal(before + 1, await HistoryCount());
            if (reason == "outage") barrier.Fail = true;
            else if (reason == "expired") clock.Now = Start.AddMinutes(30);
            else await Invalidate(host, reason, userId, session);
        }
        finally
        {
            barrier.Release.TrySetResult();
        }
        using var response = await pending;
        await AssertError(response, reason == "outage" ? 503 : 401,
            reason == "outage" ? "database_unavailable" : "authentication_required");
        Assert.Null(response.Content.Headers.ContentDisposition);
        var body = await response.Content.ReadAsStringAsync();
        Assert.DoesNotContain("SYNTHETIC-DISCLOSURE", body);
        Assert.DoesNotContain("approvedInventoryExport", body);
        Assert.DoesNotContain("inventoryUpdatesGenerated", body);
        Assert.Equal(before + 1, await HistoryCount());
    }

    [Theory]
    [InlineData("00:00:00", "12:00:00")]
    [InlineData("13:00:00", "12:00:00")]
    public void InvalidSessionPolicyFailsStartup(string idle, string absolute)
    {
        using var host = database.WithWebHostBuilder(builder => builder.ConfigureAppConfiguration((_, config) =>
            config.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["StaffSessions:IdleTimeout"] = idle, ["StaffSessions:AbsoluteLifetime"] = absolute
            })));
        Assert.Throws<Microsoft.Extensions.Options.OptionsValidationException>(() => host.CreateClient());
    }

    private async Task<int> HistoryCount()
    {
        await using var context = new DealerSyncDbContext(new DbContextOptionsBuilder<DealerSyncDbContext>()
            .UseNpgsql(database.Connection).Options);
        return await context.ReconciliationRuns.CountAsync();
    }

    private static MultipartFormDataContent Inventory(bool blocked)
    {
        var content = new MultipartFormDataContent();
        content.Add(new StringContent("Part Number,Description,Qty\nSYNTHETIC-DISCLOSURE,Test,7\n"), "lightspeedFile", "test.csv");
        var shopify = blocked
            ? "SKU,Title,Location,On hand (current)\nSYNTHETIC-DISCLOSURE,Test,Ottawa,2\n"
            : "Handle,Title,Option1 Name,Option1 Value,SKU,Location,On hand (current)\nsynthetic,Test,Title,Default Title,SYNTHETIC-DISCLOSURE,Ottawa,2\n";
        content.Add(new StringContent(shopify), "shopifyFile", "test.csv");
        return content;
    }

    private static async Task Invalidate(WebApplicationFactory<Program> host, string reason, Guid id,
        StaffSessionStore.IssuedSession session)
    {
        await using var scope = host.Services.CreateAsyncScope();
        if (reason == "revoked")
        {
            await scope.ServiceProvider.GetRequiredService<StaffSessionStore>().RevokeAsync(id, session.Id);
            return;
        }

        var identity = scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>();
        if (reason == "disabled")
            await identity.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE identity."AspNetUsers" SET "DisabledAt" = {Start} WHERE "Id" = {id}
                """);
        else
            await identity.Database.ExecuteSqlInterpolatedAsync($"""
                UPDATE identity."AspNetUsers" SET "SecurityStamp" = {Guid.NewGuid().ToString("N")} WHERE "Id" = {id}
                """);
    }

    private static async Task<(string Cookie, string Value)> Token(HttpClient client, string? cookie)
    {
        using var response = await Send(client, HttpMethod.Get, "/api/auth/antiforgery", cookie);
        response.EnsureSuccessStatusCode();
        using var body = await response.Content.ReadFromJsonAsync<JsonDocument>();
        return (response.Headers.GetValues("Set-Cookie").Single().Split(';')[0],
            body!.RootElement.GetProperty("requestToken").GetString()!);
    }

    private static async Task<HttpResponseMessage> Send(HttpClient client, HttpMethod method, string path,
        string? cookie, (string Cookie, string Value)? pair = null, HttpContent? content = null)
    {
        using var request = new HttpRequestMessage(method, path) { Content = content };
        if (pair is { } token)
        {
            cookie += "; " + token.Cookie;
            request.Headers.Add(ApiSecurity.AntiforgeryHeader, token.Value);
        }
        if (cookie is not null) request.Headers.Add("Cookie", cookie);
        return await client.SendAsync(request);
    }

    private static async Task AssertError(HttpResponseMessage response, int status, string code)
    {
        Assert.Equal(status, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        using var body = await response.Content.ReadFromJsonAsync<JsonDocument>();
        Assert.Equal(code, body!.RootElement.GetProperty("code").GetString());
        Assert.Equal(response.Headers.GetValues("X-Correlation-ID").Single(),
            body.RootElement.GetProperty("correlationId").GetString());
        Assert.DoesNotContain(Secret, body.RootElement.GetRawText());
    }

    private sealed class TestClock : TimeProvider
    {
        private long ticks = Start.Ticks;
        public DateTimeOffset Now { set => Interlocked.Exchange(ref ticks, value.Ticks); }
        public override DateTimeOffset GetUtcNow() => new(Interlocked.Read(ref ticks), TimeSpan.Zero);
    }

    private sealed class SessionCommandBarrier(string commandText, int match) : DbCommandInterceptor
    {
        private int seen;
        private bool armed;
        public bool Fail { get; set; }
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public void Arm() => armed = true;

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (armed && command.CommandText.Contains(commandText, StringComparison.Ordinal) &&
                Interlocked.Increment(ref seen) == match)
            {
                Entered.SetResult();
                if (!Fail) await Release.Task.WaitAsync(TimeSpan.FromSeconds(15), cancellationToken);
                if (Fail) throw new NpgsqlException(Secret);
            }
            return result;
        }
    }

    private sealed class RejectBodyReadFilter : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use(async (context, proceed) =>
            {
                if (context.Request.Headers.ContainsKey("X-Test-Guard-Body"))
                    context.Request.Body = new UnreadableBody();
                await proceed(context);
            });
            next(app);
        };
    }

    private sealed class UnreadableBody : MemoryStream
    {
        public override int Read(byte[] buffer, int offset, int count) => throw new InvalidOperationException(Secret);
        public override int Read(Span<byte> buffer) => throw new InvalidOperationException(Secret);
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException(Secret);
        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            throw new InvalidOperationException(Secret);
    }
}
