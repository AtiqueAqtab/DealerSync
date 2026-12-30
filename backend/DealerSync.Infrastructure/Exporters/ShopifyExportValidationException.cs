namespace DealerSync.Infrastructure.Exporters;

public sealed class ShopifyExportValidationException(string message) : InvalidOperationException(message);
