using DealerSync.Core.Models;
using DealerSync.Infrastructure.Exporters;

namespace DealerSync.Api.DTOs;

public record ApprovedInventoryExportResponse(string? Csv, string? Error, int UpdateCount)
{
    private static readonly HashSet<string> ReviewedWarnings =
    [
        "An approved update has inconsistent source identity or quantity.",
        "An approved update does not preserve the original current quantity.",
        "Duplicate approved inventory updates are ambiguous.",
        "The update file exceeds Shopify's 15 MB limit. Reconcile a smaller input.",
        "Source identity is incomplete. Keep the source Handle, SKU, location, and required option values from the All states export.",
        "An applicable option value is missing or option values contain a gap.",
        "Source text is formula-like. Identity was not modified; review the input before exporting.",
        "Export requires one exact, case-sensitive Shopify location.",
        "Duplicate product/variant/location identity is ambiguous, even when SKUs differ.",
    ];

    public static ApprovedInventoryExportResponse FromResult(
        ReconciliationResult result, ShopifyInventoryCsvExporter exporter)
    {
        if (result.InventoryUpdates.Count == 0) return new(null, null, 0);

        try
        {
            var csv = exporter.ExportToString(result.InventoryUpdates,
                result.Matches.Select(match => match.ShopifyItem
                    ?? throw new InvalidOperationException("A Shopify source record is missing.")));
            return new(csv, null, result.InventoryUpdates.Count);
        }
        catch (ShopifyExportValidationException exception)
        {
            // Preserve diagnostics and approvals, but never advertise a partial export.
            var warning = ReviewedWarnings.Contains(exception.Message)
                ? exception.Message : "The export could not be generated safely. Review the input and try again.";
            return new(null, $"Shopify export blocked: {warning}", result.InventoryUpdates.Count);
        }
    }
}
