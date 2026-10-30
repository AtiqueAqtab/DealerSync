namespace DealerSync.Infrastructure.Importers;

// PublicMessage must be built only from reviewed text, field names, and row numbers.
// Message retains existing importer diagnostics for non-HTTP callers.
public sealed class CsvInputException(string message, string publicMessage) : FormatException(message)
{
    public string PublicMessage { get; } = publicMessage;
}
