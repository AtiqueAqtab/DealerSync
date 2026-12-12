using System.Net.Http.Json;
using System.Text.Json;
using DealerSync.Api.Security;
using DealerSync.Infrastructure.Persistence.Identity;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Mvc.Testing.Handlers;
using Microsoft.Extensions.DependencyInjection;

namespace DealerSync.Tests.Fixtures;

internal sealed class AuthenticatedApiClient : DelegatingHandler
{
    private readonly Lazy<Task<string>> _signIn;
    private static readonly Uri Origin = new("https://localhost");

    private AuthenticatedApiClient(WebApplicationFactory<Program> factory)
    {
        _signIn = new(() => SignInAsync(factory.Services));
    }

    internal static HttpClient Create(WebApplicationFactory<Program> factory) =>
        factory.CreateDefaultClient(Origin, new AuthenticatedApiClient(factory), new CookieContainerHandler());

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (request.RequestUri is not { } uri || uri.GetLeftPart(UriPartial.Authority) != Origin.GetLeftPart(UriPartial.Authority))
            throw new InvalidOperationException("The authenticated fixture only permits its own HTTPS origin.");

        var token = await _signIn.Value.WaitAsync(cancellationToken);
        if (request.Method != HttpMethod.Get && request.Method != HttpMethod.Head &&
            request.Method != HttpMethod.Options && request.Method != HttpMethod.Trace &&
            !request.Headers.Contains(ApiSecurity.AntiforgeryHeader))
            request.Headers.Add(ApiSecurity.AntiforgeryHeader, token);
        return await base.SendAsync(request, cancellationToken);
    }

    private async Task<string> SignInAsync(IServiceProvider services)
    {
        var username = "SyntheticIntegration-" + Guid.NewGuid().ToString("N");
        var password = "Synthetic fixture " + Guid.NewGuid().ToString("N");
        await using (var scope = services.CreateAsyncScope())
        {
            var users = scope.ServiceProvider.GetRequiredService<UserManager<IdentityUser<Guid>>>();
            if (!(await users.CreateAsync(new IdentityUser<Guid> { UserName = username }, password)).Succeeded)
                throw new InvalidOperationException("Could not provision the synthetic integration account.");
        }

        var anonymousToken = await GetTokenAsync();
        using var login = new HttpRequestMessage(HttpMethod.Post, new Uri(Origin, "/api/auth/login"))
            { Content = JsonContent.Create(new { username, password }) };
        login.Headers.Add(ApiSecurity.AntiforgeryHeader, anonymousToken);
        using var result = await base.SendAsync(login, CancellationToken.None);
        result.EnsureSuccessStatusCode();
        return await GetTokenAsync();
    }

    private async Task<string> GetTokenAsync()
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(Origin, "/api/auth/antiforgery"));
        using var response = await base.SendAsync(request, CancellationToken.None);
        response.EnsureSuccessStatusCode();
        using var body = await response.Content.ReadFromJsonAsync<JsonDocument>();
        return body!.RootElement.GetProperty("requestToken").GetString()!;
    }
}
