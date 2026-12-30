import {ApiError, requestJson, requestNoContent} from "./client";

export interface SessionStatus {
    username: string;
    idleExpiresAt: string;
    absoluteExpiresAt: string;
}

export interface LoginCredentials {
    username: string;
    password: string;
}

const csrfHeader = "X-CSRF-Token";
const safeMethods = new Set(["GET", "HEAD", "OPTIONS", "TRACE"]);

function record(body: unknown): Record<string, unknown> {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid response");
    return body as Record<string, unknown>;
}

// Parse the offset at whole-second precision, then add the exact .NET fractional ticks.
// A Number cannot represent a contemporary instant in 100 ns units without rounding.
function instant(value: string): bigint {
    const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,7}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
    if (!parts) throw new Error("Invalid deadline");
    const [, local, fraction = "", offset] = parts;
    const milliseconds = Date.parse(local + offset);
    const day = local.slice(0, 10);
    const calendar = new Date(day + "T00:00:00Z");
    if (!Number.isFinite(milliseconds) || !Number.isFinite(calendar.getTime()) ||
        calendar.toISOString().slice(0, 10) !== day || Number(local.slice(11, 13)) >= 24) {
        throw new Error("Invalid deadline");
    }
    return BigInt(milliseconds) * 10_000n + BigInt(fraction.padEnd(7, "0"));
}

// Idle expiry can change with activity. Matching public fields cannot prove cookie continuity.
export function sameSessionSnapshot(previous: SessionStatus, current: SessionStatus): boolean {
    return previous.username === current.username &&
        instant(previous.absoluteExpiresAt) === instant(current.absoluteExpiresAt);
}

function sessionStatus(body: unknown): SessionStatus {
    const {username, idleExpiresAt, absoluteExpiresAt} = record(body);
    if (typeof username !== "string" || !username.trim() || username.length > 256 ||
        typeof idleExpiresAt !== "string" || typeof absoluteExpiresAt !== "string" ||
        instant(idleExpiresAt) > instant(absoluteExpiresAt)) throw new Error("Invalid session");
    return {username, idleExpiresAt, absoluteExpiresAt};
}

function requestToken(body: unknown): string {
    const {requestToken} = record(body);
    if (typeof requestToken !== "string" || !/^[A-Za-z0-9_-]{1,4096}$/.test(requestToken)) {
        throw new Error("Invalid request token");
    }
    return requestToken;
}

function abortError(): DOMException {
    return new DOMException("Authentication changed.", "AbortError");
}

// A caller can stop waiting without cancelling the token acquisition shared with other callers.
async function waitFor<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    let onAbort: () => void;
    const cancelled = new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, {once: true});
    });
    try {
        return await Promise.race([pending, cancelled]);
    } finally {
        signal.removeEventListener("abort", onAbort!);
    }
}

export class AuthTransport {
    private generation = new AbortController();
    private token?: string;
    private pendingToken?: Promise<string>;
    // Token issuance may set a cookie. Let it finish before another cookie-changing request.
    private cookieWork: Promise<unknown> = Promise.resolve();

    private readonly origin: string;

    constructor(origin: string) {
        this.origin = new URL(origin).origin;
        if (!this.origin.startsWith("https://")) throw new Error("Authentication requires HTTPS.");
    }

    private apiPath(path: string): string {
        const url = new URL(path, this.origin);
        if (url.origin !== this.origin || !url.pathname.startsWith("/api/") ||
            url.username || url.password || url.hash || /%2f|%5c/i.test(url.pathname)) {
            throw new Error("Authentication requests require a same-origin API path.");
        }
        return url.pathname + url.search;
    }

    private options(options: RequestInit = {}): RequestInit {
        return {...options, mode: "same-origin", credentials: "same-origin", redirect: "error", cache: "no-store"};
    }

    get signal(): AbortSignal {
        return this.generation.signal;
    }

    invalidate(): void {
        this.generation.abort(abortError());
        this.generation = new AbortController();
        this.token = undefined;
        this.pendingToken = undefined;
    }

