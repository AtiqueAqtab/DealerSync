using DealerSync.Api.Security;

namespace DealerSync.Api.Middleware;

internal sealed class SessionActivityMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext context)
    {
        if (context.GetEndpoint()?.Metadata.GetMetadata<InteractiveSession>() is not null)
        {
            var session = context.Features.Get<SessionBoundary>();
            if (session is null || !await session.RecordActivityAsync(context))
            {
                await SessionBoundary.Denied(context).ExecuteAsync(context);
                return;
            }
        }

        await next(context);
    }
}
