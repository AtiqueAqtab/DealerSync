using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using DealerSync.Infrastructure.Persistence;
using DealerSync.Tests.Fixtures;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace DealerSync.Tests.Api;

public class ApiErrorContractTests(DealerSyncApiFactory factory) : IClassFixture<DealerSyncApiFactory>
{
    private readonly HttpClient _client = factory.CreateClient();

    private static async Task AssertError(HttpResponseMessage response, HttpStatusCode status, string code, string message)
    {
        Assert.Equal(status, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        var header = Assert.Single(response.Headers.GetValues("X-Correlation-ID"));
        Assert.Matches("^[a-f0-9]{32}$", header);
        var text = await response.Content.ReadAsStringAsync();
        using var json = JsonDocument.Parse(text);
        Assert.Equal(3, json.RootElement.EnumerateObject().Count());
        Assert.Equal(code, json.RootElement.GetProperty("code").GetString());
        Assert.Equal(message, json.RootElement.GetProperty("error").GetString());
        Assert.Equal(header, json.RootElement.GetProperty("correlationId").GetString());
        // An existing client can still deserialize only its original field.
        Assert.Equal(message, JsonSerializer.Deserialize<LegacyError>(text,
            new JsonSerializerOptions(JsonSerializerDefaults.Web))?.Error);
    }

    private sealed record LegacyError(string Error);

    [Theory]
    [InlineData("GET", "/api/sku-mappings/", "mapping_not_found", "SKU mapping not found.")]
    [InlineData("PATCH", "/api/sku-mappings/", "mapping_not_found", "SKU mapping not found.")]
    [InlineData("GET", "/api/reconciliation/history/", "reconciliation_run_not_found", "Reconciliation run not found.")]
    public async Task MissingResources_ReturnConsistentErrors(string method, string prefix, string code, string message)
    {
        var path = prefix + Guid.NewGuid() + (method == "PATCH" ? "/verify" : "");
        using var request = new HttpRequestMessage(new HttpMethod(method), path);
        using var response = await _client.SendAsync(request);
        await AssertError(response, HttpStatusCode.NotFound, code, message);
    }

    [Theory]
    [InlineData("", "synthetic", "mapping_identifiers_required", "Both Lightspeed part number and Shopify SKU are required.")]
    [InlineData("synthetic", "", "mapping_identifiers_required", "Both Lightspeed part number and Shopify SKU are required.")]
    [InlineData(null, "synthetic", "mapping_identifier_too_long", "SKU identifiers cannot exceed 255 characters.")]
    public async Task MappingValidation_PreservesMessages(string? part, string sku, string code, string message)
    {
        using var response = await _client.PostAsJsonAsync("/api/sku-mappings", new
        {
            lightspeedPartNumber = part ?? new string('X', 256), shopifySku = sku
        });
        await AssertError(response, HttpStatusCode.BadRequest, code, message);
    }

    [Fact]
    public async Task DuplicateMapping_PreservesConflictContract()
    {
        var part = "CONTRACT-" + Guid.NewGuid().ToString("N");
        using var first = await _client.PostAsJsonAsync("/api/sku-mappings",
            new {lightspeedPartNumber = part, shopifySku = "SYNTHETIC"});
        Assert.Equal(HttpStatusCode.Created, first.StatusCode);
        using var duplicate = await _client.PostAsJsonAsync("/api/sku-mappings",
            new {lightspeedPartNumber = part.ToLowerInvariant(), shopifySku = "OTHER-SYNTHETIC"});
        await AssertError(duplicate, HttpStatusCode.Conflict, "mapping_conflict",
            "This Lightspeed part number is already mapped.");
    }

    [Fact]
    public async Task ConcurrentMappingCreation_UniquenessRaceHasSameCode()
    {
        string connection;
        using (var scope = factory.Services.CreateScope())
            connection = scope.ServiceProvider.GetRequiredService<DealerSyncDbContext>().Database.GetConnectionString()!;
        var barrier = new TwoSaveBarrier();
        using var racingFactory = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<DbContextOptions<DealerSyncDbContext>>();
            services.AddDbContext<DealerSyncDbContext>(options => options.UseNpgsql(connection).AddInterceptors(barrier));
        }));
        using var client = racingFactory.CreateClient();
        var part = "RACE-" + Guid.NewGuid().ToString("N");
        // Both requests finish the pre-insert lookup before either can save.
        var responses = await Task.WhenAll(Enumerable.Range(0, 2).Select(_ => client.PostAsJsonAsync(
            "/api/sku-mappings", new {lightspeedPartNumber = part, shopifySku = "SYNTHETIC"})));
        try
        {
            Assert.Single(responses, response => response.StatusCode == HttpStatusCode.Created);
            var conflict = Assert.Single(responses, response => response.StatusCode == HttpStatusCode.Conflict);
            await AssertError(conflict, HttpStatusCode.Conflict, "mapping_conflict", "A conflicting SKU mapping already exists.");
        }
        finally { foreach (var response in responses) response.Dispose(); }
    }

    private sealed class TwoSaveBarrier : SaveChangesInterceptor
    {
        private int _arrivals;
        private readonly TaskCompletionSource _ready = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (Interlocked.Increment(ref _arrivals) == 2) _ready.TrySetResult();
            await _ready.Task.WaitAsync(TimeSpan.FromSeconds(15), cancellationToken);
            return result;
        }
    }

    [Fact]
    public async Task Correlation_IsUniqueAndIgnoresClientHeadersOnSuccessAndFailure()
    {
        var ids = new HashSet<string>();
        foreach (var path in new[] {"/api/health", "/api/health", "/api/sku-mappings/" + Guid.NewGuid()})
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, path);
            request.Headers.Add("X-Correlation-ID", new[] {"Password=SYNTHETIC-DO-NOT-REFLECT", new string('a', 32)});
            using var response = await _client.SendAsync(request);
            var id = Assert.Single(response.Headers.GetValues("X-Correlation-ID"));
            Assert.Matches("^[a-f0-9]{32}$", id);
            Assert.NotEqual(new string('a', 32), id);
            Assert.True(ids.Add(id));
            Assert.DoesNotContain("SYNTHETIC-DO-NOT-REFLECT", await response.Content.ReadAsStringAsync());
            if (response.IsSuccessStatusCode)
            {
                using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                Assert.False(json.RootElement.TryGetProperty("correlationId", out _));
            }
            else await AssertError(response, HttpStatusCode.NotFound, "mapping_not_found", "SKU mapping not found.");
        }
    }

    [Theory]
    [InlineData("empty", "csv_empty", "Both CSV files must contain data.")]
    [InlineData("extension", "csv_file_type_invalid", "Only CSV files are supported.")]
    [InlineData("headers", "csv_invalid", "The uploaded CSV files contain invalid CSV data or headers.")]
    [InlineData("quantity", "inventory_data_invalid", "Invalid quantity for part number at CSV row 2. Enter a whole number within the supported range.")]
    [InlineData("duplicate", "reconciliation_conflict", "Inventory reconciliation failed due to conflicting data.")]
    [InlineData("size", "csv_too_large", "Each CSV file must be 10 MB or smaller.")]
    public async Task ReconciliationValidation_PreservesMessages(string scenario, string code, string message)
    {
        var lightspeed = "Part Number,Description,Qty\nSYNTHETIC,Test,7\n";
        var shopify = "SKU,Location,On hand (current)\nSYNTHETIC,Ottawa,2\n";
        if (scenario == "empty") lightspeed = "";
        if (scenario == "headers") lightspeed = "Wrong,Headers\nSynthetic,7\n";
        if (scenario == "quantity") lightspeed = lightspeed.Replace(",7", ",abc");
        if (scenario == "duplicate") shopify += "SYNTHETIC,Ottawa,2\n";
        if (scenario == "size") lightspeed = new string('x', 10 * 1024 * 1024 + 1);
        using var files = new MultipartFormDataContent();
        files.Add(new ByteArrayContent(Encoding.UTF8.GetBytes(lightspeed)), "lightspeedFile",
            scenario == "extension" ? "inventory.txt" : "lightspeed.csv");
        files.Add(new ByteArrayContent(Encoding.UTF8.GetBytes(shopify)), "shopifyFile", "shopify.csv");
        using var response = await _client.PostAsync("/api/reconciliation?detailed=true", files);
        await AssertError(response, HttpStatusCode.BadRequest, code, message);
        Assert.DoesNotContain("approvedInventoryExport", await response.Content.ReadAsStringAsync());
    }
}
