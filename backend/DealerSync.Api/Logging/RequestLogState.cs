namespace DealerSync.Api.Logging;

public sealed class RequestLogState
{
    private static readonly object Key = new();
    public static RequestLogState For(HttpContext context)
    {
        if (context.Items[Key] is not RequestLogState state)
            context.Items[Key] = state = new RequestLogState();
        return state;
    }

    public string? ErrorCode { get; set; }
    public string? TerminalOutcome { get; set; }
    public bool PersistenceConfirmed { get; set; }
    public int? LightspeedItemCount { get; set; }
    public int? ShopifyItemCount { get; set; }
    public int? UpdateCount { get; set; }
    public string? ExportDisposition { get; set; }
}
