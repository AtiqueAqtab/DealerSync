namespace DealerSync.Core.Models;

// A rejected inventory input, distinct from an unexpected application failure.
public sealed class InventoryValidationException(string message) : InvalidOperationException(message);
