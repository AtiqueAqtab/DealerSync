using Microsoft.Extensions.Logging;
using DealerSync.Api.Logging;
using DealerSync.Tests.Logging;
using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using DealerSync.Api.DTOs;
using DealerSync.Api.Middleware;
using DealerSync.Core.Models;
using DealerSync.Infrastructure.Exporters;
using DealerSync.Infrastructure.Persistence;
using DealerSync.Tests.Fixtures;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;

namespace DealerSync.Tests.Api;

public class ExceptionBoundaryTests : IClassFixture<DealerSyncApiFactory>
{
    private const string Secret = "SYNTHETIC-PRIVATE-MARKER";
    private readonly HttpClient _client;
    private readonly DealerSyncApiFactory _factory;
    public ExceptionBoundaryTests(DealerSyncApiFactory factory)
    {
        _factory = factory;
        _client = AuthenticatedApiClient.Create(factory);
    }

    private static async Task<JsonElement> Failure(HttpResponseMessage response, int status, string code)
    {
        Assert.Equal(status, (int)response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        var text = await response.Content.ReadAsStringAsync();
        Assert.DoesNotContain(Secret, text);
        Assert.DoesNotContain("approvedInventoryExport", text);
        Assert.DoesNotContain("proposedQuantity", text);
        Assert.DoesNotContain("System.", text);
        using var json = JsonDocument.Parse(text);
        Assert.Equal(code, json.RootElement.GetProperty("code").GetString());
        var id = Assert.Single(response.Headers.GetValues("X-Correlation-ID"));
        Assert.Matches("^[a-f0-9]{32}$", id);
        Assert.Equal(id, json.RootElement.GetProperty("correlationId").GetString());
        return json.RootElement.Clone();
    }

    [Theory]
    [InlineData("Testing", "format")]
    [InlineData("Development", "format")]
    [InlineData("Testing", "operation")]
    [InlineData("Development", "operation")]
    [InlineData("Testing", "unexpected")]
    [InlineData("Testing", "uncancelled")]
    public async Task UnexpectedFailures_AreNotValidationErrors(string environment, string kind)
    {
        Exception fault = kind switch
        {
            "format" => new FormatException(Secret),
            "operation" => new InvalidOperationException(Secret),
            "uncancelled" => new OperationCanceledException(Secret),
            _ => new Exception(Secret)
        };
        using var factory = _factory.WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment(environment);
            builder.ConfigureServices(services =>
            {
                DealerSyncApiFactory.UseDomainConnection(services,
                    "Host=127.0.0.1;Port=1;Database=synthetic_unused;Username=test;Password=test",
                    new OpeningFault(fault));
            });
        });
        using var client = AuthenticatedApiClient.Create(factory);
        using var files = Files("7", "2");
        // The failure is inside reconciliation's try block: broad old catches hid it as 400.
        using var response = await client.PostAsync("/api/reconciliation?detailed=true", files);
        var error = await Failure(response, 500, "internal_error");
        Assert.Contains("unexpected application error", error.GetProperty("error").GetString());
    }

    private sealed class OpeningFault(Exception error) : DbConnectionInterceptor
    {
        public override ValueTask<InterceptionResult> ConnectionOpeningAsync(DbConnection connection,
            ConnectionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default) => throw error;
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task InvalidQuantities_KeepRowsAndFieldsWithoutSourceValues(bool lightspeed)
    {
        using var files = Files(lightspeed ? Secret : "7", lightspeed ? "2" : Secret, Secret);
        using var response = await _client.PostAsync("/api/reconciliation?detailed=true", files);
        var error = await Failure(response, 400, "inventory_data_invalid");
        Assert.Equal($"Invalid quantity for {(lightspeed ? "part number" : "SKU")} at CSV row 2. Enter a whole number within the supported range.",
            error.GetProperty("error").GetString());
    }

    [Fact]
    public async Task MissingSku_OnlyReturnsRowInformation()
    {
        using var files = Files("7", "2", "");
        using var response = await _client.PostAsync("/api/reconciliation?detailed=true", files);
        var error = await Failure(response, 400, "inventory_data_invalid");
        Assert.Equal("A Shopify SKU is required at CSV row 2.", error.GetProperty("error").GetString());
    }

    [Fact]
    public async Task MalformedCsv_DoesNotReturnSourceData()
    {
        using var files = new MultipartFormDataContent();
        files.Add(new StringContent($"Part Number,Description,Qty\nSYNTHETIC,\"{Secret}\"bad,7\n"),
            "lightspeedFile", "private.csv");
        files.Add(new StringContent("SKU,Location,On hand (current)\nSYNTHETIC,Ottawa,2\n"),
            "shopifyFile", "private-shopify.csv");
        using var response = await _client.PostAsync("/api/reconciliation?detailed=true", files);
        await Failure(response, 400, "csv_invalid");
    }

    [Theory]
    [InlineData("{invalid", "application/json", 400, "request_invalid")]
    [InlineData("null", "application/json", 400, "request_invalid")]
    [InlineData("{}", "text/plain", 415, "unsupported_media_type")]
    public async Task MappingBindingFailures_AreSafe(string body, string type, int status, string code)
    {
        using var response = await _client.PostAsync("/api/sku-mappings", new StringContent(body, Encoding.UTF8, type));
        await Failure(response, status, code);
    }

    [Theory]
    [InlineData("/api/reconciliation?detailed=not-a-bool", "POST", 400, "request_invalid")]
    [InlineData("/api/reconciliation", "POST", 415, "unsupported_media_type")]
    [InlineData("/api/missing", "GET", 404, "route_not_found")]
    [InlineData("/api/reconciliation/history", "DELETE", 405, "method_not_allowed")]
    public async Task FrameworkFailures_PreserveStatus(string path, string method, int status, string code)
    {
        using var request = new HttpRequestMessage(new HttpMethod(method), path);
        if (path.Contains('?')) request.Content = Files("7", "2");
        else if (method == "POST") request.Content = new StringContent(Secret, Encoding.UTF8, "text/plain");
        using var response = await _client.SendAsync(request);
        await Failure(response, status, code);
        Assert.True(response.Headers.CacheControl?.NoStore);
        if (status == 405) Assert.Contains("GET", response.Content.Headers.Allow);
    }

    [Fact]
    public async Task MissingMultipartField_IsSafeBindingFailure()
    {
        using var files = new MultipartFormDataContent();
        files.Add(new StringContent(Secret), "shopifyFile", "private.csv");
        using var response = await _client.PostAsync("/api/reconciliation", files);
        await Failure(response, 400, "request_invalid");
    }

    [Fact]
    public async Task StartedResponse_IsAbortedWithoutAppendingErrorJson()
    {
        var response = new StartedResponse();
        var context = new DefaultHttpContext();
        context.Features.Set<IHttpResponseFeature>(response);
        var lifetime = new Lifetime(); context.Features.Set<IHttpRequestLifetimeFeature>(lifetime);
        var bytes = Encoding.UTF8.GetBytes("already-sent");
        context.Response.Body = new MemoryStream();
        await context.Response.Body.WriteAsync(bytes);
        var middleware = new ApiExceptionMiddleware(_ => throw new InvalidOperationException(Secret));
        await middleware.InvokeAsync(context);
        Assert.True(lifetime.Aborted);
        Assert.Equal(bytes, ((MemoryStream)context.Response.Body).ToArray());
        Assert.Equal(200, context.Response.StatusCode);
    }

    [Fact]
    public async Task StreamingResponseFailure_EndsTheResponseAfterHeaders()
    {
        using var logs = new LogCapture();
        var logged = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var host = await new HostBuilder().ConfigureWebHost(web => web.UseTestServer()
            .ConfigureServices(services =>
            {
                services.AddLogging(logging => logging.AddProvider(logs));
                OperationalLogging.Configure(services);
            }).Configure(app =>
            {
                app.UseMiddleware<RequestCorrelationMiddleware>();
                app.Use(async (context, next) => { try { await next(context); } finally { logged.TrySetResult(); } });
                app.UseMiddleware<RequestLoggingMiddleware>();
                app.UseMiddleware<ApiExceptionMiddleware>();
                app.Run(async context =>
                {
                    await context.Response.WriteAsync("prefix");
                    await context.Response.Body.FlushAsync();
                    await release.Task;
                    throw new InvalidOperationException(Secret);
                });
            })).StartAsync();
        using var client = host.GetTestClient();
        try
        {
            using var response = await client.GetAsync("/synthetic", HttpCompletionOption.ResponseHeadersRead);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Matches("^[a-f0-9]{32}$", Assert.Single(response.Headers.GetValues("X-Correlation-ID")));
            using var stream = await response.Content.ReadAsStreamAsync();
            var prefix = new byte[6];
            await stream.ReadExactlyAsync(prefix);
            Assert.Equal("prefix", Encoding.UTF8.GetString(prefix));
            release.TrySetResult();
            using var rest = new MemoryStream();
            await Assert.ThrowsAnyAsync<IOException>(() => stream.CopyToAsync(rest));
            Assert.Empty(rest.ToArray());
            await logged.Task.WaitAsync(TimeSpan.FromSeconds(5));
            var completed = Assert.Single(logs.Entries, entry => entry.Event == OperationalLogging.RequestCompleted);
            Assert.Equal("Incomplete", completed.Fields["Outcome"]);
            Assert.Equal(200, completed.Fields["StatusCode"]);
            Assert.Null(completed.Exception);
            Assert.DoesNotContain(Secret, completed.Message);
        }
        finally { release.TrySetResult(); }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CancelledRequest_IsAbortedWithoutErrorPayload(bool ioFailure)
    {
        var context = new DefaultHttpContext();
        using var cancellation = new CancellationTokenSource(); cancellation.Cancel();
        var lifetime = new Lifetime {RequestAborted = cancellation.Token};
        context.Features.Set<IHttpRequestLifetimeFeature>(lifetime);
        context.Response.Body = new MemoryStream();
        var middleware = new ApiExceptionMiddleware(_ => ioFailure
            ? throw new IOException(Secret) : throw new OperationCanceledException(cancellation.Token));
        await middleware.InvokeAsync(context);
        Assert.True(lifetime.Aborted);
        Assert.Equal(0, context.Response.Body.Length);
    }

    private sealed class StartedResponse : HttpResponseFeature { public override bool HasStarted => true; }
    private sealed class Lifetime : IHttpRequestLifetimeFeature
    {
        public CancellationToken RequestAborted { get; set; }
        public bool Aborted { get; private set; }
        public void Abort() => Aborted = true;
    }

    [Fact]
    public void UnexpectedExportFailure_IsNotTreatedAsValidation()
    {
        var result = new ReconciliationResult
        {
            InventoryUpdates = [new InventoryUpdate {Sku = Secret, NewQuantity = 7}],
            Matches = [new InventoryMatch {ShopifyItem = null}]
        };
        // An internal missing source must reach the HTTP 500 boundary, not become a user warning.
        Assert.Throws<InvalidOperationException>(() =>
            ApprovedInventoryExportResponse.FromResult(result, new ShopifyInventoryCsvExporter()));
    }

    private static MultipartFormDataContent Files(string lightspeedQuantity, string shopifyQuantity, string sku = "SYNTHETIC")
    {
        var files = new MultipartFormDataContent();
        files.Add(new StringContent($"Part Number,Description,Qty\n{sku},Test,{lightspeedQuantity}\n"), "lightspeedFile", "private-lightspeed.csv");
        files.Add(new StringContent($"SKU,Location,On hand (current)\n{sku},Ottawa,{shopifyQuantity}\n"), "shopifyFile", "private-shopify.csv");
        return files;
    }
}
