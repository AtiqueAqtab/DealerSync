using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using DealerSync.Api.Security;
using DealerSync.Infrastructure.Persistence.Identity;
using DealerSync.Tests.Logging;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Npgsql;

namespace DealerSync.Tests.Api;

public class LoginEndpointTests(SessionApiFactory database) : IClassFixture<SessionApiFactory>
{
    private const string Password = " synthetic credentials exact spacing ";
    private const string Wrong = "SYNTHETIC_WRONG_PASSWORD";
    private static readonly DateTimeOffset Start = new(2026, 10, 2, 12, 0, 0, TimeSpan.Zero);

    private WebApplicationFactory<Program> Host(Clock clock, Action<IServiceCollection>? setup = null,
        LogCapture? logs = null) => database.WithWebHostBuilder(builder =>
    {
        if (logs is not null)
            builder.ConfigureLogging(logging => logging.AddFilter("", LogLevel.Trace).AddProvider(logs));
        builder.ConfigureTestServices(services =>
        {
            services.AddSingleton<TimeProvider>(clock);
            setup?.Invoke(services);
        });
    });

    private static HttpClient Client(WebApplicationFactory<Program> host, bool https = true) =>
        host.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri(https ? "https://localhost" : "http://localhost"),
            AllowAutoRedirect = false, HandleCookies = false
        });

    [Fact]
    public async Task BootstrappedAdministratorCanSignInAndPassiveStatusDoesNotRenew()
    {
        var clock = new Clock();
        using var host = Host(clock);
        using var client = Client(host);
        await using (var scope = host.Services.CreateAsyncScope())
            Assert.Equal(AdministratorBootstrapResult.Created, await scope.ServiceProvider
                .GetRequiredService<AdministratorBootstrap>().InitializeAsync("BootstrapAdmin", Password, Password));

        var anonymous = await Token(client);
        using var response = await Login(client, "bootstrapadmin", Password, anonymous);
        var cookie = AssertSessionCookie(response);
        AssertCookieDeleted(response, ApiSecurity.AntiforgeryCookie);
        var issued = await response.Content.ReadFromJsonAsync<StaffSessionStore.SessionStatus>();
        Assert.Equal(new StaffSessionStore.SessionStatus("BootstrapAdmin", Start.AddMinutes(30), Start.AddHours(12)), issued);
        Assert.Equal(1, await Sessions(host, "BootstrapAdmin"));
        var authenticated = await Token(client, cookie);
        using var conflict = await Login(client, "BootstrapAdmin", Password, authenticated, cookie);
        await Error(conflict, 409, "already_authenticated");

        clock.Advance(TimeSpan.FromMinutes(29));
        using var status = await Send(client, HttpMethod.Get, "/api/auth/session", cookie);
        Assert.Equal(200, (int)status.StatusCode);
        Assert.True(status.Headers.CacheControl?.NoStore);
        Assert.Equal(issued, await status.Content.ReadFromJsonAsync<StaffSessionStore.SessionStatus>());
        Assert.False(status.Headers.Contains("Set-Cookie"));
        clock.Advance(TimeSpan.FromMinutes(1));
        using var expired = await Send(client, HttpMethod.Get, "/api/auth/session", cookie);
        await Error(expired, 401, "authentication_required");
    }

    [Theory]
    [InlineData("{")]
    [InlineData("[]")]
    [InlineData("{\"username\":1,\"password\":\"p\"}")]
    [InlineData("{\"username\":\"u\"}")]
    [InlineData("{\"username\":\"u\",\"password\":\"\"}")]
    [InlineData("{\"username\":\"\",\"password\":\"p\"}")]
    [InlineData("{\"username\":\"u\",\"password\":\"p\",\"extra\":1}")]
    [InlineData("{\"username\":\"u\",\"username\":\"v\",\"password\":\"p\"}")]
    public async Task MalformedCredentialBodiesUseSafeError(string json)
    {
        using var host = Host(new Clock());
        using var client = Client(host);
        var pair = await Token(client);
        using var response = await Send(client, HttpMethod.Post, "/api/auth/login", pair: pair,
            content: new StringContent(json, null, "application/json"));
        await Error(response, 400, "request_invalid");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task OversizedBodiesAreRejectedWithAndWithoutContentLength(bool chunked)
    {
        var probe = new Fault("SELECT", throwOnMatch: true);
        using var host = Host(new Clock(), services => AddInterceptor(services, probe));
        using var client = Client(host);
        var pair = await Token(client);
        using var content = chunked
            ? (HttpContent)new StreamContent(new NonseekableStream(new byte[8193]))
            : new ByteArrayContent(new byte[8193]);
        content.Headers.ContentType = new("application/json");
        probe.Arm();
        using var response = await Send(client, HttpMethod.Post, "/api/auth/login", pair: pair, content: content);
        await Error(response, 413, "request_too_large");
        Assert.False(probe.Entered.Task.IsCompleted);
    }

    [Theory]
    [InlineData(0, 400, "csrf_invalid")]
    [InlineData(1, 400, "csrf_invalid")]
    [InlineData(2, 415, "unsupported_media_type")]
    [InlineData(3, 400, "https_required")]
    [InlineData(4, 413, "request_too_large")]
    public async Task AdmissionRejectionsDoNotReadRequestBody(int scenario, int status, string code)
    {
        using var host = Host(new Clock(),
            services => services.AddSingleton<IStartupFilter, RequestTestFilter>());
        using var secure = Client(host);
        using var client = Client(host, https: scenario != 3);
        var pair = await Token(secure);
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/auth/login")
        {
            Content = new StringContent(scenario == 4 ? new string('x', 8193) : Wrong, null,
                scenario == 2 ? "text/plain" : "application/json")
        };
        request.Headers.Add("X-Test-Reject-Read", "1");
        if (scenario != 0)
        {
            request.Headers.Add("Cookie", pair.Cookie);
            request.Headers.Add(ApiSecurity.AntiforgeryHeader, scenario == 1 ? "invalid" : pair.Token);
        }

        using var response = await client.SendAsync(request);
        await Error(response, status, code);
    }

    [Fact]
    public async Task FiveConcurrentFailuresLockAtTheExactDeadlineAndKeepExistingSessions()
    {
        var clock = new Clock();
        using var host = Host(clock);
        using var client = Client(host);
        var user = await CreateUser(host);
        var pair = await Token(client);
        using var initial = await Login(client, user.UserName!, Password, pair);
        var cookie = AssertSessionCookie(initial);

        var failures = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => Login(client, user.UserName!, Wrong, pair)));
        foreach (var failure in failures)
            using (failure) await Error(failure, 401, "invalid_credentials");

        clock.Advance(TimeSpan.FromMinutes(15) - TimeSpan.FromTicks(1));
        using var locked = await Login(client, user.UserName!, Password, pair);
        await Error(locked, 401, "invalid_credentials");
        using var existing = await Send(client, HttpMethod.Get, "/api/auth/session", cookie);
        Assert.Equal(200, (int)existing.StatusCode);

        clock.Advance(TimeSpan.FromTicks(1));
        using var unlocked = await Login(client, user.UserName!, Password, pair);
        AssertSessionCookie(unlocked);
        using var failed = await Login(client, user.UserName!, Wrong, pair);
        await Error(failed, 401, "invalid_credentials");
        Assert.Equal(1, (await LoadUser(host, user.Id)).AccessFailedCount);
        using var reset = await Login(client, user.UserName!, Password, pair);
        AssertSessionCookie(reset);
        var saved = await LoadUser(host, user.Id);
        Assert.Equal(0, saved.AccessFailedCount);
        Assert.Null(saved.LockoutEnd);
    }

    [Fact]
    public async Task CredentialRejectionsAreIndistinguishableAndLogsAreSafe()
    {
        using var logs = new LogCapture();
        using var host = Host(new Clock(), logs: logs);
        using var client = Client(host);
        var enabled = await CreateUser(host);
        var disabled = await CreateUser(host);
        var locked = await CreateUser(host);
        await using (var scope = host.Services.CreateAsyncScope())
        {
            await scope.ServiceProvider.GetRequiredService<StaffSessionStore>().DisableAccountAsync(disabled.Id);
            var users = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
            var account = (await users.FindByIdAsync(locked.Id.ToString()))!;
            account.LockoutEnabled = true;
            account.LockoutEnd = Start.AddMinutes(10);
            Assert.True((await users.UpdateAsync(account)).Succeeded);
        }

        var pair = await Token(client);
        foreach (var (name, password) in new[]
        {
            ("SYNTHETIC_UNKNOWN_USERNAME", Password), (enabled.UserName!, Wrong),
            (disabled.UserName!, Password), (locked.UserName!, Password)
        })
        {
            using var result = await Login(client, name, password, pair);
            using var json = await Error(result, 401, "invalid_credentials");
            Assert.Equal("The username or password is incorrect.", json.RootElement.GetProperty("error").GetString());
            Assert.DoesNotContain(name, json.RootElement.GetRawText());
        }

        foreach (var log in logs.Entries)
        {
            var text = log.Message + JsonSerializer.Serialize(log.Fields) + JsonSerializer.Serialize(log.Scopes) + log.Exception;
            foreach (var secret in new[] {enabled.UserName!, disabled.UserName!, locked.UserName!, enabled.Id.ToString(),
                         Password, Wrong, pair.Cookie, pair.Token, enabled.PasswordHash!, enabled.SecurityStamp!})
                Assert.DoesNotContain(secret, text);
        }
    }

    [Theory]
    [InlineData("stamp")]
    [InlineData("disable")]
    [InlineData("lockout")]
    public async Task LoginRechecksEligibilityAfterCredentialVerification(string change)
    {
        var gate = new Fault("FOR UPDATE");
        using var host = Host(new Clock(), services => AddInterceptor(services, gate));
        using var client = Client(host);
        var user = await CreateUser(host);
        var pair = await Token(client);
        if (change == "lockout")
            for (var attempt = 0; attempt < 4; attempt++)
                using (var failed = await Login(client, user.UserName!, Wrong, pair))
                    await Error(failed, 401, "invalid_credentials");

        gate.Arm();
        var pending = Login(client, user.UserName!, Password, pair);
        try
        {
            await gate.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
            if (change == "lockout")
            {
                using var failed = await Login(client, user.UserName!, Wrong, pair);
                await Error(failed, 401, "invalid_credentials");
            }
            else
            {
                await using var scope = database.Services.CreateAsyncScope();
                if (change == "disable")
                    await scope.ServiceProvider.GetRequiredService<StaffSessionStore>().DisableAccountAsync(user.Id);
                else
                {
                    var manager = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
                    var current = (await manager.FindByIdAsync(user.Id.ToString()))!;
                    Assert.True((await manager.UpdateSecurityStampAsync(current)).Succeeded);
                }
            }
        }
        finally
        {
            gate.Release.TrySetResult();
        }
        using var result = await pending;
        await Error(result, 401, "invalid_credentials");
        Assert.Equal(0, await Sessions(host, user.UserName!));
    }

    [Theory]
    [InlineData("UPDATE identity.\"AspNetUsers\"")]
    [InlineData("INSERT INTO identity.\"StaffSessions\"")]
    public async Task DatabaseWriteFailureCannotIssueCookie(string command)
    {
        var fault = new Fault(command, throwOnMatch: true);
        using var host = Host(new Clock(), services => AddInterceptor(services, fault));
        using var client = Client(host);
        var user = await CreateUser(host);
        var pair = await Token(client);
        fault.Arm();
        using var result = await Login(client, user.UserName!, Password, pair);
        await Error(result, 503, "database_unavailable");
        Assert.Equal(0, await Sessions(host, user.UserName!));
        Assert.Equal(user.ConcurrencyStamp, (await LoadUser(host, user.Id)).ConcurrencyStamp);
    }

    [Fact]
    public async Task RejectedIdentityUpdateDoesNotIssueSession()
    {
        using var host = Host(new Clock(), services => services.AddScoped<IUserValidator<IdentityUser<Guid>>, RejectUpdates>());
        using var client = Client(host);
        var account = await CreateUser(database);
        var pair = await Token(client);
        using var result = await Login(client, account.UserName!, Password, pair);
        await Error(result, 500, "internal_error");
        Assert.Equal(0, await Sessions(host, account.UserName!));
    }

    private sealed class RejectUpdates : IUserValidator<IdentityUser<Guid>>
    {
        public Task<IdentityResult> ValidateAsync(UserManager<IdentityUser<Guid>> manager, IdentityUser<Guid> user) =>
            Task.FromResult(IdentityResult.Failed(new IdentityError { Description = Wrong }));
    }

    [Fact]
    public async Task IdentityV2HashUpgradeUsesTheSameTransaction()
    {
        using var host = Host(new Clock());
        using var client = Client(host);
        var user = await CreateUser(host, legacyHash: true);
        var pair = await Token(client);
        using var result = await Login(client, user.UserName!, Password, pair);
        AssertSessionCookie(result);
        var saved = await LoadUser(host, user.Id);
        Assert.NotEqual(user.PasswordHash, saved.PasswordHash);
        Assert.Equal(user.SecurityStamp, saved.SecurityStamp);
        Assert.Equal(1, await Sessions(host, user.UserName!));
    }

    [Fact]
    public async Task LogoutRotatesTokensRevokesOnlyCurrentSessionAndDoesNotRenew()
    {
        var clock = new Clock();
        var fault = new Fault("FOR UPDATE", throwOnMatch: true);
        using var host = Host(clock, services => AddInterceptor(services, fault));
        using var client = Client(host);
        var user = await CreateUser(host);
        var anonymous = await Token(client);
        using var login = await Login(client, user.UserName!, Password, anonymous);
        var cookie = AssertSessionCookie(login);
        var pair = await Token(client, cookie);
        using var second = await Login(client, user.UserName!, Password, anonymous);
        var secondCookie = AssertSessionCookie(second);

        using var missing = await Send(client, HttpMethod.Post, "/api/auth/logout", cookie);
        await Error(missing, 400, "csrf_invalid");
        using var old = await Send(client, HttpMethod.Post, "/api/auth/logout", cookie, anonymous);
        await Error(old, 400, "csrf_invalid");
        using var crossed = await Send(client, HttpMethod.Post, "/api/auth/logout", secondCookie, pair);
        await Error(crossed, 400, "csrf_invalid");

        clock.Advance(TimeSpan.FromMinutes(10));
        fault.Arm();
        using var unavailable = await Send(client, HttpMethod.Post, "/api/auth/logout", cookie, pair);
        await Error(unavailable, 503, "database_unavailable");
        using var status = await Send(client, HttpMethod.Get, "/api/auth/session", cookie);
        Assert.Equal(Start.AddMinutes(30), (await status.Content.ReadFromJsonAsync<StaffSessionStore.SessionStatus>())!.IdleExpiresAt);

        using var logout = await Send(client, HttpMethod.Post, "/api/auth/logout", cookie, pair);
        Assert.Equal(204, (int)logout.StatusCode);
        Assert.True(logout.Headers.CacheControl?.NoStore);
        AssertCookieDeleted(logout, ApiSecurity.SessionCookie);
        AssertCookieDeleted(logout, ApiSecurity.AntiforgeryCookie);
        using var replay = await Send(client, HttpMethod.Get, "/api/auth/session", cookie);
        await Error(replay, 401, "authentication_required");
        using var other = await Send(client, HttpMethod.Get, "/api/auth/session", secondCookie);
        Assert.Equal(200, (int)other.StatusCode);
        Assert.Equal(Start.AddMinutes(30), (await other.Content.ReadFromJsonAsync<StaffSessionStore.SessionStatus>())!.IdleExpiresAt);
        await Token(client);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CsrfRejectionLeavesCredentialBudgetAvailable(bool sendInvalidToken)
    {
        using var host = Host(new Clock(), services =>
            services.AddSingleton<IOptions<LoginLimits>>(Options.Create(new LoginLimits
                { PerSourcePerMinute = 1, GlobalPerMinute = 1 })));
        using var client = Client(host);
        var user = await CreateUser(host);
        var pair = await Token(client);

        using var rejected = await Send(client, HttpMethod.Post, "/api/auth/login",
            pair: sendInvalidToken ? (pair.Cookie, "invalid") : null,
            content: JsonContent.Create(new { username = user.UserName, password = Password }));
        await Error(rejected, 400, "csrf_invalid");

        using var legitimate = await Login(client, user.UserName!, Password, pair);
        AssertSessionCookie(legitimate);

        using var exhausted = await Login(client, user.UserName!, Password, pair);
        await Error(exhausted, 429, "login_rate_limited");
    }

    [Fact]
    public async Task DefaultAdmissionEnforcesTenAttemptsPerPeerAndSixtyOverall()
    {
        using var host = Host(new Clock(), services =>
            services.AddSingleton<IStartupFilter, RequestTestFilter>());
        using var client = Client(host);
        var pair = await Token(client);

        for (var peer = 1; peer <= 6; peer++)
        {
            for (var attempt = 0; attempt < 10; attempt++)
            {
                using var response = await Login(client, "Unknown", Wrong, pair, peer: $"127.0.0.{peer}");
                using var error = await Error(response, 401, "invalid_credentials");
            }
            using var denied = await Login(client, "Unknown", Wrong, pair, peer: $"127.0.0.{peer}");
            using var rateLimit = await Error(denied, 429, "login_rate_limited");
            Assert.Equal(TimeSpan.FromMinutes(1), denied.Headers.RetryAfter?.Delta);
        }

        using var seventhPeer = await Login(client, "Unknown", Wrong, pair, peer: "127.0.0.7");
        using var globalLimit = await Error(seventhPeer, 429, "login_rate_limited");
        Assert.Equal(TimeSpan.FromMinutes(1), seventhPeer.Headers.RetryAfter?.Delta);
    }

    [Fact]
    public async Task PeerAndGlobalBudgetsRecoverAndRejectBeforeIdentityLookup()
    {
        var clock = new Clock();
        var fault = new Fault("SELECT", throwOnMatch: true);
        using var host = Host(clock, services =>
        {
            services.AddSingleton<IOptions<LoginLimits>>(Options.Create(new LoginLimits
                { PerSourcePerMinute = 1, GlobalPerMinute = 2 }));
            services.AddSingleton<IStartupFilter, RequestTestFilter>();
            AddInterceptor(services, fault);
        });
        using var client = Client(host);
        var pair = await Token(client);
        using var first = await Login(client, "Unknown", Wrong, pair, peer: "127.0.0.1");
        await Error(first, 401, "invalid_credentials");
        fault.Arm();
        using var peerRejected = await Login(client, "Unknown", Wrong, pair, peer: "127.0.0.1");
        await Error(peerRejected, 429, "login_rate_limited");
        Assert.Equal(TimeSpan.FromMinutes(1), peerRejected.Headers.RetryAfter?.Delta);
        Assert.False(fault.Entered.Task.IsCompleted);
        fault.Disarm();
        using var second = await Login(client, "Unknown", Wrong, pair, peer: "127.0.0.2");
        await Error(second, 401, "invalid_credentials");

        fault.Arm();
        for (var source = 3; source < 12; source++)
        {
            using var globalRejected = await Login(client, "Unknown", Wrong, pair, peer: $"127.0.0.{source}");
            await Error(globalRejected, 429, "login_rate_limited");
        }
        Assert.False(fault.Entered.Task.IsCompleted);
        clock.Advance(TimeSpan.FromMinutes(1));
        using var admitted = await Login(client, "Unknown", Wrong, pair, peer: "127.0.0.3");
        await Error(admitted, 503, "database_unavailable");
        Assert.True(fault.Entered.Task.IsCompleted);
    }

    [Fact]
    public async Task ConcurrentAdmissionBoundsBothBudgetsAndStopsBeforeCredentialWork()
    {
        var clock = new Clock();
        var hasher = new CountingHasher();
        using var host = Host(clock, services =>
        {
            services.AddSingleton<IOptions<LoginLimits>>(Options.Create(new LoginLimits
                { PerSourcePerMinute = 1, GlobalPerMinute = 3 }));
            services.AddSingleton<IPasswordHasher<IdentityUser<Guid>>>(hasher);
            services.AddSingleton<IStartupFilter, RequestTestFilter>();
        });
        using var client = Client(host);
        var user = await CreateUser(host);
        var pair = await Token(client);

        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var pending = Enumerable.Range(1, 5).SelectMany(peer => Enumerable.Range(0, 4)
            .Select(async _ =>
            {
                await start.Task;
                var address = $"127.0.0.{peer}";
                using var response = await Login(client, user.UserName!, Password, pair, peer: address);
                if ((int)response.StatusCode == 429)
                {
                    using var error = await Error(response, 429, "login_rate_limited");
                    Assert.Equal(TimeSpan.FromMinutes(1), response.Headers.RetryAfter?.Delta);
                    return (address, Admitted: false);
                }

                AssertSessionCookie(response);
                return (address, Admitted: true);
            })).ToArray();
        start.SetResult();

        var admitted = (await Task.WhenAll(pending)).Where(result => result.Admitted).ToArray();
        Assert.Equal(3, admitted.Length);
        Assert.Equal(3, admitted.Select(result => result.address).Distinct().Count());
        Assert.Equal(3, hasher.Verifications);
        Assert.Equal(3, await Sessions(host, user.UserName!));

        clock.Advance(TimeSpan.FromSeconds(59.5));
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/auth/login")
        {
            Content = JsonContent.Create(new { username = user.UserName, password = Password })
        };
        request.Headers.Add("Cookie", pair.Cookie);
        request.Headers.Add(ApiSecurity.AntiforgeryHeader, pair.Token);
        request.Headers.Add("X-Test-Peer", "127.0.0.20");
        request.Headers.Add("X-Test-Reject-Read", "1");
        using var denied = await client.SendAsync(request);
        using var body = await Error(denied, 429, "login_rate_limited");
        Assert.Equal(TimeSpan.FromSeconds(1), denied.Headers.RetryAfter?.Delta);
        Assert.Equal(3, hasher.Verifications);
        Assert.Equal(3, await Sessions(host, user.UserName!));

        clock.Advance(TimeSpan.FromSeconds(0.5));
        using var nextWindow = await Login(client, user.UserName!, Password, pair, peer: admitted[0].address);
        AssertSessionCookie(nextWindow);
        Assert.Equal(4, hasher.Verifications);
        Assert.Equal(4, await Sessions(host, user.UserName!));
    }

    private sealed class CountingHasher : IPasswordHasher<IdentityUser<Guid>>
    {
        private readonly PasswordHasher<IdentityUser<Guid>> inner = new();
        private int verifications;
        public int Verifications => Volatile.Read(ref verifications);

        public string HashPassword(IdentityUser<Guid> user, string password) => inner.HashPassword(user, password);

        public PasswordVerificationResult VerifyHashedPassword(IdentityUser<Guid> user, string hashedPassword, string password)
        {
            Interlocked.Increment(ref verifications);
            return inner.VerifyHashedPassword(user, hashedPassword, password);
        }
    }

    private static void AddInterceptor(IServiceCollection services, DbCommandInterceptor interceptor) =>
        services.ConfigureDbContext<DealerSyncIdentityDbContext>(options => options.AddInterceptors(interceptor));

    private static async Task<IdentityUser<Guid>> CreateUser(WebApplicationFactory<Program> host, bool legacyHash = false)
    {
        await using var scope = host.Services.CreateAsyncScope();
        var manager = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
        var user = new IdentityUser<Guid> { UserName = "Synthetic-" + Guid.NewGuid().ToString("N") };
        if (legacyHash)
            user.PasswordHash = new PasswordHasher<IdentityUser<Guid>>(Options.Create(new PasswordHasherOptions
                { CompatibilityMode = PasswordHasherCompatibilityMode.IdentityV2 })).HashPassword(user, Password);
        Assert.True((legacyHash ? await manager.CreateAsync(user) : await manager.CreateAsync(user, Password)).Succeeded);
        return user;
    }

    private static async Task<IdentityUser<Guid>> LoadUser(WebApplicationFactory<Program> host, Guid id)
    {
        await using var scope = host.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>().Users.AsNoTracking()
            .SingleAsync(user => user.Id == id);
    }

    private static async Task<int> Sessions(WebApplicationFactory<Program> host, string username)
    {
        await using var scope = host.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<DealerSyncIdentityDbContext>().Database.SqlQuery<int>($"""
            SELECT count(*)::integer AS "Value" FROM identity."StaffSessions" AS s
            JOIN identity."AspNetUsers" AS u ON u."Id" = s."UserId" WHERE u."UserName" = {username}
            """).SingleAsync();
    }

    private static async Task<(string Cookie, string Token)> Token(HttpClient client, string? cookie = null)
    {
        using var response = await Send(client, HttpMethod.Get, "/api/auth/antiforgery", cookie);
        Assert.Equal(200, (int)response.StatusCode);
        using var body = await response.Content.ReadFromJsonAsync<JsonDocument>();
        return (CookieHeader(response, ApiSecurity.AntiforgeryCookie).Split(';')[0],
            body!.RootElement.GetProperty("requestToken").GetString()!);
    }

    private static Task<HttpResponseMessage> Login(HttpClient client, string username, string password,
        (string Cookie, string Token) pair, string? cookie = null, string? peer = null) =>
        Send(client, HttpMethod.Post, "/api/auth/login", cookie, pair, JsonContent.Create(new { username, password }), peer);

    private static async Task<HttpResponseMessage> Send(HttpClient client, HttpMethod method, string path,
        string? cookie = null, (string Cookie, string Token)? pair = null, HttpContent? content = null, string? peer = null)
    {
        using var request = new HttpRequestMessage(method, path) { Content = content };
        if (pair is { } tokens)
        {
            cookie = cookie is null ? tokens.Cookie : cookie + "; " + tokens.Cookie;
            request.Headers.Add(ApiSecurity.AntiforgeryHeader, tokens.Token);
        }
        if (cookie is not null) request.Headers.Add("Cookie", cookie);
        if (peer is not null)
        {
            request.Headers.Add("X-Test-Peer", peer);
            request.Headers.Add("X-Forwarded-For", "198.51.100." + Random.Shared.Next(1, 255));
        }
        return await client.SendAsync(request);
    }

    private static async Task<JsonDocument> Error(HttpResponseMessage response, int status, string code)
    {
        Assert.Equal(status, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.False(response.Headers.Contains("Set-Cookie"));
        var json = (await response.Content.ReadFromJsonAsync<JsonDocument>())!;
        Assert.Equal(code, json.RootElement.GetProperty("code").GetString());
        Assert.Equal(response.Headers.GetValues("X-Correlation-ID").Single(), json.RootElement.GetProperty("correlationId").GetString());
        Assert.DoesNotContain(Wrong, json.RootElement.GetRawText());
        return json;
    }

    private static string CookieHeader(HttpResponseMessage response, string name)
    {
        var header = response.Headers.GetValues("Set-Cookie").Single(value => value.StartsWith(name + "=", StringComparison.Ordinal));
        foreach (var attribute in new[] { "; secure", "; httponly", "; samesite=lax", "; path=/" })
            Assert.True(header.Contains(attribute, StringComparison.OrdinalIgnoreCase));
        Assert.False(header.Contains("domain=", StringComparison.OrdinalIgnoreCase));
        return header;
    }

    private static string AssertSessionCookie(HttpResponseMessage response)
    {
        Assert.Equal(200, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        var header = CookieHeader(response, ApiSecurity.SessionCookie);
        Assert.False(header.Contains("expires=", StringComparison.OrdinalIgnoreCase));
        Assert.False(header.Contains("max-age=", StringComparison.OrdinalIgnoreCase));
        return header.Split(';')[0];
    }

    private static void AssertCookieDeleted(HttpResponseMessage response, string name) =>
        Assert.True(CookieHeader(response, name).Contains("expires=", StringComparison.OrdinalIgnoreCase));

    private sealed class Clock : TimeProvider
    {
        private long elapsed;
        public void Advance(TimeSpan duration) => Interlocked.Add(ref elapsed, duration.Ticks);
        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public override long GetTimestamp() => Interlocked.Read(ref elapsed);
        public override DateTimeOffset GetUtcNow() => Start.AddTicks(GetTimestamp());
    }

    private sealed class Fault(string text, bool throwOnMatch = false) : DbCommandInterceptor
    {
        private int armed;
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public void Arm() => Interlocked.Exchange(ref armed, 1);
        public void Disarm() => Interlocked.Exchange(ref armed, 0);

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (!command.CommandText.Contains(text, StringComparison.Ordinal) || Interlocked.Exchange(ref armed, 0) == 0)
                return result;
            Entered.TrySetResult();
            if (throwOnMatch) throw new NpgsqlException(Wrong);
            await Release.Task.WaitAsync(TimeSpan.FromSeconds(15), cancellationToken);
            return result;
        }
    }

    private sealed class RequestTestFilter : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use(async (context, proceed) =>
            {
                if (context.Request.Headers.TryGetValue("X-Test-Peer", out var peer))
                    context.Connection.RemoteIpAddress = IPAddress.Parse(peer.ToString());
                if (context.Request.Headers.ContainsKey("X-Test-Reject-Read"))
                    context.Request.Body = new UnreadableBody();
                await proceed(context);
            });
            next(app);
        };
    }

    private sealed class NonseekableStream(byte[] data) : MemoryStream(data)
    {
        public override bool CanSeek => false;
    }

    private sealed class UnreadableBody : MemoryStream
    {
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException(Wrong);
    }
}
