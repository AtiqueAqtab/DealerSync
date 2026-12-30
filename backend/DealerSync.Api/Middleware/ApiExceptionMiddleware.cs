using DealerSync.Api.Logging;
using DealerSync.Api.Errors;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace DealerSync.Api.Middleware;

public sealed class ApiExceptionMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await next(context);
            if (context.RequestAborted.IsCancellationRequested)
            { RequestLogState.For(context).TerminalOutcome = "Cancelled"; context.Abort(); return; }
            if (!context.Response.HasStarted && context.Response.StatusCode >= 400 &&
                context.Response.ContentType is null && context.Response.ContentLength is null or 0)
                await WriteFailure(context, context.Response.StatusCode);
        }
        catch (Exception error)
        {
            if (context.RequestAborted.IsCancellationRequested && error is OperationCanceledException or IOException)
            {
                RequestLogState.For(context).TerminalOutcome = "Cancelled";
                context.Abort();
                return;
            }
            // Already-sent bytes cannot be recalled. End the connection, never append JSON.
            if (context.Response.HasStarted)
            { RequestLogState.For(context).TerminalOutcome = "Incomplete"; context.Abort(); return; }
            if (IsDatabaseFailure(error))
            {
                await WriteFailure(context, 503);
            }
            else if (error is BadHttpRequestException badRequest)
                await WriteFailure(context, badRequest.StatusCode);
            else await WriteFailure(context, 500);
        }
    }

    private static bool IsDatabaseFailure(Exception error) => error is NpgsqlException ||
        (error is DbUpdateException or InvalidOperationException && error.InnerException is { } inner && IsDatabaseFailure(inner));

    private static Task WriteFailure(HttpContext context, int status)
    {
        var (code, message) = status switch
        {
            400 => (ApiErrorCodes.RequestInvalid, "The request could not be accepted. Check the input and try again."),
            404 => (ApiErrorCodes.RouteNotFound, "The requested API resource could not be found."),
            405 => (ApiErrorCodes.MethodNotAllowed, "This HTTP method is not supported for the requested API resource."),
            413 => (ApiErrorCodes.RequestTooLarge, "The request exceeds the supported size limit."),
            415 => (ApiErrorCodes.UnsupportedMediaType, "The request content type is not supported."),
            503 => (ApiErrorCodes.DatabaseUnavailable, "Database unavailable. Check the local database connection and migrations, then try again."),
            500 => (ApiErrorCodes.InternalError, "An unexpected application error occurred. Try again; if the problem continues, contact the application maintainer."),
            _ => (ApiErrorCodes.RequestInvalid, "The request could not be completed.")
        };
        // Preserve protocol headers such as Allow while discarding unstarted body metadata.
        context.Response.ContentLength = null;
        return ApiErrors.Create(context, status, code, message).ExecuteAsync(context);
    }
}
