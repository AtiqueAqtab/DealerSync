using DealerSync.Api.Errors;
using Microsoft.AspNetCore.Antiforgery;

namespace DealerSync.Api.Middleware;

internal sealed class ApiAntiforgeryMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext context, IAntiforgery antiforgery)
    {
        var method = context.Request.Method;
        if (context.GetEndpoint() is RouteEndpoint &&
            !HttpMethods.IsGet(method) && !HttpMethods.IsHead(method) &&
            !HttpMethods.IsOptions(method) && !HttpMethods.IsTrace(method))
        {
            try
            {
                // The framework supplies this feature for form endpoints. JSON and empty-body
                // mutations need the same enforcement before their request delegates can run.
                var validation = context.Features.Get<IAntiforgeryValidationFeature>();
                if (validation is null)
                    await antiforgery.ValidateRequestAsync(context);
                else if (!validation.IsValid)
                {
                    await RejectAsync(context);
                    return;
                }
            }
            catch (AntiforgeryValidationException)
            {
                await RejectAsync(context);
                return;
            }
        }

        await next(context);
    }

    private static Task RejectAsync(HttpContext context) => ApiErrors.Create(
        context, 400, ApiErrorCodes.CsrfInvalid,
        "The request verification token is missing or invalid.").ExecuteAsync(context);
}
