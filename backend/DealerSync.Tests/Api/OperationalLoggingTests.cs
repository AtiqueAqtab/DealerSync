using System.Data.Common;
using System.Net.Http.Json;
using System.Text.Json;
using DealerSync.Api.Logging;
using DealerSync.Api.Middleware;
using DealerSync.Infrastructure.Persistence;
using DealerSync.Tests.Fixtures;
using DealerSync.Tests.Logging;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace DealerSync.Tests.Api;

public class OperationalLoggingTests(DealerSyncApiFactory database) : IClassFixture<DealerSyncApiFactory>
{
    private const string Secret = "SYNTHETIC-LOG-SECRET";
    private static readonly HashSet<string> AllowedFields =
    ["{OriginalFormat}", "EventName", "CorrelationId", "Operation", "RouteTemplate", "Method", "StatusCode", "Outcome", "ErrorCode",
        "DurationMs", "PersistenceConfirmed", "LightspeedItemCount", "ShopifyItemCount", "UpdateCount", "ExportDisposition"];

    private WebApplicationFactory<Program> Factory(LogCapture logs, Exception? fault = null)
    {
        return database.WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Testing");
            builder.ConfigureLogging(logging => logging.AddFilter("", LogLevel.Trace).AddProvider(logs));
            if (fault is not null) builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<DbContextOptions<DealerSyncDbContext>>();
                services.AddDbContext<DealerSyncDbContext>(options => options.UseNpgsql(
                    $"Host=127.0.0.1;Port=1;Database=synthetic_unused;Username=test;Password={Secret}")
                    .AddInterceptors(new OpeningFault(fault)));
            });
        });
    }

    private sealed class OpeningFault(Exception fault) : DbConnectionInterceptor
    {
        public override ValueTask<InterceptionResult> ConnectionOpeningAsync(DbConnection connection,
            ConnectionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default) => throw fault;
    }

    private static void AssertSafe(LogCapture logs)
    {
        Assert.NotEmpty(logs.Entries);
        foreach (var entry in logs.Entries)
        {
            Assert.DoesNotContain(Secret, entry.Message);
            Assert.DoesNotContain(Secret, JsonSerializer.Serialize(entry.Fields));
            Assert.DoesNotContain(Secret, JsonSerializer.Serialize(entry.Scopes));
            Assert.DoesNotContain(Secret, entry.Exception?.ToString() ?? "");
            if (entry.Category == OperationalLogging.Category)
            {
                Assert.Null(entry.Exception);
                Assert.All(entry.Fields.Keys, key => Assert.Contains(key, AllowedFields));
                Assert.All(entry.Scopes, scope => Assert.All(
                    Assert.IsType<Dictionary<string, object?>>(scope).Keys, key => Assert.Equal("CorrelationId", key)));
            }
        }
    }

    private static LogCapture.Entry Request(LogCapture logs, HttpResponseMessage response)
    {
        var id = Assert.Single(response.Headers.GetValues("X-Correlation-ID"));
        var entry = Assert.Single(logs.Entries, entry => entry.Event == OperationalLogging.RequestCompleted &&
            Equals(entry.Fields.GetValueOrDefault("CorrelationId"), id));
        Assert.Equal(1000, entry.Event.Id);
        Assert.Equal("RequestCompleted", entry.Event.Name);
        Assert.Equal((int)response.StatusCode, entry.Fields["StatusCode"]);
        Assert.True(Assert.IsType<double>(entry.Fields["DurationMs"]) >= 0);
        Assert.Contains(entry.Scopes, scope => scope is Dictionary<string, object?> fields && Equals(fields.GetValueOrDefault("CorrelationId"), id));
        return entry;
    }

    [Theory]
    [InlineData("POST", "/api/sku-mappings", 400, "request_invalid")]
    [InlineData("GET", "/api/missing/", 404, "route_not_found")]
    [InlineData("DELETE", "/api/reconciliation/history", 405, "method_not_allowed")]
    [InlineData("POST", "/api/reconciliation", 415, "unsupported_media_type")]
    public async Task Rejections_HaveSafeFinalStatusAndCorrelation(string method, string path, int status, string code)
    {
        using var logs = new LogCapture(); using var factory = Factory(logs); using var client = factory.CreateClient();
        using var request = new HttpRequestMessage(new HttpMethod(method), path + (status == 404 ? Secret : "") + "?private=" + Secret);
        request.Headers.Add("Cookie", "session=" + Secret);
        request.Headers.Add("Authorization", "Bearer " + Secret);
        request.Headers.Add("X-Correlation-ID", Secret);
        if (method == "POST") request.Content = new StringContent(Secret, System.Text.Encoding.UTF8,
            status == 400 ? "application/json" : "text/plain");
        using var response = await client.SendAsync(request);
        Assert.Equal(status, (int)response.StatusCode);
        var entry = Request(logs, response);
        Assert.Equal("Rejected", entry.Fields["Outcome"]); Assert.Equal(LogLevel.Warning, entry.Level);
        Assert.Equal(code, entry.Fields["ErrorCode"]);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(entry.Fields["CorrelationId"], body.RootElement.GetProperty("correlationId").GetString());
        AssertSafe(logs);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task UnexpectedAndDatabaseFaults_DoNotLogExceptionDetails(bool outage)
    {
        using var logs = new LogCapture();
        using var factory = Factory(logs, outage ? new NpgsqlException(Secret) : new InvalidOperationException(Secret));
        using var client = factory.CreateClient();
        using var response = await client.GetAsync("/api/reconciliation/history?private=" + Secret);
        Assert.Equal(outage ? 503 : 500, (int)response.StatusCode);
        var entry = Request(logs, response);
        Assert.Equal("Failed", entry.Fields["Outcome"]); Assert.Equal(LogLevel.Error, entry.Level);
        Assert.Equal(outage ? "database_unavailable" : "internal_error", entry.Fields["ErrorCode"]);
        AssertSafe(logs);
    }

    [Fact]
    public async Task MappingEvents_OnlyReportConfirmedPersistenceForSuccessfulMutations()
    {
        using var logs = new LogCapture(); using var factory = Factory(logs); using var client = factory.CreateClient();
        var part = Secret + Guid.NewGuid().ToString("N");
        using var created = await client.PostAsJsonAsync("/api/sku-mappings", new {lightspeedPartNumber = part, shopifySku = Secret});
        Assert.Equal(201, (int)created.StatusCode);
        using var json = JsonDocument.Parse(await created.Content.ReadAsStringAsync());
        var id = json.RootElement.GetProperty("id").GetGuid();
        using var verified = await client.PatchAsync($"/api/sku-mappings/{id}/verify", null);
        Assert.Equal(200, (int)verified.StatusCode);
        using var conflict = await client.PostAsJsonAsync("/api/sku-mappings", new {lightspeedPartNumber = part, shopifySku = Secret});
        Assert.Equal(409, (int)conflict.StatusCode);
        Assert.Equal("Rejected", Request(logs, conflict).Fields["Outcome"]);
        var creations = logs.Entries.Where(entry => entry.Event == OperationalLogging.MappingCreationCompleted).ToArray();
        Assert.Equal(2, creations.Length);
        Assert.All(creations, entry => { Assert.Equal(1101, entry.Event.Id); Assert.Equal("MappingCreationCompleted", entry.Event.Name); });
        Assert.Single(creations, entry => Equals(entry.Fields["Outcome"], "Succeeded") && Equals(entry.Fields["PersistenceConfirmed"], true));
        Assert.Single(creations, entry => Equals(entry.Fields["Outcome"], "Rejected") && Equals(entry.Fields["PersistenceConfirmed"], false));
        var verification = Assert.Single(logs.Entries, entry => entry.Event == OperationalLogging.MappingVerificationCompleted);
        Assert.Equal(1102, verification.Event.Id);
        Assert.Equal("MappingVerificationCompleted", verification.Event.Name);
        Assert.Equal("Succeeded", verification.Fields["Outcome"]);
        Assert.Equal(true, verification.Fields["PersistenceConfirmed"]);
        Assert.Equal("/api/sku-mappings/{id:guid}/verify", Request(logs, verified).Fields["RouteTemplate"]);
        AssertSafe(logs);
    }

    [Theory]
    [InlineData("Generated")]
    [InlineData("Blocked")]
    [InlineData("NotRequired")]
    public async Task ReconciliationAndExportEvents_OnlyContainAggregateCounts(string disposition)
    {
        var blocked = disposition == "Blocked";
        var current = disposition == "NotRequired" ? 7 : 2;
        var updates = disposition == "NotRequired" ? 0 : 1;
        using var logs = new LogCapture(); using var factory = Factory(logs); using var client = factory.CreateClient();
        var sku = Secret + Guid.NewGuid().ToString("N");
        using var files = new MultipartFormDataContent();
        files.Add(new StringContent($"Part Number,Description,Qty\n{sku},{Secret},7\n"), "lightspeedFile", Secret + ".csv");
        files.Add(new StringContent($"Handle,Title,Option 1 Name,Option 1 Value,SKU,Location,On hand (current)\n{(blocked ? "" : "synthetic")},{Secret},Title,Default Title,{sku},{Secret},{current}\n"), "shopifyFile", Secret + ".csv");
        using var response = await client.PostAsync("/api/reconciliation?detailed=true", files);
        Assert.Equal(200, (int)response.StatusCode);
        Assert.Equal("Succeeded", Request(logs, response).Fields["Outcome"]);
        var reconciliation = Assert.Single(logs.Entries, entry => entry.Event == OperationalLogging.ReconciliationCompleted);
        Assert.Equal(1, reconciliation.Fields["LightspeedItemCount"]);
        Assert.Equal(1, reconciliation.Fields["ShopifyItemCount"]);
        Assert.Equal(updates, reconciliation.Fields["UpdateCount"]);
        Assert.Equal(1100, reconciliation.Event.Id);
        Assert.Equal("ReconciliationCompleted", reconciliation.Event.Name);
        var export = Assert.Single(logs.Entries, entry => entry.Event == OperationalLogging.ApprovedExportCompleted);
        Assert.Equal(disposition, export.Fields["ExportDisposition"]);
        Assert.Equal(1200, export.Event.Id);
        Assert.Equal("ApprovedExportCompleted", export.Event.Name);
        Assert.Equal(blocked ? "Rejected" : "Succeeded", export.Fields["Outcome"]);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(disposition == "Generated" ? JsonValueKind.String : JsonValueKind.Null,
            json.RootElement.GetProperty("approvedInventoryExport").GetProperty("csv").ValueKind);
        AssertSafe(logs);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FailedMappingOperations_NeverProduceSuccessEvents(bool verify)
    {
        using var logs = new LogCapture(); using var factory = Factory(logs, new InvalidOperationException(Secret));
        using var client = factory.CreateClient();
        using var response = verify
            ? await client.PatchAsync($"/api/sku-mappings/{Guid.NewGuid()}/verify", null)
            : await client.PostAsJsonAsync("/api/sku-mappings", new {lightspeedPartNumber = Secret, shopifySku = Secret});
        Assert.Equal(500, (int)response.StatusCode);
        var eventId = verify ? OperationalLogging.MappingVerificationCompleted : OperationalLogging.MappingCreationCompleted;
        var entry = Assert.Single(logs.Entries, entry => entry.Event == eventId);
        Assert.Equal("Failed", entry.Fields["Outcome"]);
        Assert.Equal(false, entry.Fields["PersistenceConfirmed"]);
        AssertSafe(logs);
    }

    [Fact]
    public void Exclusions_ApplyToProviderSpecificOverridesWithoutSuppressingUnrelatedDiagnostics()
    {
        using var logs = new LogCapture();
        var collection = new ServiceCollection().AddLogging(logging => logging.AddFilter("", LogLevel.Trace).AddProvider(logs));
        collection.Configure<LoggerFilterOptions>(options => options.Rules.Add(new LoggerFilterRule(
            typeof(LogCapture).FullName, "Npgsql.Command.Probe", LogLevel.Trace, null)));
        OperationalLogging.Configure(collection);
        using var services = collection.BuildServiceProvider();
        var loggers = services.GetRequiredService<ILoggerFactory>();
        foreach (var category in OperationalLogging.ExcludedCategories)
            loggers.CreateLogger(category + ".Probe").LogError(new Exception(Secret), "Unreviewed {Private}", Secret);
        Assert.Empty(logs.Entries);
        loggers.CreateLogger("Microsoft.AspNetCore.HttpsPolicy.HttpsRedirectionMiddleware").LogWarning("Reviewed static diagnostic");
        Assert.Single(logs.Entries);
        AssertSafe(logs);
    }

    [Fact]
    public async Task OversizedFile_IsRejectedWith413WithoutSuccessEvent()
    {
        // Isolated boundary injection tests the protocol status, without allocating a huge body.
        using var logs = new LogCapture();
        using var factory = Factory(logs, new BadHttpRequestException(Secret, 413));
        using var client = factory.CreateClient();
        using var files = new MultipartFormDataContent();
        files.Add(new StringContent("Part Number,Description,Qty\nSYNTHETIC,Test,7\n"), "lightspeedFile", "synthetic.csv");
        files.Add(new StringContent("SKU,Location,On hand (current)\nSYNTHETIC,Ottawa,2\n"), "shopifyFile", "synthetic.csv");
        using var response = await client.PostAsync("/api/reconciliation?detailed=true", files);
        Assert.Equal(413, (int)response.StatusCode);
        Assert.Equal("Rejected", Request(logs, response).Fields["Outcome"]);
        Assert.DoesNotContain(logs.Entries, entry => entry.Event == OperationalLogging.ReconciliationCompleted && Equals(entry.Fields["Outcome"], "Succeeded"));
        AssertSafe(logs);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CancellationAndIncompleteResponses_AreNotSuccesses(bool incomplete)
    {
        using var logs = new LogCapture();
        var services = new ServiceCollection().AddLogging(logging => logging.AddProvider(logs)).BuildServiceProvider();
        using (services)
        {
            var context = new DefaultHttpContext {RequestServices = services};
            context.Response.Body = new MemoryStream();
            var lifetime = new Lifetime(); context.Features.Set<IHttpRequestLifetimeFeature>(lifetime);
            using var cancellation = new CancellationTokenSource();
            RequestDelegate fault;
            if (incomplete)
            {
                context.Features.Set<IHttpResponseFeature>(new StartedResponse());
                fault = _ => throw new InvalidOperationException(Secret);
            }
            else
            {
                cancellation.Cancel(); lifetime.RequestAborted = cancellation.Token;
                fault = _ => throw new OperationCanceledException(Secret, cancellation.Token);
            }
            var boundary = new ApiExceptionMiddleware(fault);
            var logging = new RequestLoggingMiddleware(boundary.InvokeAsync, services.GetRequiredService<ILoggerFactory>());
            await new RequestCorrelationMiddleware(logging.InvokeAsync).InvokeAsync(context);
            var entry = Assert.Single(logs.Entries, entry => entry.Event == OperationalLogging.RequestCompleted);
            Assert.Equal(incomplete ? "Incomplete" : "Cancelled", entry.Fields["Outcome"]);
            Assert.Equal(incomplete ? LogLevel.Error : LogLevel.Information, entry.Level);
            Assert.True(Assert.IsType<double>(entry.Fields["DurationMs"]) >= 0);
            Assert.True(lifetime.Aborted);
            AssertSafe(logs);
        }
    }

    private sealed class StartedResponse : HttpResponseFeature { public override bool HasStarted => true; }
    private sealed class Lifetime : IHttpRequestLifetimeFeature
    {
        public CancellationToken RequestAborted { get; set; }
        public bool Aborted { get; private set; }
        public void Abort() => Aborted = true;
    }
}
