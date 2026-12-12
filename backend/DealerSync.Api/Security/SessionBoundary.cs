using System.Security.Claims;
using DealerSync.Api.Errors;
using DealerSync.Infrastructure.Persistence.Identity;
using Microsoft.AspNetCore.Authentication.Cookies;

namespace DealerSync.Api.Security;

internal sealed class SessionBoundary(Guid userId, string id, DateTimeOffset expiresAt)
{
    internal const string SessionClaim = "dealersync_session";

    internal string Binding => id;

    internal static async Task ValidateTicketAsync(CookieValidatePrincipalContext context)
    {
        var session = ReadTicket(context.Principal, context.Properties.ExpiresUtc);
        if (context.Properties.IsPersistent || session is null || !await session.ValidateAsync(context.HttpContext))
        {
            context.RejectPrincipal();
            return;
        }

        context.HttpContext.Features.Set(session);
    }

    internal static async Task ValidateSignInAsync(CookieSigningInContext context)
    {
        var session = ReadTicket(context.Principal, context.Properties.ExpiresUtc);
        if (context.Properties.IsPersistent || session is null || !await session.ValidateAsync(context.HttpContext))
            throw new InvalidOperationException("A validated nonpersistent staff session is required to sign in.");
    }

    private static SessionBoundary? ReadTicket(ClaimsPrincipal? principal, DateTimeOffset? expiresAt) =>
        principal?.Identity?.IsAuthenticated == true &&
        Guid.TryParse(principal.FindFirstValue(ClaimTypes.NameIdentifier), out var userId) &&
        principal.FindFirstValue(SessionClaim) is { } id && expiresAt is { } deadline
            ? new SessionBoundary(userId, id, deadline) : null;

    internal Task<bool> RecordActivityAsync(HttpContext context) =>
        context.RequestServices.GetRequiredService<StaffSessionStore>()
            .RecordActivityAsync(userId, id, expiresAt, context.RequestAborted);

    private Task<bool> ValidateAsync(HttpContext context) =>
        context.RequestServices.GetRequiredService<StaffSessionStore>()
            .ValidateAsync(userId, id, expiresAt, context.RequestAborted);

    internal static IResult Denied(HttpContext context) => ApiErrors.Create(
        context, 401, ApiErrorCodes.AuthenticationRequired, "Authentication is required to complete this request.");

    internal static async ValueTask<object?> GuardReconciliationAsync(
        EndpointFilterInvocationContext invocation, EndpointFilterDelegate next)
    {
        var result = await next(invocation);
        // File results set response headers only when executed. Recheck before the framework
        // executes any successful result, after the handler has prepared its contents.
        if (result is IStatusCodeHttpResult { StatusCode: >= 400 } || result is not IResult)
            return result;

        var context = invocation.HttpContext;
        var session = context.Features.Get<SessionBoundary>();
        return session is not null && await session.ValidateAsync(context) ? result : Denied(context);
    }
}

internal sealed class InteractiveSession
{
    internal static readonly InteractiveSession Instance = new();
    private InteractiveSession() { }
}
