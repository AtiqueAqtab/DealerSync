using DealerSync.Api.Security;
using DealerSync.Api.Logging;
using DealerSync.Api.Errors;
using DealerSync.Infrastructure.Persistence.Entities;
using DealerSync.Infrastructure.Persistence.Repositories;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace DealerSync.Api.Endpoints;

public static class SkuMappingEndpoints
{
    public static void MapSkuMappingEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/sku-mappings")
            .WithTags("SKU Mappings")
            .WithMetadata(InteractiveSession.Instance);

        // GET /api/sku-mappings
        group.MapGet("/", async (
            SkuMappingRepository repository) =>
        {
            var mappings = await repository.GetAllAsync();

            return Results.Ok(mappings);
        });

        // GET /api/sku-mappings/{id}
        group.MapGet("/{id:guid}", async (
            Guid id,
            SkuMappingRepository repository, HttpContext context) =>
        {
            var mapping = await repository.GetByIdAsync(id);

            return mapping is null
                ? ApiErrors.Create(context, 404, ApiErrorCodes.MappingNotFound, "SKU mapping not found.")
                : Results.Ok(mapping);
        });

        // POST /api/sku-mappings
        group.MapPost("/", async (
            CreateSkuMappingRequest request,
            SkuMappingRepository repository, HttpContext context) =>
        {
            // Normalize input formatting
            var lightspeedPartNumber =
                request.LightspeedPartNumber?.Trim();

            var shopifySku =
                request.ShopifySku?.Trim();

            // Validate required fields
            if (string.IsNullOrWhiteSpace(lightspeedPartNumber) ||
                string.IsNullOrWhiteSpace(shopifySku))
            {
                return ApiErrors.Create(context, 400, ApiErrorCodes.MappingIdentifiersRequired,
                    "Both Lightspeed part number and Shopify SKU are required.");
            }

            // Validate database column limits
            if (lightspeedPartNumber.Length > 255 ||
                shopifySku.Length > 255)
            {
                return ApiErrors.Create(context, 400, ApiErrorCodes.MappingIdentifierTooLong,
                    "SKU identifiers cannot exceed 255 characters.");
            }

            // Check for existing Lightspeed mapping
            var existingLightspeed =
                await repository.GetByLightspeedPartNumberAsync(
                    lightspeedPartNumber);

            if (existingLightspeed is not null)
            {
                return ApiErrors.Create(context, 409, ApiErrorCodes.MappingConflict,
                    "This Lightspeed part number is already mapped.");
            }


            var mapping = new SkuMapping
            {
                Id = Guid.NewGuid(),
                LightspeedPartNumber = lightspeedPartNumber,
                ShopifySku = shopifySku,
                IsVerified = false,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow
            };

            try
            {
                await repository.AddAsync(mapping);
                RequestLogState.For(context).PersistenceConfirmed = true;

                return Results.Created(
                    $"/api/sku-mappings/{mapping.Id}",
                    mapping);
            }
            catch (DbUpdateException ex)
                when (ex.InnerException is PostgresException
                {
                    SqlState: PostgresErrorCodes.UniqueViolation
                })
            {
                // Handle concurrent requests attempting duplicate mappings
                return ApiErrors.Create(context, 409, ApiErrorCodes.MappingConflict,
                    "A conflicting SKU mapping already exists.");
            }
        });

        // PATCH /api/sku-mappings/{id}/verify
        group.MapPatch("/{id:guid}/verify", async (
            Guid id,
            SkuMappingRepository repository, HttpContext context) =>
        {
            var verified = await repository.VerifyAsync(id);

            if (!verified)
            {
                return ApiErrors.Create(context, 404, ApiErrorCodes.MappingNotFound,
                    "SKU mapping not found.");
            }

            RequestLogState.For(context).PersistenceConfirmed = true;
            var mapping = await repository.GetByIdAsync(id);

            return Results.Ok(mapping);
        });
    }
}

public sealed record CreateSkuMappingRequest(
    string? LightspeedPartNumber,
    string? ShopifySku);