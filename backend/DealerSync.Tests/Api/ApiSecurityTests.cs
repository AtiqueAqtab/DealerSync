using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using DealerSync.Api.Security;
using DealerSync.Tests.Logging;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Npgsql;

namespace DealerSync.Tests.Api;

public class ApiSecurityTests(SessionApiFactory sessions) : IClassFixture<SessionApiFactory>
{
    private const string Marker = "SYNTHETIC-SECURITY-MARKER";

    private static WebApplicationFactory<Program> CreateFactory(
        Action<IServiceCollection>? configure = null, string environment = "Testing", LogCapture? logs = null)
        => new SecurityFactory(configure, environment, logs);

    private sealed class SecurityFactory(Action<IServiceCollection>? configure, string environment, LogCapture? logs)
        : WebApplicationFactory<Program>
    {
        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseEnvironment(environment);
            builder.UseSetting("ConnectionStrings:DefaultConnection",
                "Host=127.0.0.1;Port=1;Database=security_unused;Username=test;Password=test;Timeout=1");
            builder.ConfigureTestServices(services =>
            {
                services.AddDataProtection().UseEphemeralDataProtectionProvider();
                configure?.Invoke(services);
            });
            if (logs is not null)
                builder.ConfigureLogging(logging => logging.AddFilter("", LogLevel.Trace).AddProvider(logs));
        }
    }

    private static HttpClient CreateClient(WebApplicationFactory<Program> factory, bool https = true) =>
        factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri(https ? "https://localhost" : "http://localhost"),
            AllowAutoRedirect = false,
            HandleCookies = false
        });

    private static CookieAuthenticationOptions CookieOptions(WebApplicationFactory<Program> factory) =>
        factory.Services.GetRequiredService<IOptionsMonitor<CookieAuthenticationOptions>>().Get(ApiSecurity.Scheme);

    private static string CreateProtectedCookie(WebApplicationFactory<Program> factory)
    {
        var principal = new ClaimsPrincipal(new ClaimsIdentity(
            [new(ClaimTypes.NameIdentifier, Marker), new(ClaimTypes.Name, "SyntheticStaff")], ApiSecurity.Scheme));
        var ticket = new AuthenticationTicket(principal,
            new AuthenticationProperties { ExpiresUtc = DateTimeOffset.UtcNow.AddMinutes(5) }, ApiSecurity.Scheme);
        return ApiSecurity.SessionCookie + "=" + CookieOptions(factory).TicketDataFormat.Protect(ticket);
    }

    [Theory]
    [InlineData("GET", "/api/reconciliation/status")]
    [InlineData("POST", "/api/reconciliation")]
    [InlineData("POST", "/api/reconciliation?detailed=true")]
    [InlineData("POST", "/api/reconciliation?format=csv")]
    [InlineData("GET", "/api/reconciliation/history")]
    [InlineData("GET", "/api/reconciliation/history/00000000-0000-0000-0000-000000000001")]
    [InlineData("GET", "/api/sku-mappings")]
    [InlineData("GET", "/api/sku-mappings/00000000-0000-0000-0000-000000000001")]
    [InlineData("POST", "/api/sku-mappings")]
    [InlineData("PATCH", "/api/sku-mappings/00000000-0000-0000-0000-000000000001/verify")]
    public async Task BusinessEndpointsChallengeAnonymousRequests(string method, string route)
    {
        using var factory = CreateFactory();
        using var client = CreateClient(factory);
        using var request = new HttpRequestMessage(new HttpMethod(method), route);
        using var response = await client.SendAsync(request);
        await AssertError(response, 401, "authentication_required");
    }

    [Fact]
    public async Task OnlyReviewedEndpointsAreAnonymous()
    {
        using var factory = CreateFactory();
        using var client = CreateClient(factory);
        var endpoints = factory.Services.GetRequiredService<Microsoft.AspNetCore.Routing.EndpointDataSource>().Endpoints;
        Assert.Equal(new[] { "/api/auth/antiforgery", "/api/auth/login", "/api/health" },
            endpoints.OfType<Microsoft.AspNetCore.Routing.RouteEndpoint>()
                .Where(endpoint => endpoint.Metadata.GetMetadata<IAllowAnonymous>() is not null)
                .Select(endpoint => endpoint.RoutePattern.RawText).Order().ToArray());
        Assert.DoesNotContain(endpoints.OfType<Microsoft.AspNetCore.Routing.RouteEndpoint>(), endpoint =>
            endpoint.RoutePattern.RawText?.StartsWith("/openapi", StringComparison.Ordinal) == true ||
            endpoint.RoutePattern.RawText is "/api/auth/register");
    }

    [Fact]
    public async Task DevelopmentOpenApiRequiresAuthentication()
    {
        using var factory = CreateFactory(environment: "Development");
        using var client = CreateClient(factory);
        using var response = await client.GetAsync("/openapi/v1.json");
        await AssertError(response, 401, "authentication_required");
    }

    [Theory]
    [InlineData("Development", 200)]
    [InlineData("Testing", 404)]
    public async Task SignedInOpenApiIsAvailableOnlyInDevelopment(string environment, int status)
    {
        using var factory = sessions.WithWebHostBuilder(builder => builder.UseEnvironment(environment));
        using var client = DealerSync.Tests.Fixtures.AuthenticatedApiClient.Create(factory);
        using var response = await client.GetAsync("/openapi/v1.json");
        Assert.Equal(status, (int)response.StatusCode);
        if (status == 200) Assert.True(response.Headers.CacheControl?.NoStore);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LivenessNeverInvokesCookieValidation(bool withCookie)
    {
        using var factory = CreateFactory(services =>
            services.PostConfigure<CookieAuthenticationOptions>(ApiSecurity.Scheme, options =>
                options.Events.OnValidatePrincipal = _ => throw new NpgsqlException(Marker)));
        using var client = CreateClient(factory, https: false);
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/health");
        if (withCookie) request.Headers.Add("Cookie", CreateProtectedCookie(factory));
        using var response = await client.SendAsync(request);
        Assert.Equal(200, (int)response.StatusCode);
        Assert.True(response.Headers.Contains("X-Correlation-ID"));
    }

    [Fact]
    public async Task ProtectedTicketIsRejectedByDefaultAndCookieIsHostOnly()
    {
        using var factory = CreateFactory();
        using var client = CreateClient(factory);
        var options = CookieOptions(factory);
        Assert.Equal(ApiSecurity.SessionCookie, options.Cookie.Name);
        Assert.Equal("/", options.Cookie.Path);
        Assert.Null(options.Cookie.Domain);
        Assert.True(options.Cookie.HttpOnly);
        Assert.Equal(Microsoft.AspNetCore.Http.CookieSecurePolicy.Always, options.Cookie.SecurePolicy);
        Assert.Equal(Microsoft.AspNetCore.Http.SameSiteMode.Lax, options.Cookie.SameSite);
        Assert.Null(options.Cookie.MaxAge);
        Assert.Null(options.Cookie.Expiration);
        Assert.False(options.SlidingExpiration);
        Assert.Equal(TimeSpan.FromHours(12), options.ExpireTimeSpan);

        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/reconciliation/status");
        request.Headers.Add("Cookie", CreateProtectedCookie(factory));
        using var response = await client.SendAsync(request);
        await AssertError(response, 401, "authentication_required");
        Assert.False(response.Headers.Contains("Set-Cookie"));
    }

    [Theory]
    [InlineData("GET", "/api/auth/antiforgery")]
    [InlineData("POST", "/api/sku-mappings")]
    public async Task InsecureRequestsAreRejectedWithoutRedirect(string method, string path)
    {
        using var factory = CreateFactory();
        using var client = CreateClient(factory, https: false);
        using var request = new HttpRequestMessage(new HttpMethod(method), path);
        request.Headers.Add("X-Forwarded-Proto", "https");
        using var response = await client.SendAsync(request);
        await AssertError(response, 400, "https_required");
        Assert.False(response.Headers.Contains("Set-Cookie"));
    }

    [Fact]
    public async Task AnonymousTokenUsesSecureNonCacheableCookie()
    {
        using var factory = CreateFactory();
        using var client = CreateClient(factory);
        var (cookie, token) = await GetPair(client);
        Assert.StartsWith(ApiSecurity.AntiforgeryCookie + "=", cookie);
        Assert.False(string.IsNullOrWhiteSpace(token));
    }

    [Theory]
    [InlineData("POST", "/api/sku-mappings", "application/json", false)]
    [InlineData("POST", "/api/sku-mappings", "application/json", true)]
    [InlineData("POST", "/api/reconciliation", "multipart/form-data", false)]
    [InlineData("POST", "/api/reconciliation", "multipart/form-data", true)]
    [InlineData("PATCH", "/api/sku-mappings/00000000-0000-0000-0000-000000000001/verify", null, false)]
    [InlineData("PATCH", "/api/sku-mappings/00000000-0000-0000-0000-000000000001/verify", null, true)]
    public async Task InvalidTokensWinBeforeMalformedBindingOrDatabaseWrites(
        string method, string path, string? contentType, bool invalidHeader)
    {
        using var logs = new LogCapture();
        using var factory = sessions.WithWebHostBuilder(builder =>
            builder.ConfigureLogging(logging => logging.AddFilter("", LogLevel.Trace).AddProvider(logs)));
        using var client = CreateClient(factory);
        var session = (await sessions.CreateSessionAsync(factory)).Cookie;
        var (cookie, _) = await GetPair(client, session);
        using var request = new HttpRequestMessage(new HttpMethod(method), path + "?private=" + Marker);
        request.Headers.Add("Cookie", session + "; " + cookie);
        if (invalidHeader) request.Headers.Add(ApiSecurity.AntiforgeryHeader, Marker);
        if (contentType is not null) request.Content = new StringContent(Marker, Encoding.UTF8, contentType);
        using var response = await client.SendAsync(request);
        await AssertError(response, 400, "csrf_invalid");

        Assert.Contains(logs.Entries, entry => Equals(entry.Fields.GetValueOrDefault("ErrorCode"), "csrf_invalid"));
        Assert.All(logs.Entries, entry =>
        {
            Assert.DoesNotContain(Marker, entry.Message);
            Assert.DoesNotContain(Marker, JsonSerializer.Serialize(entry.Fields));
            Assert.DoesNotContain(Marker, JsonSerializer.Serialize(entry.Scopes));
            Assert.DoesNotContain(Marker, entry.Exception?.ToString() ?? "");
        });
    }

    [Fact]
    public async Task FormTokenWithoutHeaderDoesNotAuthorizeMultipartRequest()
    {
        using var factory = sessions.WithWebHostBuilder(_ => { });
        using var client = CreateClient(factory);
        var session = (await sessions.CreateSessionAsync(factory)).Cookie;
        var (cookie, token) = await GetPair(client, session);
        using var multipart = new MultipartFormDataContent
        {
            { new StringContent(token), "__RequestVerificationToken" },
            { new ByteArrayContent([]), "lightspeedFile", "synthetic.csv" },
            { new ByteArrayContent([]), "shopifyFile", "synthetic.csv" }
        };
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/reconciliation") { Content = multipart };
        request.Headers.Add("Cookie", session + "; " + cookie);
        using var response = await client.SendAsync(request);
        await AssertError(response, 400, "csrf_invalid");
    }

    [Fact]
    public async Task ValidPairReachesExistingBusinessHandlers()
    {
        using var factory = sessions.WithWebHostBuilder(_ => { });
        using var client = CreateClient(factory);
        var session = (await sessions.CreateSessionAsync(factory)).Cookie;
        var (cookie, token) = await GetPair(client, session);
        using var json = JsonContent.Create(new { lightspeedPartNumber = "", shopifySku = "" });
        using var multipart = new MultipartFormDataContent();
        multipart.Add(new ByteArrayContent([]), "lightspeedFile", "synthetic.csv");
        multipart.Add(new ByteArrayContent([]), "shopifyFile", "synthetic.csv");

        foreach (var test in new[]
        {
            (HttpMethod.Post, "/api/sku-mappings", (HttpContent?)json, 400, "mapping_identifiers_required"),
            (HttpMethod.Post, "/api/reconciliation", multipart, 400, "csv_empty"),
            (HttpMethod.Patch, "/api/sku-mappings/00000000-0000-0000-0000-000000000001/verify", null, 503, "database_unavailable")
        })
        {
            using var request = new HttpRequestMessage(test.Item1, test.Item2) { Content = test.Item3 };
            request.Headers.Add("Cookie", session + "; " + cookie);
            request.Headers.Add(ApiSecurity.AntiforgeryHeader, token);
            using var response = await client.SendAsync(request);
            await AssertError(response, test.Item4, test.Item5);
        }
    }

    [Fact]
    public async Task AuthenticatedPolicyDenialUsesStructuredForbiddenResponse()
    {
        using var factory = sessions.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
            services.PostConfigure<AuthorizationOptions>(options => options.FallbackPolicy =
                new AuthorizationPolicyBuilder(ApiSecurity.Scheme).RequireAuthenticatedUser()
                    .RequireClaim("test-only-permission").Build())));
        using var client = CreateClient(factory);
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/reconciliation/status");
        request.Headers.Add("Cookie", (await sessions.CreateSessionAsync(factory)).Cookie);
        using var response = await client.SendAsync(request);
        await AssertError(response, 403, "access_denied");
    }

    private static async Task<(string Cookie, string Token)> GetPair(HttpClient client, string? session = null)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/auth/antiforgery");
        if (session is not null) request.Headers.Add("Cookie", session);
        using var response = await client.SendAsync(request);
        Assert.Equal(200, (int)response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        var cookie = Assert.Single(response.Headers.GetValues("Set-Cookie"));
        Assert.Contains("; secure", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("; httponly", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("; samesite=lax", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("; path=/", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("domain=", cookie, StringComparison.OrdinalIgnoreCase);
        using var body = await response.Content.ReadFromJsonAsync<JsonDocument>();
        return (cookie.Split(';')[0], body!.RootElement.GetProperty("requestToken").GetString()!);
    }

    private static async Task AssertError(HttpResponseMessage response, int status, string code)
    {
        Assert.Equal(status, (int)response.StatusCode);
        Assert.Null(response.Headers.Location);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        var correlation = Assert.Single(response.Headers.GetValues("X-Correlation-ID"));
        Assert.Matches("^[0-9a-f]{32}$", correlation);
        using var body = await response.Content.ReadFromJsonAsync<JsonDocument>();
        Assert.Equal(code, body!.RootElement.GetProperty("code").GetString());
        Assert.Equal(correlation, body.RootElement.GetProperty("correlationId").GetString());
        Assert.False(string.IsNullOrWhiteSpace(body.RootElement.GetProperty("error").GetString()));
        Assert.DoesNotContain(Marker, body.RootElement.GetRawText());
    }
}
