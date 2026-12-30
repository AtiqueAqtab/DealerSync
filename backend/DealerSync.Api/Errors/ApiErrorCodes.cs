namespace DealerSync.Api.Errors;

public static class ApiErrorCodes
{
    public const string InvalidCredentials = "invalid_credentials";
    public const string AlreadyAuthenticated = "already_authenticated";
    public const string LoginRateLimited = "login_rate_limited";
    public const string AuthenticationRequired = "authentication_required";
    public const string AccessDenied = "access_denied";
    public const string CsrfInvalid = "csrf_invalid";
    public const string HttpsRequired = "https_required";
    public const string InternalError = "internal_error";
    public const string RequestInvalid = "request_invalid";
    public const string UnsupportedMediaType = "unsupported_media_type";
    public const string RequestTooLarge = "request_too_large";
    public const string RouteNotFound = "route_not_found";
    public const string MethodNotAllowed = "method_not_allowed";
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
