using Microsoft.AspNetCore.Antiforgery;

namespace DealerSync.Api.Security;

internal sealed class SessionAntiforgeryBinding : IAntiforgeryAdditionalDataProvider
{
    public string GetAdditionalData(HttpContext context) =>
        context.Features.Get<SessionBoundary>()?.Binding ?? "";

    public bool ValidateAdditionalData(HttpContext context, string additionalData) =>
        string.Equals(GetAdditionalData(context), additionalData, StringComparison.Ordinal);
}
