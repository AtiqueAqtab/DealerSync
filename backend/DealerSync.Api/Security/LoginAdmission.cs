using System.Globalization;
using System.Net;
using DealerSync.Api.Errors;
using Microsoft.Extensions.Options;

namespace DealerSync.Api.Security;

internal sealed class LoginAdmission(TimeProvider clock, IOptions<LoginLimits> options)
{
    internal static readonly LoginAdmissionMarker Endpoint = new();
    internal sealed class LoginAdmissionMarker;

    internal const int BodyLimit = 8 * 1024;
    private static readonly TimeSpan Window = TimeSpan.FromMinutes(1);
    private readonly Dictionary<IPAddress, int> sources = [];
    private readonly object gate = new();
    private long windowStart = clock.GetTimestamp();
    private int accepted;
    private int unknownPeer;

    internal static async Task InvokeAsync(HttpContext context, Func<Task> next)
    {
        if (context.GetEndpoint()?.Metadata.GetMetadata<LoginAdmissionMarker>() is not null)
        {
            var limiter = context.RequestServices.GetRequiredService<LoginAdmission>();
            if (limiter.RetryAfter(context.Connection.RemoteIpAddress) is { } retry)
            {
                context.Response.Headers.RetryAfter = retry.ToString(CultureInfo.InvariantCulture);
                await ApiErrors.Create(context, 429, ApiErrorCodes.LoginRateLimited,
                    "Too many sign-in attempts. Wait and try again.").ExecuteAsync(context);
                return;
            }
        }

        await next();
    }

    private int? RetryAfter(IPAddress? peer)
    {
        if (peer?.IsIPv4MappedToIPv6 == true) peer = peer.MapToIPv4();
        lock (gate)
        {
            var now = clock.GetTimestamp();
            var elapsed = clock.GetElapsedTime(windowStart, now);
            if (elapsed >= Window)
            {
                windowStart = now;
                accepted = unknownPeer = 0;
                sources.Clear();
                elapsed = TimeSpan.Zero;
            }

            var sourceCount = peer is null ? unknownPeer : sources.GetValueOrDefault(peer);
            if (accepted >= options.Value.GlobalPerMinute || sourceCount >= options.Value.PerSourcePerMinute)
                return Math.Max(1, (int)Math.Ceiling((Window - elapsed).TotalSeconds));

            accepted++;
            if (peer is null) unknownPeer++;
            else sources[peer] = sourceCount + 1;
            return null;
        }
    }
}

internal sealed class LoginLimits
{
    public int PerSourcePerMinute { get; init; } = 10;
    public int GlobalPerMinute { get; init; } = 60;
}
