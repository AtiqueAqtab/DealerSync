export type ApiErrorKind = "http" | "network" | "invalid-response";

export class ApiError extends Error {
    readonly status: number;
    readonly kind: ApiErrorKind;

    constructor(
        status: number,
        message: string,
        kind: ApiErrorKind = status === 0 ? "network" : "http",
    ) {
        super(message);

        this.name = "ApiError";
        this.status = status;
        this.kind = kind;
    }
}

export async function apiGet<T>(path: string): Promise<T> {
    return requestJson<T>(path);
}

// Only these existing API messages may pass through unchanged. New backend messages
// need explicit review; an {error: string} envelope alone is not a trust boundary.
const validationMessages = new Set([
    "Both CSV files must contain data.",
    "Each CSV file must be 10 MB or smaller.",
    "Only CSV files are supported.",
    "The uploaded CSV files contain invalid CSV data or headers.",
    "Inventory reconciliation failed due to conflicting data.",
    "Duplicate Shopify CSV headers are ambiguous.",
    "Both Lightspeed part number and Shopify SKU are required.",
    "SKU identifiers cannot exceed 255 characters.",
]);
const conflictMessages = new Set([
    "This Lightspeed part number is already mapped.",
    "A conflicting SKU mapping already exists.",
]);

function supportedMessage(status: number, body: unknown): string | undefined {
    if (!body || typeof body !== "object" || !("error" in body) ||
        typeof body.error !== "string" || body.error.length > 2048) return;

    const message = body.error;
    if (status === 409 && conflictMessages.has(message)) return message;
    if (status === 404 && message === "SKU mapping not found.") return message;
    if (status !== 400) return;
    if (validationMessages.has(message)) return message;

    // Keep useful location information without reflecting arbitrary inventory text.
    const quantity = /^Invalid quantity '[^\r\n]{0,256}' for (SKU|part number) '[^\r\n]{1,255}' at CSV row ([1-9]\d{0,8})\.$/.exec(message);
    if (quantity) return `Invalid quantity for ${quantity[1]} at CSV row ${quantity[2]}. Enter a whole number within the supported range.`;
    if (/^Invalid quantity for (SKU|part number) at CSV row [1-9]\d{0,8}\. Enter a whole number within the supported range\.$/.test(message)) return message;
    if (message === "Shopify CSV contains conflicting option column aliases. Keep only one header for each field.") return message;
    const missingSku = /^A Shopify SKU is required at CSV row ([1-9]\d{0,8})\.$/.exec(message);
    if (missingSku) return `A Shopify SKU is required at CSV row ${missingSku[1]}.`;
    if (/^Ambiguous Shopify CSV column 'Option[123] (Name|Value)'\.$/.test(message)) {
        return "Shopify CSV contains conflicting option column aliases. Keep only one header for each field.";
    }
}

function httpMessage(status: number): string {
    switch (status) {
        case 400: return "The request could not be accepted. Check the input and try again.";
        case 401: return "Authentication is required to complete this request.";
        case 403: return "You do not have permission to complete this request.";
        case 404: return "The requested record could not be found. Refresh and try again.";
        case 409: return "The request conflicts with existing data. Refresh and review the input.";
        case 503: return "DealerSync is unavailable. Check that the API and local database are running, then try again.";
        default: return `Request failed (${status}). Try again; if the problem continues, contact the application maintainer.`;
    }
}

function preserveCancellation(error: unknown, signal?: AbortSignal | null): void {
    signal?.throwIfAborted();
    if (error instanceof Error && error.name === "AbortError") throw error;
}

export function getApiErrorMessage(error: unknown, fallback: string): string {
    return error instanceof ApiError ? error.message : fallback;
}

export async function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
    const {signal} = options;
    signal?.throwIfAborted();
    const headers = new Headers(options.headers);
    if (!headers.has("Accept")) headers.set("Accept", "application/json");

    let response: Response;
    try {
        // Leave Content-Type to the caller for JSON, and to fetch for FormData.
        response = await fetch(path, {...options, headers});
        signal?.throwIfAborted();
    } catch (error) {
        preserveCancellation(error, signal);
        throw new ApiError(0, "Could not reach the API. Check that DealerSync is running and try again.", "network");
    }

    if (!response.ok) {
        let message = httpMessage(response.status);
        // Never interpret server/authentication failure bodies as displayable text.
        if ([400, 404, 409].includes(response.status) &&
            /^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "")) {
            try {
                const body: unknown = await response.json();
                message = supportedMessage(response.status, body) ?? message;
            } catch (error) {
                preserveCancellation(error, signal);
            }
        }
        signal?.throwIfAborted();
        throw new ApiError(response.status, message, "http");
    }

    try {
        const body: unknown = await response.json();
        signal?.throwIfAborted();
        return body as T;
    } catch (error) {
        preserveCancellation(error, signal);
        throw new ApiError(response.status, "DealerSync returned an invalid response. Try again; if the problem continues, contact the application maintainer.", "invalid-response");
    }
}
