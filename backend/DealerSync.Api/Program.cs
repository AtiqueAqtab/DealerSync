using DealerSync.Api.Commands;
using DealerSync.Api.Logging;
using DealerSync.Api.Errors;
using DealerSync.Api.Middleware;
using DealerSync.Api.Endpoints;
using DealerSync.Api.Security;
using Microsoft.AspNetCore.Routing;
using DealerSync.Core.Services;
using DealerSync.Infrastructure.Importers;
using DealerSync.Infrastructure.Exporters;
using DealerSync.Infrastructure.Persistence;
using DealerSync.Infrastructure.Persistence.Identity;
using DealerSync.Infrastructure.Persistence.Repositories;
using DealerSync.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;

if (args is ["bootstrap-admin", ..])
{
    Environment.ExitCode = await AdministratorBootstrapCommand.RunAsync(args);
    return;
}

var builder = WebApplication.CreateBuilder(args);
builder.Logging.AddJsonConsole();
OperationalLogging.Configure(builder.Services);
builder.Services.AddApiSecurity(builder.Configuration);

// Configure PostgreSQL database
var connectionString = builder.Configuration.GetConnectionString("DefaultConnection");
if (string.IsNullOrWhiteSpace(connectionString))
    throw new InvalidOperationException("Database connection string 'DefaultConnection' is missing.");

builder.Services.AddDbContext<DealerSyncDbContext>(options =>
    options.UseNpgsql(connectionString));
builder.Services.AddDealerSyncIdentityPersistence(connectionString);

// OpenAPI documentation
builder.Services.AddOpenApi();
// Binding exceptions must pass through the safe boundary in every environment.
builder.Services.Configure<Microsoft.AspNetCore.Routing.RouteHandlerOptions>(options => options.ThrowOnBadRequest = true);

// Register dependencies
builder.Services.AddTransient<LightspeedCsvImporter>();
builder.Services.AddTransient<ShopifyCsvImporter>();
builder.Services.AddTransient<SkuMatchingService>();
builder.Services.AddTransient<ReconciliationService>();
builder.Services.AddScoped<ReconciliationHistoryRepository>();
builder.Services.AddScoped<SkuMappingRepository>();
builder.Services.AddTransient<ReconciliationDiagnosticsCsvExporter>();
builder.Services.AddTransient<ShopifyInventoryCsvExporter>();

var app = builder.Build();

// Configure HTTP pipeline
if (app.Environment.IsDevelopment()) app.MapOpenApi().RequireAuthorization();
app.UseRouting();

app.UseMiddleware<RequestCorrelationMiddleware>();
app.UseMiddleware<RequestLoggingMiddleware>();
app.UseMiddleware<ApiExceptionMiddleware>();
// Keep liveness inside the logging/error boundary and outside cookie authentication.
app.MapWhen(context => context.GetEndpoint()?.Metadata.GetMetadata<IEndpointNameMetadata>()?.EndpointName
    == HealthEndpoints.EndpointName, health =>
    health.Run(context => context.GetEndpoint()!.RequestDelegate!(context)));

app.Use(async (context, next) =>
{
    context.Response.Headers.CacheControl = "no-store";
    if (!context.Request.IsHttps)
    {
        await ApiErrors.Create(context, 400, ApiErrorCodes.HttpsRequired,
            "Use HTTPS to access this API endpoint.").ExecuteAsync(context);
        return;
    }

    await next(context);
});
app.UseAuthentication();
app.UseAuthorization();
app.UseAntiforgery();
app.UseMiddleware<ApiAntiforgeryMiddleware>();
app.Use(LoginAdmission.InvokeAsync);
app.UseMiddleware<SessionActivityMiddleware>();

// Register API endpoints
app.MapHealthEndpoints();
app.MapAntiforgeryEndpoint();
app.MapAuthEndpoints();
app.MapReconciliationEndpoints();
app.MapSkuMappingEndpoints();

app.Run();

// Expose Program for integration testing
public partial class Program
{
}
