using DealerSync.Api.Errors;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.Extensions.Options;
using Microsoft.AspNetCore.Identity;
using DealerSync.Infrastructure.Persistence.Identity;

namespace DealerSync.Api.Security;

internal static class ApiSecurity
{
    internal const string Scheme = "DealerSync.Session";
    internal const string SessionCookie = "__Host-DealerSync.Session";
    internal const string AntiforgeryCookie = "__Host-DealerSync.Antiforgery";
    internal const string AntiforgeryHeader = "X-CSRF-Token";

    internal static void AddApiSecurity(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddSingleton(TimeProvider.System);
        services.AddOptions<StaffSessionPolicy>()
            .Bind(configuration.GetSection("StaffSessions"))
            .Validate(policy => policy.IdleTimeout >= TimeSpan.FromSeconds(1) &&
                policy.IdleTimeout <= policy.AbsoluteLifetime &&
                policy.AbsoluteLifetime <= TimeSpan.FromDays(365),
                "StaffSessions requires 1 second <= IdleTimeout <= AbsoluteLifetime <= 365 days.")
            .ValidateOnStart();
        services.AddScoped<StaffSessionStore>();
        services.AddScoped<StaffLogin>();
        services.AddOptions<LoginLimits>().Bind(configuration.GetSection("LoginLimits"))
            .Validate(limits => limits.PerSourcePerMinute >= 1 &&
                limits.PerSourcePerMinute <= limits.GlobalPerMinute && limits.GlobalPerMinute <= 1000,
                "LoginLimits requires 1 <= PerSourcePerMinute <= GlobalPerMinute <= 1000.")
            .ValidateOnStart();
        services.AddSingleton<LoginAdmission>();
        services.AddSingleton(provider =>
        {
            using var scope = provider.CreateScope();
            return new DummyPassword(scope.ServiceProvider.GetRequiredService<IPasswordHasher<IdentityUser<Guid>>>());
        });
        services.AddSingleton<IAntiforgeryAdditionalDataProvider, SessionAntiforgeryBinding>();
        services.AddAuthentication(Scheme).AddCookie(Scheme, options =>
        {
            options.Cookie.Name = SessionCookie;
            options.Cookie.HttpOnly = true;
            options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
            options.Cookie.SameSite = SameSiteMode.Lax;
            options.Cookie.Path = "/";
            options.SlidingExpiration = false;
            options.Events.OnValidatePrincipal = SessionBoundary.ValidateTicketAsync;
            options.Events.OnSigningIn = SessionBoundary.ValidateSignInAsync;
            options.Events.OnRedirectToLogin = context => SessionBoundary.Denied(context.HttpContext).ExecuteAsync(context.HttpContext);
            options.Events.OnRedirectToAccessDenied = context => ApiErrors.Create(
                context.HttpContext, 403, ApiErrorCodes.AccessDenied,
                "You do not have permission to complete this request.").ExecuteAsync(context.HttpContext);
        });
        services.AddOptions<CookieAuthenticationOptions>(Scheme)
            .Configure<IOptions<StaffSessionPolicy>, TimeProvider>((options, policy, clock) =>
            {
                options.ExpireTimeSpan = policy.Value.AbsoluteLifetime;
                options.TimeProvider = clock;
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
