using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using DealerSync.Api.Errors;
using DealerSync.Api.Security;
using DealerSync.Infrastructure.Persistence.Identity;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;

namespace DealerSync.Api.Endpoints;

internal static class AuthEndpoints
{
    internal static void MapAuthEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/auth");
        group.MapPost("/login", LoginAsync).WithMetadata(LoginAdmission.Endpoint).AllowAnonymous();
        group.MapGet("/session", (HttpContext context) =>
            context.Features.Get<SessionBoundary>()?.Status is { } status
                ? Results.Ok(status) : SessionBoundary.Denied(context));
        group.MapPost("/logout", LogoutAsync);
    }

    private static async Task<IResult> LoginAsync(HttpContext context, StaffLogin login,
        IOptions<AntiforgeryOptions> antiforgery, IOptions<StaffSessionPolicy> policy)
    {
        if (context.User.Identity?.IsAuthenticated == true)
            return ApiErrors.Create(context, 409, ApiErrorCodes.AlreadyAuthenticated,
                "Sign out before signing in to another account.");

        var request = context.Request;
        if (request.ContentLength > LoginAdmission.BodyLimit) return TooLarge(context);
        if (!MediaTypeHeaderValue.TryParse(request.ContentType, out var contentType) ||
            !string.Equals(contentType.MediaType.Value, "application/json", StringComparison.OrdinalIgnoreCase) ||
            (contentType.Charset.HasValue && !string.Equals(contentType.Charset.Value, "utf-8", StringComparison.OrdinalIgnoreCase)))
            return ApiErrors.Create(context, 415, ApiErrorCodes.UnsupportedMediaType, "Send sign-in credentials as JSON.");

        // Read at most one byte beyond the limit. This applies to both fixed-length and chunked bodies.
        var buffer = new byte[LoginAdmission.BodyLimit + 1];
        (string Username, string Password)? credentials;
        try
        {
            var length = await request.Body.ReadAtLeastAsync(buffer, buffer.Length, false, context.RequestAborted);
            if (length > LoginAdmission.BodyLimit) return TooLarge(context);
            credentials = ParseCredentials(buffer.AsMemory(0, length));
        }
        finally
        {
            CryptographicOperations.ZeroMemory(buffer);
        }
        if (credentials is not { } input)
            return ApiErrors.Create(context, 400, ApiErrorCodes.RequestInvalid,
                "Enter a username and password of at most 256 characters each.");

        var authenticated = await login.AuthenticateAsync(input.Username, input.Password, context.RequestAborted);
        if (authenticated is null)
            return ApiErrors.Create(context, 401, ApiErrorCodes.InvalidCredentials, "The username or password is incorrect.");

        var session = authenticated.Session;
        var identity = new ClaimsIdentity([
            new(ClaimTypes.NameIdentifier, authenticated.UserId.ToString()),
            new(SessionBoundary.SessionClaim, session.Id)
        ], ApiSecurity.Scheme);
        // The framework serializes cookie timestamps at whole-second precision.
        var ticketExpiry = DateTimeOffset.FromUnixTimeSeconds(session.ExpiresAt.ToUnixTimeSeconds());
        try
        {
            await context.SignInAsync(ApiSecurity.Scheme, new ClaimsPrincipal(identity), new AuthenticationProperties
            {
                IsPersistent = false,
                AllowRefresh = false,
                IssuedUtc = session.IssuedAt,
                ExpiresUtc = ticketExpiry
            });
        }
        catch (SessionUnavailableForSignInException)
        {
            return ApiErrors.Create(context, 401, ApiErrorCodes.InvalidCredentials, "The username or password is incorrect.");
        }
        ExpireAntiforgeryCookie(context, antiforgery.Value);
        var idle = session.IssuedAt + policy.Value.IdleTimeout;
        return Results.Ok(new StaffSessionStore.SessionStatus(authenticated.Username,
            idle < ticketExpiry ? idle : ticketExpiry, session.ExpiresAt));
    }

    private static (string Username, string Password)? ParseCredentials(ReadOnlyMemory<byte> body)
    {
        try
        {
            using var parsed = JsonDocument.Parse(body);
            if (parsed.RootElement.ValueKind != JsonValueKind.Object) return null;

            string? username = null, password = null;
            foreach (var field in parsed.RootElement.EnumerateObject())
            {
                if (field.Value.ValueKind != JsonValueKind.String) return null;
                var value = field.Value.GetString();
                if (string.IsNullOrEmpty(value) || value.Length > 256) return null;
                if (field.NameEquals("username") && username is null) username = value;
                else if (field.NameEquals("password") && password is null) password = value;
                else return null;
            }
            return username is not null && password is not null ? (username, password) : null;
        }
        catch (JsonException)
        {
            return null;
        }
        catch (InvalidOperationException)
        {
            // JsonDocument rejects invalid Unicode when a string is decoded.
            return null;
        }
    }

    private static IResult TooLarge(HttpContext context) => ApiErrors.Create(context, 413,
        ApiErrorCodes.RequestTooLarge, "The sign-in request must be 8 KiB or smaller.");

    private static async Task<IResult> LogoutAsync(HttpContext context, IOptions<AntiforgeryOptions> antiforgery)
    {
        if (context.Features.Get<SessionBoundary>() is not { } session) return SessionBoundary.Denied(context);
        await session.RevokeAsync(context);
        await context.SignOutAsync(ApiSecurity.Scheme);
        ExpireAntiforgeryCookie(context, antiforgery.Value);
        return Results.NoContent();
    }

    private static void ExpireAntiforgeryCookie(HttpContext context, AntiforgeryOptions options) =>
        context.Response.Cookies.Delete(options.Cookie.Name!, options.Cookie.Build(context));
}
