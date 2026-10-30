namespace DealerSync.Api.Errors;

public static class ApiErrorCodes
{
    public const string CsvEmpty = "csv_empty";
    public const string CsvTooLarge = "csv_too_large";
    public const string CsvFileTypeInvalid = "csv_file_type_invalid";
    public const string CsvInvalid = "csv_invalid";
    public const string InventoryDataInvalid = "inventory_data_invalid";
    public const string ReconciliationConflict = "reconciliation_conflict";
    public const string MappingIdentifiersRequired = "mapping_identifiers_required";
    public const string MappingIdentifierTooLong = "mapping_identifier_too_long";
    public const string MappingConflict = "mapping_conflict";
    public const string MappingNotFound = "mapping_not_found";
    public const string ReconciliationRunNotFound = "reconciliation_run_not_found";
    public const string DatabaseUnavailable = "database_unavailable";
}
