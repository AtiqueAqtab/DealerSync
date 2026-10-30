namespace DealerSync.Api.DTOs;

public sealed record ApiErrorResponse(string Error, string Code, string CorrelationId);
