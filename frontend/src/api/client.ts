export type ApiErrorKind = "http" | "network" | "invalid-response";

export class ApiError extends Error {
    readonly status: number;
    readonly kind: ApiErrorKind;
    readonly code?: string;
    readonly correlatedEnvelope: boolean;
    readonly correlationId?: string;
    readonly retryAfterSeconds?: number;

    constructor(
        status: number,
        message: string,
        kind: ApiErrorKind = status === 0 ? "network" : "http",
        metadata: {code?: unknown; correlationId?: unknown; retryAfter?: unknown; correlatedEnvelope?: boolean} = {},
    ) {
        super(message);

        this.name = "ApiError";
        this.correlatedEnvelope = metadata.correlatedEnvelope === true;
        this.status = status;
        this.kind = kind;
        this.code = kind === "http" && supportedCode(status, metadata.code) ? metadata.code : undefined;
        this.correlationId = kind !== "network" && status > 0 && validCorrelationId(metadata.correlationId)
            ? metadata.correlationId : undefined;
        if (this.code === "login_rate_limited" && typeof metadata.retryAfter === "string" &&
            /^[0-9]{1,2}$/.test(metadata.retryAfter)) {
            const seconds = Number(metadata.retryAfter);
            if (seconds >= 1 && seconds <= 60) this.retryAfterSeconds = seconds;
        }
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

// A code selects reviewed client text; it never makes arbitrary server text displayable.
const codeMessages: Readonly<Record<number, Readonly<Record<string, string>>>> = {
    400: {
        csrf_invalid: "The request verification token is missing or invalid.",
        https_required: "Use HTTPS to access this API endpoint.",
        request_invalid: "The request could not be accepted. Check the input and try again.",
        csv_empty: "Both CSV files must contain data.",
        csv_too_large: "Each CSV file must be 10 MB or smaller.",
        csv_file_type_invalid: "Only CSV files are supported.",
        csv_invalid: "The uploaded CSV files contain invalid CSV data or headers.",
        inventory_data_invalid: "The inventory input is invalid. Check the CSV fields and try again.",
        reconciliation_conflict: "Inventory reconciliation failed due to conflicting data.",
        mapping_identifiers_required: "Both Lightspeed part number and Shopify SKU are required.",
        mapping_identifier_too_long: "SKU identifiers cannot exceed 255 characters.",
    },
    401: {
        authentication_required: "Authentication is required to complete this request.",
        invalid_credentials: "The username or password is incorrect.",
    },
    403: {access_denied: "You do not have permission to complete this request."},
    404: {
        route_not_found: "The requested API resource could not be found.",
        mapping_not_found: "SKU mapping not found.",
        reconciliation_run_not_found: "Reconciliation run not found.",
    },
    405: {method_not_allowed: "This request method is not supported."},
    409: {
        mapping_conflict: "A conflicting SKU mapping already exists.",
        already_authenticated: "Sign out before signing in to another account.",
    },
    429: {login_rate_limited: "Too many sign-in attempts. Wait and try again."},
    413: {request_too_large: "The request exceeds the supported size limit. Use smaller input files and try again."},
    415: {unsupported_media_type: "The request content type is not supported. Check the input format and try again."},
    500: {internal_error: "An unexpected application error occurred. Try again; if the problem continues, contact the application maintainer."},
    503: {database_unavailable: "DealerSync is unavailable. Check that the API and local database are running, then try again."},
};

function supportedCode(status: number, code: unknown): code is string {
    return typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(code) &&
        Object.hasOwn(codeMessages, status) && Object.hasOwn(codeMessages[status], code);
}

function validCorrelationId(value: unknown): value is string {
    return typeof value === "string" && value.length === 32 && /^[a-f0-9]{32}$/.test(value);
}

function envelope(body: unknown): body is Record<string, unknown> & {error: string} {
    if (body === null || typeof body !== "object" || Array.isArray(body) ||
        !Object.hasOwn(body, "error") || !("error" in body)) return false;
    return typeof body.error === "string" && body.error.length > 0 && body.error.length <= 2048;
}

function correlationId(response: Response, body?: unknown): string | undefined {
    const header = response.headers.get("X-Correlation-ID");
    const hasBodyId = body !== null && typeof body === "object" && Object.hasOwn(body, "correlationId");
    const bodyId = hasBodyId && envelope(body) ? body.correlationId : undefined;
    // An explicitly invalid source or disagreement suppresses the reference, even if the other source is valid.
    if ((header !== null && !validCorrelationId(header)) || (hasBodyId && !validCorrelationId(bodyId))) return;
    if (validCorrelationId(header) && validCorrelationId(bodyId) && header !== bodyId) return;
    return validCorrelationId(header) ? header : validCorrelationId(bodyId) ? bodyId : undefined;
}

function codedMessage(status: number, code: string, body: unknown): string {
    const reviewed = supportedMessage(status, body);
    if (code === "mapping_conflict" && reviewed) return reviewed;
    if (code === "inventory_data_invalid" && reviewed && (
        reviewed.startsWith("Invalid quantity for ") || reviewed.startsWith("A Shopify SKU is required at CSV row ") ||
        reviewed === "Duplicate Shopify CSV headers are ambiguous." ||
        reviewed === "Shopify CSV contains conflicting option column aliases. Keep only one header for each field.")) return reviewed;
    return codeMessages[status][code];
}

export interface ApiErrorDisplay {
    message: string;
    correlationId?: string;
}

export function getApiErrorDisplay(error: unknown, fallback: string): ApiErrorDisplay {
    return {message: getApiErrorMessage(error, fallback),
        correlationId: error instanceof ApiError && validCorrelationId(error.correlationId) ? error.correlationId : undefined};
}

function httpMessage(status: number): string {
    switch (status) {
        case 400: return "The request could not be accepted. Check the input and try again.";
        case 401: return "Authentication is required to complete this request.";
        case 403: return "You do not have permission to complete this request.";
        case 404: return "The requested record could not be found. Refresh and try again.";
        case 409: return "The request conflicts with existing data. Refresh and review the input.";
        case 413: return codeMessages[413].request_too_large;
        case 415: return codeMessages[415].unsupported_media_type;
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

async function requestResponse(path: string, options: RequestInit): Promise<Response> {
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
        let body: unknown;
        if (/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "")) {
            try { body = await response.json(); }
            catch (error) { preserveCancellation(error, signal); }
        }
        let code: string | undefined;
        if (envelope(body)) {
            if (Object.hasOwn(body, "code")) {
                if (supportedCode(response.status, body.code)) {
                    code = body.code;
                    message = codedMessage(response.status, code, body);
                }
                // A present but unsupported code must not downgrade into legacy message recognition.
            } else message = supportedMessage(response.status, body) ?? message;
        }
        signal?.throwIfAborted();
        const reference = correlationId(response, body);
        // A display reference can be single-source. Write decisions need both sources.
        const correlatedEnvelope = !!code && !!reference && envelope(body) && !!body.error.trim() &&
            body.correlationId === reference && response.headers.get("X-Correlation-ID") === reference;
        throw new ApiError(response.status, message, "http", {
            code, correlationId: reference, correlatedEnvelope, retryAfter: response.headers.get("Retry-After"),
        });
    }

    return response;
}

function invalidResponse(response: Response): ApiError {
    return new ApiError(response.status, "DealerSync returned an invalid response. Try again; if the problem continues, contact the application maintainer.",
        "invalid-response", {correlationId: correlationId(response)});
}

export async function requestJson<T>(
    path: string, options: RequestInit = {}, decode?: (body: unknown) => T, expectedStatus = 200,
): Promise<T> {
    const response = await requestResponse(path, options);
    const {signal} = options;
    signal?.throwIfAborted();
    try {
        if (decode && (response.status !== expectedStatus ||
            !/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? ""))) {
            throw invalidResponse(response);
        }
        const body: unknown = await response.json();
        signal?.throwIfAborted();
        return decode ? decode(body) : body as T;
    } catch (error) {
        preserveCancellation(error, signal);
        throw invalidResponse(response);
    }
}

export async function requestNoContent(path: string, options: RequestInit = {}): Promise<void> {
    const response = await requestResponse(path, options);
    options.signal?.throwIfAborted();
    if (response.status !== 204) throw invalidResponse(response);
}
