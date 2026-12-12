using DealerSync.Api.Logging;
using DealerSync.Api.DTOs;
using DealerSync.Api.Middleware;

namespace DealerSync.Api.Errors;

public static class ApiErrors
{
    public static IResult Create(HttpContext context, int statusCode, string code, string error)
    {
        RequestLogState.For(context).ErrorCode = code;
        return Results.Json(new ApiErrorResponse(error, code, RequestCorrelationMiddleware.GetCorrelationId(context)),
            statusCode: statusCode);
    }
}
