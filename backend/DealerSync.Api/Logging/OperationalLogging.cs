using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Logging.Console;

namespace DealerSync.Api.Logging;

public static class OperationalLogging
{
    public const string Category = "DealerSync.Operations";
    public static readonly EventId RequestCompleted = new(1000, "RequestCompleted");
    public static readonly EventId ReconciliationCompleted = new(1100, "ReconciliationCompleted");
    public static readonly EventId MappingCreationCompleted = new(1101, "MappingCreationCompleted");
    public static readonly EventId MappingVerificationCompleted = new(1102, "MappingVerificationCompleted");
    public static readonly EventId ApprovedExportCompleted = new(1200, "ApprovedExportCompleted");

    // These families emit raw request paths/scopes, SQL, parameters, or exception objects.
    // Keep unrelated framework/model/migration diagnostics available.
    public static readonly string[] ExcludedCategories =
    [
        "Microsoft.AspNetCore.Hosting.Diagnostics", "Microsoft.AspNetCore.Routing",
        "Microsoft.AspNetCore.Http.Result", "Microsoft.AspNetCore.Diagnostics",
        "Microsoft.AspNetCore.Server.Kestrel", "Microsoft.AspNetCore.HostFiltering",
        "Microsoft.AspNetCore.Authentication", "Microsoft.AspNetCore.Authorization",
        "Microsoft.AspNetCore.Antiforgery", "Microsoft.AspNetCore.DataProtection",
        "Microsoft.AspNetCore.Identity", "Microsoft.AspNetCore.HttpLogging", "Microsoft.Hosting.Lifetime",
        "Microsoft.EntityFrameworkCore.Database.Command", "Microsoft.EntityFrameworkCore.Database.Connection",
        "Microsoft.EntityFrameworkCore.Update", "Microsoft.EntityFrameworkCore.Query",
        "Microsoft.EntityFrameworkCore.ChangeTracking", "Npgsql"
    ];

    public static void Configure(IServiceCollection services)
    {
        services.PostConfigure<LoggerFilterOptions>(options =>
        {
            // Apply exclusions to each provider-specific rule too, including configured aliases.
            var providers = options.Rules.Select(rule => rule.ProviderName).Append(null).Distinct().ToArray();
            foreach (var category in ExcludedCategories)
            {
                for (var i = options.Rules.Count - 1; i >= 0; i--)
                    if (options.Rules[i].CategoryName is { } name && name.StartsWith(category, StringComparison.Ordinal))
                        options.Rules.RemoveAt(i);
                foreach (var provider in providers)
                    options.Rules.Add(new LoggerFilterRule(provider, category, LogLevel.None, null));
            }
        });
        services.Configure<LoggerFactoryOptions>(options => options.ActivityTrackingOptions = ActivityTrackingOptions.None);
        services.Configure<JsonConsoleFormatterOptions>(options =>
        {
            options.IncludeScopes = true;
            options.UseUtcTimestamp = true;
            options.TimestampFormat = "yyyy-MM-ddTHH:mm:ss.fffZ";
        });
    }

    public static (string Operation, string RouteTemplate) Resolve(HttpContext context)
    {
        var route = (context.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText?.TrimEnd('/');
        return (context.Request.Method, route) switch
        {
            ("POST", "/api/auth/login") => ("Login", "/api/auth/login"),
            ("POST", "/api/auth/logout") => ("Logout", "/api/auth/logout"),
            ("GET", "/api/auth/session") => ("SessionStatus", "/api/auth/session"),
            ("GET", "/api/auth/antiforgery") => ("AntiforgeryToken", "/api/auth/antiforgery"),
            ("GET", "/api/health") => ("Health", "/api/health"),
            ("GET", "/api/reconciliation/status") => ("ReconciliationStatus", "/api/reconciliation/status"),
            ("POST", "/api/reconciliation") => ("Reconcile", "/api/reconciliation"),
            ("GET", "/api/reconciliation/history") => ("HistoryList", "/api/reconciliation/history"),
            ("GET", "/api/reconciliation/history/{id:guid}") => ("HistoryGet", "/api/reconciliation/history/{id:guid}"),
            ("GET", "/api/sku-mappings") => ("MappingList", "/api/sku-mappings"),
            ("GET", "/api/sku-mappings/{id:guid}") => ("MappingGet", "/api/sku-mappings/{id:guid}"),
            ("POST", "/api/sku-mappings") => ("MappingCreate", "/api/sku-mappings"),
            ("PATCH", "/api/sku-mappings/{id:guid}/verify") => ("MappingVerify", "/api/sku-mappings/{id:guid}/verify"),
            _ => ("Unmatched", "Unmatched")
        };
    }

    public static string Method(HttpContext context) => context.Request.Method is
        "GET" or "POST" or "PATCH" or "PUT" or "DELETE" or "HEAD" or "OPTIONS"
        ? context.Request.Method : "OTHER";
}