    private serializeCookieWork<T>(work: () => Promise<T>): Promise<T> {
        const pending = this.cookieWork.then(work);
        this.cookieWork = pending.catch(() => undefined);
        return pending;
    }

    async readSession(signal?: AbortSignal): Promise<SessionStatus> {
        const current = this.signal;
        const combined = signal ? AbortSignal.any([current, signal]) : current;
        // A previous login/logout may still be delivering Set-Cookie after its observer stopped.
        await waitFor(this.cookieWork, combined);
        combined.throwIfAborted();
        const session = await requestJson("/api/auth/session", this.options({signal: combined}), sessionStatus);
        combined.throwIfAborted();
        return session;
    }

    async tokenForRequest(signal?: AbortSignal): Promise<string> {
        const current = this.signal;
        const combined = signal ? AbortSignal.any([current, signal]) : current;
        combined.throwIfAborted();
        if (this.token) return this.token;
        if (!this.pendingToken) {
            const pending = this.serializeCookieWork(async () => {
                current.throwIfAborted();
                // Do not abort a dispatched cookie-writing response merely because a caller stopped waiting.
                const token = await requestJson("/api/auth/antiforgery", this.options(), requestToken);
                current.throwIfAborted();
                this.token = token;
                return token;
            });
            this.pendingToken = pending;
            void pending.finally(() => {
                if (this.pendingToken === pending) this.pendingToken = undefined;
            }).catch(() => undefined);
        }
        const token = await waitFor(this.pendingToken, combined);
        combined.throwIfAborted();
        return token;
    }

    async login(credentials: LoginCredentials): Promise<SessionStatus> {
        if (!credentials.username || !credentials.password ||
            credentials.username.length > 256 || credentials.password.length > 256) {
            throw new ApiError(400, "Enter a username and password of at most 256 characters each.");
        }
        const current = this.signal;
        const token = await this.tokenForRequest(current);
        return this.serializeCookieWork(async () => {
            current.throwIfAborted();
            try {
                const result = await requestJson("/api/auth/login", this.options({
                    method: "POST", headers: {[csrfHeader]: token, "Content-Type": "application/json"},
                    body: JSON.stringify({username: credentials.username, password: credentials.password}),
                }), sessionStatus);
                current.throwIfAborted();
                return result;
            } finally {
                if (this.signal === current) this.invalidate();
            }
        });
    }

    async logout(): Promise<void> {
        const current = this.signal;
        const token = await this.tokenForRequest(current);
        return this.serializeCookieWork(async () => {
            current.throwIfAborted();
            try {
                await requestNoContent("/api/auth/logout", this.options({
                    method: "POST", headers: {[csrfHeader]: token},
                }));
                current.throwIfAborted();
            } finally {
                if (this.signal === current) this.invalidate();
            }
        });
    }

    async request<T>(
        path: string, options: RequestInit = {}, decode?: (body: unknown) => T, expectedStatus = 200,
    ): Promise<T> {
        const destination = this.apiPath(path);
        const pathname = new URL(destination, this.origin).pathname;
        if (/^\/api\/auth(?:\/|$)/i.test(decodeURIComponent(pathname))) {
            throw new Error("Use the authentication methods for auth endpoints.");
        }
        const current = this.signal;
        const signal = options.signal ? AbortSignal.any([current, options.signal]) : current;
        signal.throwIfAborted();
        const headers = new Headers(options.headers);
        headers.delete(csrfHeader);
        if (!safeMethods.has((options.method ?? "GET").toUpperCase())) {
            headers.set(csrfHeader, await this.tokenForRequest(signal));
        }
        signal.throwIfAborted();
        try {
            const result = await requestJson<T>(destination, this.options({...options, headers, signal}), decode, expectedStatus);
            signal.throwIfAborted();
            return result;
        } catch (error) {
            signal.throwIfAborted();
            if (error instanceof ApiError && error.code === "csrf_invalid") this.invalidate();
            throw error;
        }
    }
}
