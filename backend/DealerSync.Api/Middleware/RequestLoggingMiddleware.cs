using System.Diagnostics;
using DealerSync.Api.Logging;

namespace DealerSync.Api.Middleware;

public sealed class RequestLoggingMiddleware(RequestDelegate next, ILoggerFactory loggerFactory)
{
    private readonly ILogger _logger = loggerFactory.CreateLogger(OperationalLogging.Category);

    public async Task InvokeAsync(HttpContext context)
    {
        var start = Stopwatch.GetTimestamp();
        var state = RequestLogState.For(context);
        var correlation = RequestCorrelationMiddleware.GetCorrelationId(context);
        using var scope = _logger.BeginScope(new Dictionary<string, object> { ["CorrelationId"] = correlation });
        try { await next(context); }
        catch
        {
            // Defensive accounting for a failure in the boundary itself; never log its exception.
            state.TerminalOutcome ??= context.Response.HasStarted ? "Incomplete" : "Failed";
            throw;
        }
        finally
        {
            var (operation, route) = OperationalLogging.Resolve(context);
            var status = context.Response.StatusCode;
            var outcome = state.TerminalOutcome ?? (context.RequestAborted.IsCancellationRequested ? "Cancelled" :
                status >= 500 ? "Failed" : status >= 400 ? "Rejected" : "Succeeded");
            var level = outcome is "Failed" or "Incomplete" ? LogLevel.Error :
                outcome == "Rejected" ? LogLevel.Warning : LogLevel.Information;
            var duration = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
            _logger.Log(level, OperationalLogging.RequestCompleted,
                "Request completed {EventName} {CorrelationId} {Operation} {RouteTemplate} {Method} {StatusCode} {Outcome} {ErrorCode} {DurationMs}",
                OperationalLogging.RequestCompleted.Name, correlation, operation, route, OperationalLogging.Method(context), status, outcome, state.ErrorCode, duration);
            var eventId = operation switch
            {
                "Reconcile" => OperationalLogging.ReconciliationCompleted,
                "MappingCreate" => OperationalLogging.MappingCreationCompleted,
                "MappingVerify" => OperationalLogging.MappingVerificationCompleted,
                _ => (EventId?)null
            };
            if (eventId is { } completed)
                _logger.Log(level, completed,
                    "Operation completed {EventName} {CorrelationId} {Operation} {Outcome} {StatusCode} {ErrorCode} {PersistenceConfirmed} {LightspeedItemCount} {ShopifyItemCount} {UpdateCount}",
                    completed.Name, correlation, operation, outcome, status, state.ErrorCode, state.PersistenceConfirmed,
                    outcome == "Succeeded" ? state.LightspeedItemCount : null,
                    outcome == "Succeeded" ? state.ShopifyItemCount : null,
                    outcome == "Succeeded" ? state.UpdateCount : null);
            if (state.ExportDisposition is { } export)
                _logger.Log(export == "Blocked" ? LogLevel.Warning : LogLevel.Information, OperationalLogging.ApprovedExportCompleted,
                    "Export generation completed {EventName} {CorrelationId} {Operation} {Outcome} {ExportDisposition} {UpdateCount}",
                    OperationalLogging.ApprovedExportCompleted.Name, correlation, "ApprovedExport", export == "Blocked" ? "Rejected" : "Succeeded", export, state.UpdateCount);
        }
    }
}
