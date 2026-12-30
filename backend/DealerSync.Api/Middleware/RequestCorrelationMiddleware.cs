namespace DealerSync.Api.Middleware;

public sealed class RequestCorrelationMiddleware(RequestDelegate next)
{
    public const string HeaderName = "X-Correlation-ID";
    private static readonly object ItemKey = new();

    public async Task InvokeAsync(HttpContext context)
    {
        // Client headers and request data never supply this identifier.
        var correlationId = Guid.NewGuid().ToString("N");
        context.Items[ItemKey] = correlationId;
        context.Response.OnStarting(() =>
        {
            // Set at response start so Response.Clear() in the outage handler cannot remove it.
            context.Response.Headers[HeaderName] = correlationId;
            return Task.CompletedTask;
        });
        await next(context);
    }

    public static string GetCorrelationId(HttpContext context) =>
        context.Items[ItemKey] as string
        ?? throw new InvalidOperationException("Request correlation middleware has not run.");
}
