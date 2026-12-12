using DealerSync.Api.Errors;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authorization;

namespace DealerSync.Api.Security;

internal static class ApiSecurity
{
    internal const string Scheme = "DealerSync.Session";
    internal const string SessionCookie = "__Host-DealerSync.Session";
    internal const string AntiforgeryCookie = "__Host-DealerSync.Antiforgery";
    internal const string AntiforgeryHeader = "X-CSRF-Token";

    internal static void AddApiSecurity(this IServiceCollection services)
    {
        services.AddAuthentication(Scheme).AddCookie(Scheme, options =>
        {
            options.Cookie.Name = SessionCookie;
            options.Cookie.HttpOnly = true;
            options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
            options.Cookie.SameSite = SameSiteMode.Lax;
            options.Cookie.Path = "/";
            options.SlidingExpiration = false;
            options.ExpireTimeSpan = TimeSpan.FromHours(12);
            options.Events.OnValidatePrincipal = context =>
            {
                // Replace this rejection with server-side session validation in 4C.2.
                context.RejectPrincipal();
                return Task.CompletedTask;
            };
            options.Events.OnRedirectToLogin = context => ApiErrors.Create(
                context.HttpContext, 401, ApiErrorCodes.AuthenticationRequired,
                "Authentication is required to complete this request.").ExecuteAsync(context.HttpContext);
            options.Events.OnRedirectToAccessDenied = context => ApiErrors.Create(
                context.HttpContext, 403, ApiErrorCodes.AccessDenied,
                "You do not have permission to complete this request.").ExecuteAsync(context.HttpContext);
        });
        services.AddAuthorizationBuilder()
            .SetFallbackPolicy(new AuthorizationPolicyBuilder(Scheme)
                .RequireAuthenticatedUser().Build());

        services.AddAntiforgery(options =>
        {
            options.HeaderName = AntiforgeryHeader;
            options.SuppressReadingTokenFromFormBody = true;
            options.Cookie.Name = AntiforgeryCookie;
            options.Cookie.HttpOnly = true;
            options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
            options.Cookie.SameSite = SameSiteMode.Lax;
            options.Cookie.Path = "/";
        });
    }

    internal static void MapAntiforgeryEndpoint(this WebApplication app)
    {
        app.MapGet("/api/auth/antiforgery", (HttpContext context, IAntiforgery antiforgery) =>
            {
                var tokens = antiforgery.GetAndStoreTokens(context);
                context.Response.Headers.CacheControl = "no-store";
                return Results.Ok(new { tokens.RequestToken });
            })
            .AllowAnonymous()
            .WithName("GetAntiforgeryToken");
    }
}
